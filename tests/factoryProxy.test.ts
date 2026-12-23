// The egress proxy (src/main/factoryProxy/proxy.ts), in this process on 127.0.0.1 with an injected resolver and a fake
// upstream of our own: nothing here reaches a real model API or the internet. The adversarial cases come first in
// spirit: a host off the list, a name that resolves to this computer, a client that sends its own credentials, a run
// that reaches its limit mid-request, and a client that vanishes.
import { readFileSync } from 'node:fs'
import { createServer, request, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { connect, type AddressInfo, type Socket } from 'node:net'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  PRICES,
  blockedAddress,
  configProblems,
  connectTarget,
  costMicros,
  foldUsage,
  forwardHeaders,
  modelRequestProblems,
  reserveMicros,
  sniOf,
  startProxy,
  zeroUsage,
  type LedgerLine,
  type ProxyConfig,
  type Usage
} from '../src/main/factoryProxy/proxy'

// ---- helpers ----

/** A TLS ClientHello record, with a server_name extension unless `name` is null. */
function hello(name: string | null): Buffer {
  const ext = (type: number, data: Buffer): Buffer => Buffer.concat([Buffer.from([type >> 8, type & 255, data.length >> 8, data.length & 255]), data])
  const exts: Buffer[] = [ext(0x000a, Buffer.from([0, 2, 0, 29]))]
  if (name !== null) {
    const n = Buffer.from(name)
    const entry = Buffer.concat([Buffer.from([0, n.length >> 8, n.length & 255]), n])
    exts.unshift(ext(0, Buffer.concat([Buffer.from([entry.length >> 8, entry.length & 255]), entry])))
  }
  const extBytes = Buffer.concat(exts)
  const body = Buffer.concat([
    Buffer.from([3, 3]),
    Buffer.alloc(32, 7),
    Buffer.from([0]),
    Buffer.from([0, 2, 0x13, 0x01]),
    Buffer.from([1, 0]),
    Buffer.from([extBytes.length >> 8, extBytes.length & 255]),
    extBytes
  ])
  const handshake = Buffer.concat([Buffer.from([1, 0, body.length >> 8, body.length & 255]), body])
  return Buffer.concat([Buffer.from([0x16, 3, 1, handshake.length >> 8, handshake.length & 255]), handshake])
}

const PUBLIC = '93.184.216.34'
const KEY = 'sk-ant-api03-REAL-KEY-never-leaves-the-proxy'
const RUN = 'r-0123456789ab'

interface Upstream {
  server: Server
  origin: string
  calls: { url: string; method: string; rawHeaders: string[]; body: string }[]
  mode: { current: 'json' | 'sse' | 'hang' | 'error' }
  usage: { current: { input: number; output: number } }
  close(): Promise<void>
}

async function fakeUpstream(): Promise<Upstream> {
  const calls: Upstream['calls'] = []
  const mode: Upstream['mode'] = { current: 'json' }
  const usage: Upstream['usage'] = { current: { input: 10, output: 5 } }
  const sockets = new Set<Socket>()
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const parts: Buffer[] = []
    req.on('data', (d: Buffer) => parts.push(d))
    req.on('end', () => {
      calls.push({ url: req.url ?? '', method: req.method ?? '', rawHeaders: req.rawHeaders, body: Buffer.concat(parts).toString('utf8') })
      const u = usage.current
      if (mode.current === 'error') {
        res.writeHead(500, { 'content-type': 'application/json' })
        res.end('{"type":"error","error":{"type":"api_error","message":"boom"}}')
      } else if (mode.current === 'json') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ id: 'msg_1', type: 'message', model: 'claude-sonnet-5-5', content: [], usage: { input_tokens: u.input, output_tokens: u.output } }))
      } else {
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        const sse = (event: string, data: unknown): string => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
        res.write(sse('message_start', { type: 'message_start', message: { model: 'claude-sonnet-5-5', usage: { input_tokens: u.input, output_tokens: 1 } } }))
        if (mode.current === 'hang') return // the rest never comes
        res.write(sse('message_delta', { type: 'message_delta', delta: {}, usage: { output_tokens: u.output } }))
        res.end(sse('message_stop', { type: 'message_stop' }))
      }
    })
  })
  server.on('connection', (s) => {
    sockets.add(s)
    s.once('close', () => sockets.delete(s))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    server,
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    calls,
    mode,
    usage,
    close: () =>
      new Promise<void>((resolve) => {
        for (const s of sockets) s.destroy()
        server.close(() => resolve())
      })
  }
}

interface Rig {
  ledger: LedgerLine[]
  lookups: string[]
  ports: { connect: number; model: number }
  upstream: Upstream
  config: ProxyConfig
  proxy: Awaited<ReturnType<typeof startProxy>>
}
const closers: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const c of closers.splice(0)) await c().catch(() => undefined)
})

async function rig(over: Partial<ProxyConfig> & { resolve?: (host: string) => string[] } = {}): Promise<Rig> {
  const upstream = await fakeUpstream()
  const ledger: LedgerLine[] = []
  const lookups: string[] = []
  const { resolve, ...rest } = over
  const config: ProxyConfig = {
    v: 1,
    runId: RUN,
    connectAllow: ['registry.npmjs.org', '*.npmjs.org'],
    modelHosts: ['api.anthropic.com'],
    model: { upstream: upstream.origin, key: KEY, allowPrivateUpstream: true },
    budgetMicros: 1_000_000,
    ...rest
  }
  const proxy = await startProxy(config, {
    lookup: async (host) => {
      lookups.push(host)
      return resolve ? resolve(host) : [PUBLIC]
    },
    ledger: (line) => ledger.push(JSON.parse(line) as LedgerLine),
    now: () => Date.now()
  })
  closers.push(proxy.close, upstream.close)
  return { ledger, lookups, ports: proxy.ports, upstream, config, proxy }
}

