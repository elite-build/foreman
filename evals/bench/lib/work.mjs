// Where a round lives on disk, and how the frozen Foreman becomes the copies models work in and graders test.
import { execFileSync, execSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const BENCH = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
export const CONFIG = JSON.parse(fs.readFileSync(path.join(BENCH, 'config.json'), 'utf8'))
export const WORK = path.resolve(process.env.FOREMAN_BENCH_DIR || path.join(os.homedir(), 'foreman-bench'))
export const EVAL_REPO = path.resolve(process.env.FOREMAN_EVAL_DIR || path.join(WORK, 'foreman-eval'))

const snapshotDir = path.join(WORK, 'snapshots', CONFIG.snapshot)
export const snapshotFile = (...parts) => path.join(snapshotDir, ...parts)
export const roundDir = (round, ...parts) => path.join(WORK, 'rounds', round, ...parts)
const baseDir = (name) => path.join(WORK, 'bases', `${CONFIG.snapshot}-${name}`)

export const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'))
export function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n')
}

export function git(cwd, args, opts = {}) {
  return execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'core.longpaths=true', ...args], { cwd, maxBuffer: 512 * 1024 * 1024, ...opts })
}

export function loadCards() {
  const root = path.join(BENCH, 'cards')
  return Object.fromEntries(fs.readdirSync(root).sort().map((id) => [id, { ...readJson(path.join(root, id, 'card.json')), dir: path.join(root, id) }]))
}

export const promptOf = (card) => card.prompt.map((f) => fs.readFileSync(path.join(card.dir, f), 'utf8')).join('')

/** Put the files of the snapshot, exactly as committed, into an empty folder. */
function exportSnapshot(dest) {
  fs.mkdirSync(dest, { recursive: true })
  const tar = path.join(WORK, `snapshot-${process.pid}.tar`)
  git(EVAL_REPO, ['archive', '-o', tar, `HEAD:snapshots/${CONFIG.snapshot}/foreman`])
  // Windows ships bsdtar as tar.exe; a GNU tar earlier on PATH would read "C:" as a host name.
  const bin = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar'
  execFileSync(bin, ['-xf', tar, '-C', dest])
  fs.rmSync(tar)
}

/** Clone foreman-eval if it isn't there, unpack the snapshot and install its dependencies once. */
export function setup(log = console.log) {
  if (!fs.existsSync(path.join(EVAL_REPO, '.git'))) {
    log(`Cloning ${CONFIG.evalRepo}`)
    fs.mkdirSync(path.dirname(EVAL_REPO), { recursive: true })
    git(path.dirname(EVAL_REPO), ['clone', '-q', '-c', 'core.autocrlf=false', CONFIG.evalRepo, EVAL_REPO], { stdio: 'inherit' })
  }
  const ready = path.join(WORK, 'snapshots', `${CONFIG.snapshot}.ready`)
  if (!fs.existsSync(ready)) {
    log(`Preparing snapshot ${CONFIG.snapshot} in ${snapshotDir} (npm ci)`)
    fs.rmSync(snapshotDir, { recursive: true, force: true })
    exportSnapshot(snapshotDir)
    execSync('npm ci --no-audit --no-fund', { cwd: snapshotDir, stdio: 'inherit' })
    fs.writeFileSync(ready, new Date().toISOString())
  }
}

/** A one-commit repository of the snapshot, with the card's real change taken out again. */
export function prepareBase(cards, card) {
  const owner = card.setupFrom ? cards[card.setupFrom] : card
  const patch = owner.setup && path.join(owner.dir, owner.setup)
  // Named after its patch too, so a card that changes gets a new base.
  const dir = baseDir(patch ? `${owner.id}-${crypto.createHash('sha256').update(fs.readFileSync(patch)).digest('hex').slice(0, 8)}` : 'plain')
  if (fs.existsSync(dir + '.ready')) return dir
  fs.rmSync(dir, { recursive: true, force: true })
  exportSnapshot(dir)
  git(dir, ['init', '-q', '-b', 'main'])
  if (patch) git(dir, ['apply', '-R', '--whitespace=nowarn', patch])
  git(dir, ['add', '-A', '-f'])
  git(dir, ['-c', 'user.name=Bench', '-c', 'user.email=bench@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-q', '-m', 'Base'])
  git(dir, ['update-ref', 'refs/remotes/origin/main', 'HEAD'])
  fs.writeFileSync(dir + '.ready', '')
  return dir
}

/** A fresh clone of a base, sharing the snapshot's node_modules through a link. */
export function checkout(base, dest) {
  git(path.dirname(base), ['clone', '-q', '--no-hardlinks', '-c', 'core.autocrlf=false', '-c', 'core.longpaths=true', base, dest])
  fs.appendFileSync(path.join(dest, '.git', 'info', 'exclude'), '\nnode_modules\n')
  fs.symlinkSync(snapshotFile('node_modules'), path.join(dest, 'node_modules'), 'junction')
}

/** Take the node_modules link away. Always before deleting a checkout: a delete that followed the link would empty the shared folder. */
export function unlinkModules(repo) {
  const link = path.join(repo, 'node_modules')
  const stat = fs.lstatSync(link, { throwIfNoEntry: false })
  if (stat?.isSymbolicLink()) fs.unlinkSync(link)
}

export function removeCheckout(repo) {
  unlinkModules(repo)
  fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}
