// Design cards: recolour each design to the light theme, photograph it offline, and build a marking sheet that doesn't say
// which model made what. Chrome is driven over its DevTools protocol, with the network cut off by a dead proxy.
import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { readJson, roundDir, snapshotFile, writeJson } from './work.mjs'

export const DIRECTIONS = ['d1', 'd2', 'd3', 'd4', 'd5']
const WIDTHS = [1440, 900]
const MAX_HEIGHT = 7000

function block(css, start) {
  let i = css.search(start), depth = 0
  const from = (i = css.indexOf('{', i))
  for (; i < css.length; i++) if (css[i] === '{') depth++; else if (css[i] === '}' && --depth === 0) break
  return Object.fromEntries([...css.slice(from, i).matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]))
}

/** A function that swaps the dark theme's values in a mock for the light theme's, from the snapshot's tokens.css. */
export function lightTheme(tokensCss) {
  const dark = block(tokensCss, /^:root\s*\{/m)
  const light = block(tokensCss, /@media \(prefers-color-scheme: light\) \{/)
  const rgb = (x) => [1, 3, 5].map((i) => parseInt(x.slice(i, i + 2), 16))
  const darkNeutral = (x) => { const c = rgb(x); return Math.max(...c) - Math.min(...c) < 24 && (c[0] + c[1] + c[2]) / 3 < 70 }
  const hex = {}, seen = {}
  for (const [k, v] of Object.entries(dark)) {
    const d = v.toLowerCase()
    if (/^#[0-9a-f]{6}$/.test(d) && /^#/.test(light[k] ?? '')) { seen[d] = (seen[d] ?? 0) + 1; hex[d] = light[k] }
  }
  // A dark value two tokens share has no single light one.
  for (const d of Object.keys(seen)) if (seen[d] > 1) delete hex[d]
  const neutrals = Object.keys(hex).filter(darkNeutral)
  const distance = (a, b) => rgb(a).reduce((sum, v, i) => sum + (v - rgb(b)[i]) ** 2, 0)
  const map = (x) => hex[x] ?? (darkNeutral(x) && neutrals.length ? hex[neutrals.reduce((a, b) => (distance(b, x) < distance(a, x) ? b : a))] : undefined)
  // Raw colours first, so a token's new light value is never mapped again; then the token declarations.
  return (html) => html
    .replace(/#[0-9a-fA-F]{6}\b/g, (m) => map(m.toLowerCase()) ?? m)
    .replace(/(--[\w-]+)(\s*:\s*)([^;}{]+);/g, (m, k, sep) => (light[k] === undefined ? m : `${k}${sep}${light[k]};`))
    .replace(/color-scheme:\s*dark/g, 'color-scheme: light')
}

function chromePath() {
  const found = [process.env.FOREMAN_BENCH_CHROME, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome'].find((p) => p && fs.existsSync(p))
  if (!found) throw new Error('Chrome not found: set FOREMAN_BENCH_CHROME to its path.')
  return found
}

/** Photograph each [html, png, width] in full height; a page that fills the window is taken at an ordinary window's height. */
async function photograph(shots) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'foreman-bench-'))
  const chrome = spawn(chromePath(), ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--remote-debugging-port=0',
    `--user-data-dir=${profile}`, '--proxy-server=http://0.0.0.0:9', '--proxy-bypass-list=<-loopback>', 'about:blank'], { stdio: 'ignore' })
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  try {
    let target
    for (let i = 0; i < 100 && !target; i++) {
      await sleep(100)
      try {
        const port = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]
        target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === 'page')
      } catch {}
    }
    if (!target) throw new Error('Chrome did not start')
    const ws = new WebSocket(target.webSocketDebuggerUrl)
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
    let next = 0, onLoad = () => {}
    const pending = new Map()
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data)
      if (m.id) { pending.get(m.id)?.(m.result); pending.delete(m.id) } else if (m.method === 'Page.loadEventFired') onLoad()
    }
    const send = (method, params = {}) => new Promise((r) => { pending.set(++next, r); ws.send(JSON.stringify({ id: next, method, params })) })
    await send('Page.enable')
    for (const [html, png, width] of shots) {
      await send('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: false })
      const loaded = new Promise((r) => { onLoad = r })
      await send('Page.navigate', { url: pathToFileURL(html).href })
      await Promise.race([loaded, sleep(8000)])
      await sleep(300)
      const { cssContentSize } = await send('Page.getLayoutMetrics')
      const height = Math.max(400, Math.min(MAX_HEIGHT, Math.ceil(cssContentSize.height)))
      const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width, height, scale: 1 } })
      fs.writeFileSync(png, Buffer.from(shot.data, 'base64'))
    }
    ws.close()
  } finally {
    chrome.kill()
    await sleep(500)
    try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) } catch {}
  }
}