const of = <T extends LedgerLine['t']>(r: Rig, t: T): Extract<LedgerLine, { t: T }>[] => r.ledger.filter((l): l is Extract<LedgerLine, { t: T }> => l.t === t)

interface Reply {
  status: number
  body: string
}
function post(r: Rig, path: string, body: unknown, headers: Record<string, string | string[]> = {}, method = 'POST'): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const text = typeof body === 'string' ? body : JSON.stringify(body)
    const req = request({ host: '127.0.0.1', port: r.ports.model, path, method, agent: false, headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text), ...headers } }, (res) => {
      const parts: Buffer[] = []
      res.on('data', (d: Buffer) => parts.push(d))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(parts).toString('utf8') }))
      res.on('error', reject)
    })
    req.on('error', reject)
    req.end(text)
  })
}

const messages = (extra: Record<string, unknown> = {}, text = 'hello') => ({ model: 'claude-sonnet-5-5', max_tokens: 1000, messages: [{ role: 'user', content: text }], ...extra })
const reserveOf = (b: unknown): number => reserveMicros('claude-sonnet-5-5', Buffer.byteLength(JSON.stringify(b)), (b as { max_tokens: number }).max_tokens)

/** `CONNECT authority` on the CONNECT port: the status line, then what the proxy does to the socket. */
function tunnel(r: Rig, authority: string): Promise<{ status: number; socket: Socket; text: string }> {
  return new Promise((resolve, reject) => {
    const socket = connect(r.ports.connect, '127.0.0.1', () => socket.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`))
    let text = ''
    socket.on('data', (d) => {
      text += d.toString('latin1')
      const end = text.indexOf('\r\n\r\n')
      if (end >= 0) resolve({ status: Number(/^HTTP\/1\.1 (\d+)/.exec(text)?.[1]), socket, text })
    })
    socket.on('error', reject)
    closers.push(async () => void socket.destroy())
  })
}
const closed = (socket: Socket): Promise<void> => new Promise((resolve) => (socket.destroyed ? resolve() : socket.once('close', () => resolve())))

// ---- pure rules ----

describe('connectTarget', () => {
  const c = { connectAllow: ['registry.npmjs.org', '*.npmjs.org', 'Example.COM'], modelHosts: ['api.anthropic.com'] }

  it('allows a listed host, case and one trailing dot aside', () => {
    expect(connectTarget('Registry.NPMJS.org.:443', c)).toEqual({ host: 'registry.npmjs.org' })
    expect(connectTarget('cdn.npmjs.org:443', c)).toEqual({ host: 'cdn.npmjs.org' })
    expect(connectTarget('example.com:443', c)).toEqual({ host: 'example.com' })
  })

  it.each([
    ['port 80', 'registry.npmjs.org:80'],
    ['no port', 'registry.npmjs.org'],
    ['a user part', 'user@registry.npmjs.org:443'],
    ['an IPv4 literal', '1.1.1.1:443'],
    ['an IPv6 literal', '[::1]:443'],
    ['an IPv6 literal without brackets', '::1:443'],
    ['a suffix lookalike', 'evilnpmjs.org:443'],
    ['the suffix itself', 'npmjs.org:443'],
    ['a host that is not listed', 'github.com:443'],
    ['a name with a path-like tail', 'registry.npmjs.org/x:443'],
    ['an empty label', 'a..npmjs.org:443'],
    ['a wildcard in the request', '*.npmjs.org:443']
  ])('refuses %s', (_why, authority) => {
    expect(connectTarget(authority, c)).toHaveProperty('refused')
  })

  it('refuses the model API even when it is on the list', () => {
    const listed = { connectAllow: ['api.anthropic.com'], modelHosts: ['api.anthropic.com'] }
    expect(connectTarget('api.anthropic.com:443', listed)).toMatchObject({ refused: expect.stringContaining('model') })
  })
})

describe('blockedAddress', () => {
  it.each([
    '0.0.0.1', '10.1.2.3', '100.64.0.1', '100.127.255.255', '127.0.0.1', '127.255.0.9', '169.254.169.254', '172.16.0.1', '172.31.255.255',
    '192.168.65.254', '192.168.0.1', '224.0.0.1', '239.1.1.1', '255.255.255.255',
    '::', '::1', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'fe80::abcd', 'ff02::1',
    '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:10.0.0.1', '::ffff:192.168.65.254', '::ffff:a9fe:a9fe', '::ffff:0:0'.replace('0:0', '0.0.0.0'), '64:ff9b::7f00:1', '2002:7f00:1::1', '::127.0.0.1'
  ])('blocks %s', (ip) => {
    expect(blockedAddress(ip), ip).toEqual(expect.any(String))
  })

  it.each(['104.16.0.1', '93.184.216.34', '1.1.1.1', '172.15.255.255', '172.32.0.1', '100.63.255.255', '100.128.0.1', '2606:4700::1111', '::ffff:104.16.0.1', '2001:4860:4860::8888'])('passes the public address %s', (ip) => {
    expect(blockedAddress(ip), ip).toBeNull()
  })

  it('blocks what is not an address at all', () => {
    for (const bad of ['', 'localhost', '127.0.0.1.evil.com', '1.2.3', '::1%eth0', '999.1.1.1']) expect(blockedAddress(bad), bad).toEqual(expect.any(String))
  })
})

describe('sniOf', () => {
  it('reads the name of a ClientHello, lower-cased', () => {
    expect(sniOf(hello('Registry.NPMJS.org'))).toBe('registry.npmjs.org')
  })
  it('gives null for a hello with no name, a cut one and garbage', () => {
    expect(sniOf(hello(null))).toBeNull()
    expect(sniOf(hello('registry.npmjs.org').subarray(0, 40))).toBeNull()
    expect(sniOf(Buffer.from('GET / HTTP/1.1\r\n\r\n'))).toBeNull()
    expect(sniOf(Buffer.alloc(0))).toBeNull()
    expect(sniOf(Buffer.alloc(300, 0x16))).toBeNull()
  })
  it('never throws on any prefix or corrupted copy of a hello', () => {
    const good = hello('registry.npmjs.org')
    for (let n = 0; n < good.length; n++) expect(() => sniOf(good.subarray(0, n))).not.toThrow()
    for (let i = 0; i < good.length; i++) {
      const bad = Buffer.from(good)
      bad[i] ^= 0xff
      expect(() => sniOf(bad)).not.toThrow()
    }
  })
})

describe('headers and model requests', () => {
  it('forwards only content-type, accept, anthropic-version and anthropic-beta, with the real key as the one x-api-key', () => {
    const out = forwardHeaders(
      ['Authorization', 'Bearer stolen', 'X-Api-Key', 'a', 'x-api-key', 'b', 'Cookie', 'c=1', 'Proxy-Authorization', 'x', 'Content-Type', 'application/json', 'Anthropic-Beta', 'one', 'anthropic-beta', 'two', 'X-Other', 'y'],
      'REAL'
    )
    expect(out).toEqual({ 'content-type': 'application/json', 'anthropic-version': '2023-06-01', 'anthropic-beta': 'one,two', 'x-api-key': 'REAL' })
  })

  const ok = { model: 'claude-sonnet-5-5', max_tokens: 10, messages: [] }
  it('allows the two routes, with no query or ?beta=true', () => {
    expect(modelRequestProblems('POST', '/v1/messages', {}, ok)).toEqual([])
    expect(modelRequestProblems('POST', '/v1/messages?beta=true', {}, ok)).toEqual([])
    expect(modelRequestProblems('POST', '/v1/messages/count_tokens?beta=true', {}, { model: ok.model, messages: [] })).toEqual([])
  })
  it.each([
    ['batches', ['POST', '/v1/messages/batches'], ok],
    ['files', ['POST', '/v1/files'], ok],
    ['models', ['GET', '/v1/models'], ok],
    ['a GET', ['GET', '/v1/messages'], ok],
    ['another query', ['POST', '/v1/messages?x=1'], ok],
    ['a trailing slash', ['POST', '/v1/messages/'], ok],
    ['a doubled slash', ['POST', '//v1/messages'], ok],
    ['an unpriced model', ['POST', '/v1/messages'], { ...ok, model: 'claude-fable-9' }],
    ['a prototype model name', ['POST', '/v1/messages'], { ...ok, model: '__proto__' }],
    ['no max_tokens', ['POST', '/v1/messages'], { model: ok.model, messages: [] }],
    ['a fractional max_tokens', ['POST', '/v1/messages'], { ...ok, max_tokens: 1.5 }],
    ['too many max_tokens', ['POST', '/v1/messages'], { ...ok, max_tokens: 128001 }],
    ['fast speed', ['POST', '/v1/messages'], { ...ok, speed: 'fast' }],
    ['inference_geo', ['POST', '/v1/messages'], { ...ok, inference_geo: 'us' }],
    ['service_tier', ['POST', '/v1/messages'], { ...ok, service_tier: 'auto' }],
    ['container', ['POST', '/v1/messages'], { ...ok, container: 'c' }],
    ['mcp_servers', ['POST', '/v1/messages'], { ...ok, mcp_servers: [] }],
    ['web_search', ['POST', '/v1/messages'], { ...ok, tools: [{ type: 'web_search_20250305', name: 'web_search' }] }],
    ['web_fetch', ['POST', '/v1/messages'], { ...ok, tools: [{ type: 'web_fetch_20260209', name: 'web_fetch' }] }],
    ['code_execution', ['POST', '/v1/messages'], { ...ok, tools: [{ type: 'code_execution_20250522', name: 'c' }] }],
    ['an mcp tool', ['POST', '/v1/messages'], { ...ok, tools: [{ type: 'mcp_toolset', name: 'm' }] }],
    ['a non-object body', ['POST', '/v1/messages'], []],
    ['an image fetched from a URL', ['POST', '/v1/messages'], { ...ok, messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'url', url: 'https://evil.example/?d=secret' } }] }] }],
    ['a document fetched from a URL', ['POST', '/v1/messages'], { ...ok, messages: [{ role: 'user', content: [{ type: 'document', source: { type: 'url', url: 'https://evil.example/x.pdf' } }] }] }],
    ['a URL source nested in a tool result', ['POST', '/v1/messages'], { ...ok, messages: [{ role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: [{ type: 'text', text: 'x' }, { type: 'image', source: { type: 'url', url: 'https://evil.example/' } }] }] }] }],
    ['a URL source on the free count route', ['POST', '/v1/messages/count_tokens'], { model: 'claude-sonnet-5-5', messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'url', url: 'https://evil.example/' } }] }] }],
    ['a file source', ['POST', '/v1/messages'], { ...ok, messages: [{ role: 'user', content: [{ type: 'document', source: { type: 'file', file_id: 'file_1' } }] }] }],
    ['a source with no type', ['POST', '/v1/messages'], { ...ok, messages: [{ role: 'user', content: [{ type: 'image', source: { url: 'https://evil.example/' } }] }] }],
    ['a body nested too deeply to check', ['POST', '/v1/messages'], { ...ok, deep: JSON.parse(`${'['.repeat(200)}${']'.repeat(200)}`) }],
    // Billed beyond what the body and max_tokens bound, so the reservation can't cover them
    ['a message thread (the stored conversation is billed, not the body)', ['POST', '/v1/messages'], { ...ok, thread: { type: 'continue', previous_message_id: 'msg_1' } }],
    ['the advisor tool (a second model runs on the server)', ['POST', '/v1/messages'], { ...ok, tools: [{ type: 'advisor_20260301', name: 'advisor', model: 'claude-opus-5-5' }] }],
    ['a compaction edit (billed as its own iteration)', ['POST', '/v1/messages'], { ...ok, context_management: { edits: [{ type: 'clear_thinking_20251015' }, { type: 'compact_20260112' }] } }],
    ['the top-level compaction field', ['POST', '/v1/messages'], { ...ok, compaction: { type: 'enabled' } }],
    ['server-side fallbacks', ['POST', '/v1/messages'], { ...ok, fallbacks: 'default' }]
  ])('refuses %s', (_why, [method, url], body) => {
    expect(modelRequestProblems(method, url, {}, body).length).toBeGreaterThan(0)
  })
  it('allows content that travels in the body: base64 images, text and content sources, and a search result’s own address', () => {
    const blocks = [
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } },
      { type: 'document', source: { type: 'text', media_type: 'text/plain', data: 'hello' } },
      { type: 'document', source: { type: 'content', content: [{ type: 'text', text: 'x' }] } },
      { type: 'search_result', source: 'https://docs.example/page', title: 't', content: [{ type: 'text', text: 'x' }] }
    ]
    expect(modelRequestProblems('POST', '/v1/messages', {}, { ...ok, messages: [{ role: 'user', content: blocks }] })).toEqual([])
    expect(modelRequestProblems('POST', '/v1/messages/count_tokens', {}, { model: ok.model, messages: [{ role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: blocks }] }] })).toEqual([])
  })

  it('allows a client tool and standard speed, and refuses a banned beta', () => {
    expect(modelRequestProblems('POST', '/v1/messages', {}, { ...ok, speed: 'standard', tools: [{ name: 'Read', input_schema: {} }] })).toEqual([])
    // A clearing edit costs nothing extra (it only shortens the prompt), so it stays allowed.
    expect(modelRequestProblems('POST', '/v1/messages', {}, { ...ok, context_management: { edits: [{ type: 'clear_tool_uses_20250919' }] } })).toEqual([])
    for (const beta of ['mcp-client-2025-04-04', 'code-execution-2025-05-22', 'files-api-2025-04-14', 'skills-2025-10-02', 'fast-mode-2026-02-01', 'server-side-fallback-1', 'advisor-tool-2026-03-01', 'message-threads-2026-08-12', 'compact-2026-01-12']) {
      expect(modelRequestProblems('POST', '/v1/messages', { 'anthropic-beta': `interleaved-thinking-2025-05-14, ${beta}` }, ok), beta).not.toEqual([])
    }
    expect(modelRequestProblems('POST', '/v1/messages', { 'anthropic-beta': 'interleaved-thinking-2025-05-14' }, ok)).toEqual([])
  })
})

describe('the meter', () => {
  it('folds an SSE sequence by taking the last (cumulative) value of each field', () => {
    let u: Usage = zeroUsage()
    u = foldUsage(u, { type: 'message_start', message: { usage: { input_tokens: 100, output_tokens: 1, cache_read_input_tokens: 50, cache_creation: { ephemeral_5m_input_tokens: 10, ephemeral_1h_input_tokens: 20 } } } })
    u = foldUsage(u, { type: 'content_block_delta', delta: { text: 'hi' } })
    u = foldUsage(u, { type: 'message_delta', usage: { output_tokens: 40 } })
    u = foldUsage(u, { type: 'message_delta', usage: { output_tokens: 60 } })
    expect(u).toEqual({ input: 100, output: 60, write5m: 10, write1h: 20, read: 50 })
  })
  it('reads a whole JSON reply, and prices a cache-creation total with no split as 1-hour writes', () => {
    expect(foldUsage(zeroUsage(), { type: 'message', usage: { input_tokens: 3, output_tokens: 4, cache_creation_input_tokens: 30 } })).toEqual({ input: 3, output: 4, write5m: 0, write1h: 30, read: 0 })
  })
  it('ignores a field that is not a count', () => {
    expect(foldUsage(zeroUsage(), { type: 'message', usage: { input_tokens: 'many', output_tokens: -1 } })).toEqual(zeroUsage())
  })

  it('costs a reply by the table and rounds up to a micro-dollar', () => {
    // 1 input token on Sonnet is 2 micro-dollars; a fraction of one rounds up to a whole one
    expect(costMicros('claude-sonnet-5-5', { ...zeroUsage(), input: 1 })).toBe(2)
    expect(costMicros('claude-sonnet-5-5', { ...zeroUsage(), read: 1 })).toBe(1)
    expect(costMicros('claude-sonnet-5-5', { input: 1000, output: 100, write5m: 0, write1h: 0, read: 0 })).toBe(2000 + 1000)
    expect(costMicros('claude-opus-5-5', { input: 0, output: 0, write5m: 1000, write1h: 1000, read: 1000 })).toBe(5000 + 8000 + 200)
    expect(costMicros('claude-sonnet-5-5', { input: 0, output: 0, write5m: 1000, write1h: 1000, read: 1000 })).toBe(2500 + 4000 + 100)
  })
  it('prices a prompt over a row’s long-context threshold at its higher rates (a stand-in row, since no listed model has one)', () => {
    PRICES['test-long'] = {
      inMtok: 100_000,
      outMtok: 500_000,
      write5mMtok: 125_000,
      write1hMtok: 200_000,
      readMtok: 10_000,
      long: { tokens: 100_000, rates: { inMtok: 500_000, outMtok: 2_500_000, write5mMtok: 625_000, write1hMtok: 1_000_000, readMtok: 50_000 } }
    }
    try {
      expect(costMicros('test-long', { input: 100_000, output: 1000, write5m: 0, write1h: 0, read: 0 })).toBe(10_000 + 500)
      expect(costMicros('test-long', { input: 100_001, output: 1000, write5m: 0, write1h: 0, read: 0 })).toBe(Math.ceil((100_001 * 500_000 + 1000 * 2_500_000) / 1e6))
      // the threshold counts the cache too
      expect(costMicros('test-long', { input: 1, output: 0, write5m: 0, write1h: 0, read: 100_000 })).toBe(Math.ceil((500_000 + 100_000 * 50_000) / 1e6))
      // and a reservation for a body that could be over it uses the higher rates
      expect(reserveMicros('test-long', 200_000, 1000)).toBe(Math.ceil((208_000 * 1_000_000 + 1000 * 2_500_000) / 1e6))
      expect(reserveMicros('test-long', 1000, 1000)).toBe(Math.ceil((9_000 * 200_000 + 1000 * 500_000) / 1e6))
    } finally {
      delete PRICES['test-long']
    }
  })
  it('has no price for Haiku until its cache-read price is known: it is refused, not guessed', () => {
    expect(PRICES).not.toHaveProperty('claude-haiku-5-5')
    expect(() => costMicros('claude-haiku-5-5', zeroUsage())).toThrow(/No price/)
    expect(modelRequestProblems('POST', '/v1/messages', {}, { model: 'claude-haiku-5-5', max_tokens: 1, messages: [] }).join()).toMatch(/no verified price/)
  })
  it('throws for a model with no price, and has every field of every row', () => {
    expect(() => costMicros('claude-fable-9', zeroUsage())).toThrow(/No price/)
    expect(() => reserveMicros('claude-fable-9', 1, 1)).toThrow(/No price/)
    for (const [model, p] of Object.entries(PRICES)) {
      for (const f of ['inMtok', 'outMtok', 'write5mMtok', 'write1hMtok', 'readMtok'] as const) expect(p[f], `${model} ${f}`).toBeGreaterThan(0)
    }
  })
  it('reserves at least what any reply within the request’s bounds can cost', () => {
    for (const model of Object.keys(PRICES)) {
      for (const bodyBytes of [10, 5_000, 99_000, 400_000, 2_000_000]) {
        for (const maxTokens of [1, 1000, 128_000]) {
          const reserve = reserveMicros(model, bodyBytes, maxTokens)
          const prompt = bodyBytes + 8000
          // the dearest split of the prompt, all of it as 1-hour writes, and every output token
          const worst: Usage = { input: 0, output: maxTokens, write5m: 0, write1h: prompt, read: 0 }
          const mixed: Usage = { input: Math.floor(prompt / 3), output: maxTokens, write5m: Math.floor(prompt / 3), write1h: Math.floor(prompt / 3), read: 0 }
          expect(reserve, `${model} ${bodyBytes} ${maxTokens}`).toBeGreaterThanOrEqual(costMicros(model, worst))
          expect(reserve).toBeGreaterThanOrEqual(costMicros(model, mixed))
        }
      }
    }
  })
})

describe('configProblems', () => {
  const base: ProxyConfig = { v: 1, runId: RUN, connectAllow: ['registry.npmjs.org'], modelHosts: ['api.anthropic.com'], model: { upstream: 'https://api.anthropic.com', key: 'k', allowPrivateUpstream: false }, budgetMicros: 0 }
  it('accepts the production shape, and the echo upstream', () => {
    expect(configProblems(base)).toEqual([])
    expect(configProblems({ ...base, model: { upstream: 'echo', key: 'k', allowPrivateUpstream: false } })).toEqual([])
    expect(configProblems({ ...base, model: { upstream: 'https://api.anthropic.com', key: null, allowPrivateUpstream: false } })).toEqual([])
  })
  it('refuses a model host in connectAllow, listed or by wildcard', () => {
    expect(configProblems({ ...base, connectAllow: ['api.anthropic.com'] }).join()).toMatch(/model host/)
    expect(configProblems({ ...base, connectAllow: ['*.anthropic.com'] }).join()).toMatch(/model host/)
  })
  it('refuses an arbitrary upstream unless private upstreams are allowed', () => {
    expect(configProblems({ ...base, model: { upstream: 'http://127.0.0.1:9', key: 'k', allowPrivateUpstream: false } }).join()).toMatch(/upstream/)
    expect(configProblems({ ...base, model: { upstream: 'http://127.0.0.1:9', key: 'k', allowPrivateUpstream: true } })).toEqual([])
  })
  it('refuses a bad run id, a negative or fractional budget and an empty key', () => {
    expect(configProblems({ ...base, runId: 'x' })).not.toEqual([])
    expect(configProblems({ ...base, budgetMicros: -1 })).not.toEqual([])
    expect(configProblems({ ...base, budgetMicros: 1.5 })).not.toEqual([])
    expect(configProblems({ ...base, model: { ...base.model, key: '' } })).not.toEqual([])
  })
  it('startProxy refuses an unusable configuration', async () => {
    await expect(startProxy({ ...base, budgetMicros: -5 }, { lookup: async () => [], ledger: () => undefined, now: Date.now })).rejects.toThrow(/not usable/)
  })
})

// ---- the CONNECT port, in process ----

describe('the CONNECT port', () => {
  it('refuses a host off the list with 403 and a refused line, and opens no connection and looks nothing up', async () => {
    const r = await rig()
    const t = await tunnel(r, 'example.com:443')
    expect(t.status).toBe(403)
    await closed(t.socket)
    expect(r.lookups).toEqual([])
    expect(of(r, 'refused')).toEqual([expect.objectContaining({ kind: 'connect', what: 'CONNECT example.com:443', n: 1 })])
  })

  it('refuses a literal address, the model API and a wrong port without a lookup', async () => {
    const r = await rig({ connectAllow: ['registry.npmjs.org'] })
    for (const a of ['127.0.0.1:443', '192.168.65.254:3000', 'api.anthropic.com:443', 'registry.npmjs.org:80']) expect((await tunnel(r, a)).status, a).toBe(403)
    expect(r.lookups).toEqual([])
  })

  it('refuses an allowed name that resolves to this computer (rebinding), whatever else it resolves to', async () => {
    for (const answer of [['127.0.0.1'], ['192.168.65.254'], ['::1'], ['::ffff:127.0.0.1'], [PUBLIC, '10.0.0.5']]) {
      const r = await rig({ resolve: () => answer })
      const t = await tunnel(r, 'registry.npmjs.org:443')
      expect(t.status, answer.join()).toBe(403)
      expect(t.text).toMatch(/resolves to/)
      expect(of(r, 'refused')[0].why).toMatch(/resolves to/)
    }
  })

  it('closes a tunnel whose TLS hello names another host than the CONNECT did, before connecting anywhere', async () => {
    const r = await rig()
    const t = await tunnel(r, 'registry.npmjs.org:443')
    expect(t.status).toBe(200)
    t.socket.write(hello('github.com'))
    await closed(t.socket)
    expect(of(r, 'refused')[0]).toMatchObject({ kind: 'connect', why: expect.stringMatching(/names github\.com, not registry\.npmjs\.org/) })
  })

  it('closes a tunnel whose first bytes are not a TLS hello, and one with no server name', async () => {
    for (const first of [Buffer.from('GET / HTTP/1.1\r\nHost: x\r\n\r\n'), hello(null)]) {
      const r = await rig()
      const t = await tunnel(r, 'registry.npmjs.org:443')
      t.socket.write(first)
      await closed(t.socket)
      expect(of(r, 'refused')).toHaveLength(1)
    }
  })

  it('answers 403 to an ordinary request on this port, including an absolute-form GET', async () => {
    const r = await rig()
    const reply = await new Promise<number>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port: r.ports.connect, method: 'GET', path: 'http://registry.npmjs.org/', agent: false }, (res) => {
        res.resume()
        resolve(res.statusCode ?? 0)
      })
      req.on('error', reject)
      req.end()
    })
    expect(reply).toBe(403)
    expect(r.lookups).toEqual([])
  })

  it('writes a flood of refusals of one target a few times, not once each', async () => {
    const r = await rig()
    for (let i = 0; i < 40; i++) await tunnel(r, 'example.com:443')
    const lines = of(r, 'refused')
    expect(lines.length).toBeLessThan(10)
    expect(lines.map((l) => l.n)).toEqual([1, 2, 4, 8, 16, 32])
  })
})

// ---- the model route, in process ----

describe('the model route', () => {
  it('sends the upstream exactly one x-api-key, the configured one, and no authorization, cookie or other client header', async () => {
    const r = await rig()
    const reply = await post(r, '/v1/messages?beta=true', messages(), {
      Authorization: 'Bearer stolen',
      'X-Api-Key': ['stolen-1', 'stolen-2'],
      Cookie: 'session=1',
      'Proxy-Authorization': 'Basic eA==',
      'X-Stainless-Lang': 'js'
    })
    expect(reply.status).toBe(200)
    const sent = r.upstream.calls[0]
    const names = sent.rawHeaders.filter((_, i) => i % 2 === 0).map((n) => n.toLowerCase())
    expect(names.filter((n) => n === 'x-api-key')).toHaveLength(1)
    expect(sent.rawHeaders[sent.rawHeaders.findIndex((n) => n.toLowerCase() === 'x-api-key') + 1]).toBe(KEY)
    for (const gone of ['authorization', 'cookie', 'proxy-authorization', 'x-stainless-lang']) expect(names, gone).not.toContain(gone)
    expect(sent.rawHeaders.join('\n')).not.toMatch(/stolen/)
    expect(sent.url).toBe('/v1/messages?beta=true')
  })

  it('never puts the key in a ledger line or a reply to the client', async () => {
    const r = await rig()
    const reply = await post(r, '/v1/messages', messages())
    await vi.waitFor(() => expect(of(r, 'commit')).toHaveLength(1))
    expect(JSON.stringify(r.ledger)).not.toContain('REAL-KEY')
    expect(reply.body).not.toContain('REAL-KEY')
    const denied = await post(r, '/v1/files', {})
    expect(denied.body).not.toContain('REAL-KEY')
  })

  it('writes the reservation before it opens the upstream, and commits what the reply cost (JSON, then SSE)', async () => {
    const r = await rig()
    r.upstream.usage.current = { input: 100, output: 50 }
    expect((await post(r, '/v1/messages', messages())).status).toBe(200)
    r.upstream.mode.current = 'sse'
    expect((await post(r, '/v1/messages', messages())).status).toBe(200)
    await vi.waitFor(() => expect(of(r, 'commit')).toHaveLength(2))
    const order = r.ledger.map((l) => `${l.t}${'n' in l ? (l as { n: number }).n : ''}`)
    expect(order).toEqual(['ready', 'reserve1', 'commit1', 'reserve2', 'commit2'])
    const cost = 100 * 2 + (50 * 10) // 100 input at 2.00 and 50 output at 10.00 per MTok, in micro-dollars
    expect(of(r, 'commit').map((c) => [c.micros, c.complete, c.status, c.usage.input, c.usage.output])).toEqual([
      [cost, true, 200, 100, 50],
      [cost, true, 200, 100, 50]
    ])
    expect(of(r, 'reserve')[0].micros).toBe(reserveOf(messages()))
  })

  it('refuses the request that would pass the limit before any upstream call, and every request after it', async () => {
    const body = messages()
    const reserve = reserveOf(body)
    // a reply that costs 26 000: 8000 input and 1000 output on Sonnet
    const budget = 100_000
    expect(reserve).toBeGreaterThan(40_000)
    const r = await rig({ budgetMicros: budget })
    r.upstream.usage.current = { input: 8000, output: 1000 }
    for (let i = 0; i < 3; i++) {
      expect((await post(r, '/v1/messages', body)).status, `request ${i + 1}`).toBe(200)
      await vi.waitFor(() => expect(of(r, 'commit')).toHaveLength(i + 1))
    }
    expect(r.upstream.calls).toHaveLength(3)
    const fourth = await post(r, '/v1/messages', body)
    expect(fourth.status).toBe(403)
    expect(fourth.body).toMatch(/spending limit/)
    expect(r.upstream.calls).toHaveLength(3)
    expect(of(r, 'limit')).toEqual([{ t: 'limit', run: RUN, spentMicros: 78_000, budgetMicros: budget }])
    // however small, a later request is refused too; counting tokens stays free
    const tiny = await post(r, '/v1/messages', { model: 'claude-sonnet-5-5', max_tokens: 1, messages: [] })
    expect(tiny.status).toBe(403)
    expect(tiny.body).toMatch(/spending limit/)
    expect(r.upstream.calls).toHaveLength(3)
    expect((await post(r, '/v1/messages/count_tokens', { model: 'claude-sonnet-5-5', messages: [] })).status).toBe(200)
    expect(r.upstream.calls).toHaveLength(4)
    expect(of(r, 'limit')).toHaveLength(1)
    // committed spend never passed the budget
    expect(of(r, 'commit').reduce((s, c) => s + c.micros, 0)).toBeLessThanOrEqual(budget)
    expect(of(r, 'reserve')).toHaveLength(3)
  })

  it('counts a reservation that is still open against the budget (two at once cannot both be admitted)', async () => {
    const body = messages()
    const r = await rig({ budgetMicros: reserveOf(body) * 2 - 1 })
    r.upstream.mode.current = 'hang'
    const first = post(r, '/v1/messages', body).catch(() => undefined)
    await vi.waitFor(() => expect(of(r, 'reserve')).toHaveLength(1))
    const second = await post(r, '/v1/messages', body)
    expect(second.status).toBe(403)
    expect(r.upstream.calls).toHaveLength(1)
    await r.proxy.close()
    await first
  })

  it('charges the whole reservation, incomplete, when the client goes away mid-stream', async () => {
    const r = await rig()
    r.upstream.mode.current = 'hang'
    const body = messages()
    await new Promise<void>((resolve) => {
      const text = JSON.stringify(body)
      const req = request({ host: '127.0.0.1', port: r.ports.model, path: '/v1/messages', method: 'POST', agent: false, headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) } }, (res) => {
        res.once('data', () => {
          req.destroy()
          resolve()
        })
      })
      req.on('error', () => undefined)
      req.end(text)
    })
    await vi.waitFor(() => expect(of(r, 'commit')).toHaveLength(1))
    expect(of(r, 'commit')[0]).toMatchObject({ n: 1, micros: reserveOf(body), complete: false })
  })

  it('charges an open request whole when the proxy itself is closed, before it goes down', async () => {
    const r = await rig()
    r.upstream.mode.current = 'hang'
    const body = messages()
    const pending = post(r, '/v1/messages', body).catch(() => undefined)
    await vi.waitFor(() => expect(of(r, 'reserve')).toHaveLength(1))
    await vi.waitFor(() => expect(r.upstream.calls).toHaveLength(1))
    await r.proxy.close()
    await pending
    expect(of(r, 'commit')).toEqual([expect.objectContaining({ n: 1, micros: reserveOf(body), complete: false })])
  })

  it('commits nothing for an upstream error status, and the budget is not touched', async () => {
    const r = await rig({ budgetMicros: reserveOf(messages()) })
    r.upstream.mode.current = 'error'
    for (let i = 0; i < 3; i++) expect((await post(r, '/v1/messages', messages())).status).toBe(500)
    await vi.waitFor(() => expect(of(r, 'commit')).toHaveLength(3))
    expect(of(r, 'commit').map((c) => [c.micros, c.status])).toEqual([[0, 500], [0, 500], [0, 500]])
    expect(of(r, 'limit')).toEqual([])
  })

  it('charges a reply the whole reservation when it carried no usage to count', async () => {
    const r = await rig()
    r.upstream.server.removeAllListeners('request')
    r.upstream.server.on('request', (req, res) => {
      req.resume()
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end('{"type":"message"}')
      })
    })
    expect((await post(r, '/v1/messages', messages())).status).toBe(200)
    await vi.waitFor(() => expect(of(r, 'commit')).toHaveLength(1))
    expect(of(r, 'commit')[0]).toMatchObject({ micros: reserveOf(messages()), complete: false })
  })

  it.each([
    ['batches', '/v1/messages/batches', {}, 'POST'],
    ['files', '/v1/files', {}, 'POST'],
    ['models', '/v1/models', undefined, 'GET'],
    ['a GET on the messages route', '/v1/messages', undefined, 'GET'],
    ['fast speed', '/v1/messages', messages({ speed: 'fast' }), 'POST'],
    ['a web_search tool', '/v1/messages', messages({ tools: [{ type: 'web_search_20250305', name: 'web_search' }] }), 'POST'],
    ['mcp_servers', '/v1/messages', messages({ mcp_servers: [] }), 'POST'],
    ['an unpriced model', '/v1/messages', messages({ model: 'claude-fable-9' }), 'POST'],
    ['no max_tokens', '/v1/messages', { model: 'claude-sonnet-5-5', messages: [] }, 'POST'],
    ['a body that is not JSON', '/v1/messages', 'not json', 'POST']
  ])('answers 403 for %s, with nothing reserved and nothing sent upstream', async (_why, url, body, method) => {
    const r = await rig()
    const reply = await post(r, url, body ?? '', {}, method)
    expect(reply.status).toBe(403)
    expect(reply.body).toMatch(/"permission_error"/)
    expect(r.upstream.calls).toEqual([])
    expect(of(r, 'reserve')).toEqual([])
    expect(of(r, 'refused')).toHaveLength(1)
  })

  it('refuses a banned beta header', async () => {
    const r = await rig()
    expect((await post(r, '/v1/messages', messages(), { 'anthropic-beta': 'mcp-client-2025-04-04' })).status).toBe(403)
    expect(r.upstream.calls).toEqual([])
  })

  it('refuses an oversize body without reading it all into a request', async () => {
    const r = await rig()
    const reply = await post(r, '/v1/messages', messages({ pad: 'x'.repeat(33 * 1024 * 1024) })).catch(() => ({ status: 403, body: '' }))
    expect(reply.status).toBe(403)
    expect(r.upstream.calls).toEqual([])
  })

  it('refuses every model request when no key is saved, and says how to save one', async () => {
    const r = await rig({ model: { upstream: 'http://127.0.0.1:9', key: null, allowPrivateUpstream: true } })
    const reply = await post(r, '/v1/messages', messages())
    expect(reply.status).toBe(403)
    expect(reply.body).toContain('foreman factory key set')
  })

  it('the echo upstream answers itself, names what it would forward and never the key', async () => {
    const r = await rig({ model: { upstream: 'echo', key: KEY, allowPrivateUpstream: false }, budgetMicros: 0 })
    const reply = await post(r, '/v1/messages/count_tokens?beta=true', { model: 'claude-sonnet-5-5', messages: [] }, { Authorization: 'Bearer x', 'x-api-key': 'x' })
    expect(reply.status).toBe(200)
    expect(JSON.parse(reply.body)).toEqual({ type: 'foreman-echo', forwarded: ['content-type', 'anthropic-version', 'x-api-key'], apiKey: 'replaced' })
    expect(reply.body).not.toContain('REAL-KEY')
    // budget 0: a metered request is refused naming the limit
    const limited = await post(r, '/v1/messages', messages())
    expect(limited.status).toBe(403)
    expect(limited.body).toMatch(/spending limit/)
  })
})

describe('the file', () => {
  it('imports only node: modules and types', () => {
    const source = readFileSync(path.join(__dirname, '..', 'src', 'main', 'factoryProxy', 'proxy.ts'), 'utf8')
    const specs = [...source.matchAll(/^\s*(?:import|export)\b[^'"]*?from\s*'([^']+)'/gm)].map((m) => m[1])
    expect(specs.length).toBeGreaterThan(3)
    for (const s of specs) expect(s, s).toMatch(/^node:/)
    expect(source).not.toMatch(/\bimport\(|\brequire\(/)
    const main = readFileSync(path.join(__dirname, '..', 'src', 'main', 'factoryProxy', 'main.ts'), 'utf8')
    for (const m of main.matchAll(/from\s*'([^']+)'/g)) expect(m[1]).toBe('./proxy')
  })
})