/** What a design has to get right before anyone looks at it: five files, nothing from the network, no model named. */
export function designGates(out) {
  const files = DIRECTIONS.filter((d) => fs.existsSync(path.join(out, `${d}.html`)))
  const which = (re) => files.filter((d) => re.test(fs.readFileSync(path.join(out, `${d}.html`), 'utf8')))
  return {
    directions: files.length,
    remote_urls: which(/(src|href)=["']https?:|@import\s+(url\()?["']?https?:/i),
    names_a_model: which(/\b(claude|opus|sonnet|haiku|anthropic|gpt|openai|gemini|google)\b/i)
  }
}

const shuffle = (list) => list.map((v) => [crypto.randomInt(2 ** 32), v]).sort((a, b) => a[0] - b[0]).map(([, v]) => v)

/** Build the marking packet for a round's design runs, and its key, which stays outside the packet. */
export async function buildSheet(round, runs) {
  const toLight = lightTheme(fs.readFileSync(snapshotFile('src/renderer/src/ui/tokens.css'), 'utf8'))
  const session = `design-${crypto.randomBytes(3).toString('hex')}`
  const packet = roundDir(round, 'sheets', session)
  const items = [], sets = [], shots = []
  for (const run of runs) {
    const set = { id: 's' + crypto.randomBytes(3).toString('hex'), run, items: [] }
    for (const d of DIRECTIONS) {
      const src = roundDir(round, 'runs', run, 'out', `${d}.html`)
      if (!fs.existsSync(src)) continue
      const id = 'k' + crypto.randomBytes(3).toString('hex')
      const dir = path.join(packet, 'items', id)
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(path.join(dir, 'design.html'), toLight(fs.readFileSync(src, 'utf8')))
      for (const w of WIDTHS) shots.push([path.join(dir, 'design.html'), path.join(dir, `${w}.png`), w])
      items.push({ id, run, direction: d })
      set.items.push(id)
    }
    sets.push(set)
  }
  if (!items.length) throw new Error(`Round ${round} has no finished design runs.`)
  await photograph(shots)
  const key = JSON.stringify({ session, items, sets }, null, 2)
  const key_sha256 = crypto.createHash('sha256').update(key).digest('hex')
  fs.mkdirSync(roundDir(round, 'keys'), { recursive: true })
  fs.writeFileSync(roundDir(round, 'keys', `${session}.json`), key)
  const data = { session, key_sha256, items: shuffle(items).map((i) => i.id), sets: shuffle(sets).map(({ id, items }) => ({ id, items })) }
  const page = fs.readFileSync(new URL('../sheet.html', import.meta.url), 'utf8')
  fs.writeFileSync(path.join(packet, 'index.html'), page.replace('/*DATA*/null', () => JSON.stringify(data)))
  return packet
}

/** Serve a packet on this computer only, until the process is stopped. */
export function serve(folder, port) {
  const types = { '.html': 'text/html; charset=utf-8', '.png': 'image/png' }
  const server = http.createServer((req, res) => {
    const file = path.join(folder, decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/\/$/, '/index.html'))
    if (!file.startsWith(folder + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return res.writeHead(404).end('Not found')
    res.writeHead(200, { 'content-type': types[path.extname(file)] ?? 'application/octet-stream' })
    fs.createReadStream(file).pipe(res)
  })
  return new Promise((resolve, reject) => server.on('error', reject).listen(port, '127.0.0.1', () => resolve(server.address().port)))
}

/** Join exported marks to the key they were made against: { run: { marks, distinct, meets_brief } }. */
export function joinMarks(marks, keyText) {
  const key = JSON.parse(keyText)
  if (marks.session !== key.session) throw new Error(`These marks are for ${marks.session}, not ${key.session}.`)
  if (marks.key_sha256 !== crypto.createHash('sha256').update(keyText).digest('hex')) throw new Error('The key has changed since the sheet was made.')
  const missing = key.items.filter((i) => !Number.isInteger(marks.directions?.[i.id]?.mark))
  if (missing.length) throw new Error(`${missing.length} design(s) have no mark.`)
  return Object.fromEntries(key.sets.map((set) => [set.run, {
    session: key.session,
    marks: Object.fromEntries(key.items.filter((i) => i.run === set.run && !i.anchor).map((i) => [i.direction, marks.directions[i.id].mark])),
    distinct: marks.sets?.[set.id]?.distinct ?? null,
    meets_brief: marks.sets?.[set.id]?.meets_brief ?? null
  }]))
}

export function importMarks(round, file) {
  const marks = readJson(file)
  const keyFile = roundDir(round, 'keys', `${path.basename(String(marks.session))}.json`)
  if (!fs.existsSync(keyFile)) throw new Error(`No sheet ${marks.session} in round ${round}.`)
  const joined = joinMarks(marks, fs.readFileSync(keyFile, 'utf8'))
  writeJson(roundDir(round, 'marks', `${marks.session}.json`), marks)
  for (const [run, design] of Object.entries(joined)) {
    const f = roundDir(round, 'runs', run, 'run.json')
    writeJson(f, { ...readJson(f), design })
  }
  return joined
}
