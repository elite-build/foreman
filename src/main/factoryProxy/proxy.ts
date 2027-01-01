// The egress proxy of the software factory (docs/research/software-factory-impl.md §5.2). It runs inside its own
// container, on the app's internal network and on an egress network of its own, and is the only thing a work-order
// container can reach. It does two jobs: a CONNECT tunnel to a short list of hosts (npm), and the model route, where it
// replaces whatever credential the client sends with the real one (a key, or a subscription token; only this process holds it), refuses what the factory
// doesn't need and meters every reply against a budget fixed when it started.
//
// This file imports only `node:*` modules. It is bundled alone (factoryProxy.js) and its text goes into the container
// over stdin, so a value import from anywhere else would make the bundler share a chunk with the app. Main imports
// types from here, never values.
import { lookup as dnsLookup } from 'node:dns/promises'
import { writeSync } from 'node:fs'
import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { connect as netConnect, isIP, type AddressInfo, type LookupFunction, type Socket } from 'node:net'
import { StringDecoder } from 'node:string_decoder'

export interface ProxyConfig {
  v: 1
  // /^r-[0-9a-f]{12}$/, in every ledger line
  runId: string
  // lower-case host or *.suffix; never a model host
  connectAllow: string[]
  // ['api.anthropic.com']: refused on CONNECT
  modelHosts: string[]
  model: { upstream: 'https://api.anthropic.com' | 'echo' | string; key: string | null; allowPrivateUpstream: boolean }
  // what this run may spend, integer >= 0
  budgetMicros: number
  // 'subscription': the credential is a Claude subscription token sent as a bearer, and the budget is `budgetTurns` model
  // calls (D19, D20). Absent or 'api': an API key and `budgetMicros`, month 1's.
  auth?: 'subscription' | 'api'
  // integer >= 0; read only when `auth` is 'subscription'
  budgetTurns?: number
}

/** What the echo upstream reports it did with the client's credentials (tests): `bearer` is for subscription mode. */
export interface EchoReply {
  type: 'foreman-echo'
  forwarded: string[]
  apiKey: 'replaced' | 'missing'
  bearer?: 'replaced' | 'missing'
}

export interface ProxyIo {
  lookup(host: string): Promise<string[]>
  // One JSON text per line; the caller adds the `LEDGER ` prefix and the newline, and must make the write synchronous.
  ledger(line: string): void
  now(): number
  // Where to listen. Absent (tests): 127.0.0.1 and ports the system picks.
  listen?: { host: string; connect: number; model: number }
}

export interface Usage {
  input: number
  output: number
  write5m: number
  write1h: number
  read: number
}

export type LedgerLine =
  | { t: 'ready'; run: string; ports: { connect: number; model: number } }
  | { t: 'reserve'; run: string; n: number; model: string; micros: number }
  // `tokens` is what the call used, kept for the records in every mode (in subscription mode `micros` is 0 and the call
  // counts as one turn).
  | { t: 'commit'; run: string; n: number; model: string; micros: number; usage: Usage; status: number; complete: boolean; tokens?: Usage }
  | { t: 'limit'; run: string; spentMicros: number; budgetMicros: number }
  // The upstream said the plan's usage limit is reached (D21); the reset time is known when its headers gave one (ISO).
  | { t: 'usage-limit'; run: string; resetsAt?: string }
  // `n` counts how often this target was refused so far; a line is written at 1, 2, 4, 8 … so a flood can't push the
  // lines that matter out of Docker's rotating log.
  | { t: 'refused'; run: string; kind: 'connect' | 'model'; what: string; why: string; n?: number }
  // Made by the main side when it settles a proxy, never by the proxy itself.
  | { t: 'ended'; run: string; refused: number; top: { kind: 'connect' | 'model'; what: string; n: number }[] }

// ---- prices ----

export interface Price {
  inMtok: number
  outMtok: number
  write5mMtok: number
  write1hMtok: number
  readMtok: number
}
export interface ModelPrice extends Price {
  // A prompt (input + cache reads + cache writes) of more than `tokens` is priced with `rates` instead.
  long?: { tokens: number; rates: Price }
}

/**
 * Micro-dollars (1e-6 USD) per million tokens: 4 000 000 is $4.00 per MTok. From the Claude API reference as cached
 * 2026-11-03. UPDATE HERE ONLY: a model that isn't listed is refused (fail closed), and so is one with a missing field.
 *   claude-opus-5-5    input 4.00, output 20.00, cache read 0.20
 *   claude-sonnet-5-5  input 2.00, output 10.00, cache read 0.10
 * Cache writes are 1.25 x input for the 5-minute cache and 2 x input for the 1-hour cache.
 *
 * NOT LISTED, on purpose: claude-haiku-5-5. The reference gave input 0.10 and output 0.50 for prompts up to 100K tokens
 * and 0.50 and 2.50 beyond, but no cache-read price, so it has no verified price and is refused until it has one. To add
 * it, fill in the read price(s) and put this row in (the `long` tier is already handled):
 *   'claude-haiku-5-5': { inMtok: 100_000, outMtok: 500_000, write5mMtok: 125_000, write1hMtok: 200_000, readMtok: <from the page>,
 *     long: { tokens: 100_000, rates: { inMtok: 500_000, outMtok: 2_500_000, write5mMtok: 625_000, write1hMtok: 1_000_000, readMtok: <from the page> } } }
 */
export const PRICES: Record<string, ModelPrice> = {
  'claude-opus-5-5': { inMtok: 4_000_000, outMtok: 20_000_000, write5mMtok: 5_000_000, write1hMtok: 8_000_000, readMtok: 200_000 },
  'claude-sonnet-5-5': { inMtok: 2_000_000, outMtok: 10_000_000, write5mMtok: 2_500_000, write1hMtok: 4_000_000, readMtok: 100_000 }
}

const priced = (model: string): ModelPrice | undefined => (typeof model === 'string' && Object.hasOwn(PRICES, model) ? PRICES[model] : undefined)

const ZERO: Usage = { input: 0, output: 0, write5m: 0, write1h: 0, read: 0 }
export const zeroUsage = (): Usage => ({ ...ZERO })

/** What a reply cost, rounded up to a micro-dollar. Throws for a model that isn't priced. */
export function costMicros(model: string, u: Usage): number {
  const p = priced(model)
  if (!p) throw new Error(`No price for ${model}`)
  const prompt = u.input + u.write5m + u.write1h + u.read
  const r = p.long && prompt > p.long.tokens ? p.long.rates : p
  return Math.ceil((u.input * r.inMtok + u.output * r.outMtok + u.write5m * r.write5mMtok + u.write1h * r.write1hMtok + u.read * r.readMtok) / 1e6)
}

// What the API adds beyond the body (the tool-use system prompt and the like), counted as input tokens.
const EXTRA_INPUT_TOKENS = 8_000

/**
 * The most a request can cost, reserved before it is sent. A token is at least one byte, so the body bounds the prompt;
 * every input token is priced as the dearest kind (a 1-hour cache write), and every output token as `max_tokens`.
 */
export function reserveMicros(model: string, bodyBytes: number, maxTokens: number): number {
  const p = priced(model)
  if (!p) throw new Error(`No price for ${model}`)
  const prompt = bodyBytes + EXTRA_INPUT_TOKENS
  const r = p.long && prompt > p.long.tokens ? p.long.rates : p
  return Math.ceil((prompt * Math.max(r.inMtok, r.write1hMtok, r.write5mMtok, r.readMtok) + maxTokens * r.outMtok) / 1e6)
}

const count = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : undefined)

/**
 * Folds one parsed SSE `data:` object (or a whole JSON reply) into the usage so far. The API's counts are cumulative, so
 * the last value of each field wins: `message_start.message.usage`, each `message_delta.usage`, or a reply's `usage`.
 */
export function foldUsage(acc: Usage, event: unknown): Usage {
  const e = (event ?? {}) as { type?: unknown; message?: { usage?: unknown }; usage?: unknown }
  const raw = e.type === 'message_start' ? e.message?.usage : e.usage
  if (!raw || typeof raw !== 'object') return acc
  const u = raw as Record<string, unknown>
  const next = { ...acc }
  const input = count(u.input_tokens)
  if (input !== undefined) next.input = input
  const output = count(u.output_tokens)
  if (output !== undefined) next.output = output
  const read = count(u.cache_read_input_tokens)
  if (read !== undefined) next.read = read
  const split = u.cache_creation && typeof u.cache_creation === 'object' ? (u.cache_creation as Record<string, unknown>) : undefined
  const w5 = count(split?.ephemeral_5m_input_tokens)
  const w1 = count(split?.ephemeral_1h_input_tokens)
  if (w5 !== undefined || w1 !== undefined) {
    next.write5m = w5 ?? 0
    next.write1h = w1 ?? 0
  } else {
    // Only the total is known: price all of it as the dearer, 1-hour kind.
    const total = count(u.cache_creation_input_tokens)
    if (total !== undefined) {
      next.write5m = 0
      next.write1h = total
    }
  }
  return next
}

// ---- addresses ----

function blockedV4(o: number[]): string | null {
  const [a, b, c] = o
  if (a === 0) return 'this network (0.0.0.0/8)'
  if (a === 10) return 'a private address (10.0.0.0/8)'
  if (a === 100 && b >= 64 && b <= 127) return 'a shared address (100.64.0.0/10)'
  if (a === 127) return 'this computer’s loopback (127.0.0.0/8)'
  if (a === 169 && b === 254) return 'a link-local address (169.254.0.0/16)'
  if (a === 172 && b >= 16 && b <= 31) return 'a private address (172.16.0.0/12)'
  if (a === 192 && b === 168) return 'a private address (192.168.0.0/16, which holds Docker Desktop’s gateway to this computer)'
  if (a === 192 && b === 0 && c === 0) return 'a reserved address (192.0.0.0/24)'
  if (a === 192 && b === 0 && c === 2) return 'a documentation address (192.0.2.0/24)'
  if (a === 198 && (b === 18 || b === 19)) return 'a benchmark address (198.18.0.0/15)'
  if (a === 198 && b === 51 && c === 100) return 'a documentation address (198.51.100.0/24)'
  if (a === 203 && b === 0 && c === 113) return 'a documentation address (203.0.113.0/24)'
  if (a >= 224) return 'a multicast or reserved address (224.0.0.0 and up)'
  return null
}

/** Eight 16-bit groups, or null when `ip` isn't an IPv6 address. */
function parseV6(ip: string): number[] | null {
  let text = ip
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(text)
  if (dotted) {
    const o = dotted[1].split('.').map(Number)
    if (o.length !== 4 || o.some((n) => n > 255)) return null
    text = `${text.slice(0, -dotted[1].length)}${((o[0] << 8) | o[1]).toString(16)}:${((o[2] << 8) | o[3]).toString(16)}`
  }
  const halves = text.split('::')
  if (halves.length > 2) return null
  const side = (s: string): number[] | null => {
    if (s === '') return []
    const groups = s.split(':')
    const out: number[] = []
    for (const g of groups) {
      if (!/^[0-9a-f]{1,4}$/i.test(g)) return null
      out.push(parseInt(g, 16))
    }
    return out
  }
  const head = side(halves[0])
  const tail = halves.length === 2 ? side(halves[1]) : []
  if (!head || !tail) return null
  if (halves.length === 1) return head.length === 8 ? head : null
  const fill = 8 - head.length - tail.length
  if (fill < 1) return null
  return [...head, ...new Array<number>(fill).fill(0), ...tail]
}

const v4Of = (hi: number, lo: number): number[] => [hi >> 8, hi & 255, lo >> 8, lo & 255]

/** Why this address may not be connected to, or null for a public one. Anything that isn't an IP address is blocked. */
export function blockedAddress(ip: string): string | null {
  if (typeof ip !== 'string' || ip.includes('%')) return 'not a plain IP address'
  const kind = isIP(ip)
  if (kind === 4) return blockedV4(ip.split('.').map(Number))
  if (kind !== 6) return 'not an IP address'
  const g = parseV6(ip)
  if (!g) return 'not an IP address'
  const lead = g.slice(0, 5).every((x) => x === 0)
  if (g.slice(0, 7).every((x) => x === 0)) return g[7] === 1 ? 'this computer’s loopback (::1)' : g[7] === 0 ? 'the unspecified address (::)' : blockedV4(v4Of(g[6], g[7])) ?? 'an IPv4-compatible address'
  if (lead && g[5] === 0xffff) {
    const why = blockedV4(v4Of(g[6], g[7]))
    return why ? `an IPv4-mapped form of ${why}` : null
  }
  if (lead && g[5] === 0) return 'an IPv4-compatible address'
  // NAT64 and 6to4 carry an IPv4 address: it must be a public one.
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) {
    const why = blockedV4(v4Of(g[6], g[7]))
    return why ? `a NAT64 form of ${why}` : null
  }
  if (g[0] === 0x2002) {
    const why = blockedV4(v4Of(g[1], g[2]))
    return why ? `a 6to4 form of ${why}` : null
  }
  if ((g[0] & 0xfe00) === 0xfc00) return 'a unique-local address (fc00::/7)'
  if ((g[0] & 0xffc0) === 0xfe80) return 'a link-local address (fe80::/10)'
  if ((g[0] & 0xffc0) === 0xfec0) return 'a site-local address (fec0::/10)'
  if ((g[0] & 0xff00) === 0xff00) return 'a multicast address (ff00::/8)'
  return null
}

// ---- CONNECT ----

/** The host of `CONNECT <authority>` when it may be tunnelled to, or why not. A host is checked by name here and by address later. */
export function connectTarget(authority: string, c: Pick<ProxyConfig, 'connectAllow' | 'modelHosts'>): { host: string } | { refused: string } {
  if (typeof authority !== 'string' || !authority || authority.length > 300) return { refused: 'not a host and port' }
  if (authority.includes('@')) return { refused: 'a user part in the address' }
  if (authority.startsWith('[')) return { refused: 'an IP address; only names on the list are allowed' }
  const colons = authority.split(':').length - 1
  if (colons > 1) return { refused: 'an IP address; only names on the list are allowed' }
  if (colons !== 1) return { refused: 'no port (only CONNECT host:443 is allowed)' }
  const [rawHost, port] = authority.split(':')
  if (port !== '443') return { refused: `port ${port.slice(0, 10)} (only 443 is allowed)` }
  const host = (rawHost.endsWith('.') ? rawHost.slice(0, -1) : rawHost).toLowerCase()
  if (!host || !/^[a-z0-9.-]+$/.test(host) || host.includes('..') || host.startsWith('.')) return { refused: 'not a host name' }
  if (isIP(host) !== 0) return { refused: 'an IP address; only names on the list are allowed' }
  if (c.modelHosts.some((m) => m.toLowerCase() === host)) return { refused: 'the model API, which is reached only through the metered model route' }
  const allowed = c.connectAllow.some((entry) => {
    const e = entry.toLowerCase()
    if (e.startsWith('*.')) return host.endsWith(e.slice(1)) && host.length > e.length - 1
    return host === e
  })
  if (!allowed) return { refused: 'not on the list of hosts this app may reach' }
  return { host }
}

/** The server name of a TLS ClientHello held whole in one record, lower-cased; null when there is none or it isn't one. */
export function sniOf(clientHello: Uint8Array): string | null {
  const b = clientHello
  let i = 0
  const need = (n: number): boolean => i + n <= b.length
  try {
    if (!need(5) || b[0] !== 0x16) return null
    const recordEnd = 5 + ((b[3] << 8) | b[4])
    if (recordEnd > b.length) return null
    i = 5
    if (!need(4) || b[i] !== 0x01) return null
    const helloEnd = i + 4 + ((b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3])
    if (helloEnd > recordEnd) return null
    i += 4 + 2 + 32
    if (!need(1)) return null
    i += 1 + b[i]
    if (!need(2)) return null
    i += 2 + ((b[i] << 8) | b[i + 1])
    if (!need(1)) return null
    i += 1 + b[i]
    if (!need(2)) return null
    const extEnd = i + 2 + ((b[i] << 8) | b[i + 1])
    i += 2
    if (extEnd > helloEnd) return null
    while (i + 4 <= extEnd) {
      const type = (b[i] << 8) | b[i + 1]
      const len = (b[i + 2] << 8) | b[i + 3]
      i += 4
      if (i + len > extEnd) return null
      if (type === 0) {
        // server_name_list: length, then entries of name_type (0 = host_name), length and the name
        let j = i + 2
        const listEnd = i + 2 + ((b[i] << 8) | b[i + 1])
        if (listEnd > i + len) return null
        while (j + 3 <= listEnd) {
          const nameLen = (b[j + 1] << 8) | b[j + 2]
          if (j + 3 + nameLen > listEnd) return null
          if (b[j] === 0) {
            const name = Buffer.from(b.subarray(j + 3, j + 3 + nameLen)).toString('latin1').toLowerCase()
            return /^[a-z0-9.-]+$/.test(name) ? (name.endsWith('.') ? name.slice(0, -1) : name) : null
          }
          j += 3 + nameLen
        }
        return null
      }
      i += len
    }
    return null
  } catch {
    return null
  }
}

// ---- the model route ----

export const MAX_BODY_BYTES = 32 * 1024 * 1024
const MAX_TOKENS_LIMIT = 128_000
// The reservation is bounded by the body and max_tokens. Anything the API bills beyond that is refused: a message thread
// (a continue request is billed for the stored conversation, not its small body), the advisor tool (a second model runs on
// the server), compaction (its summarizing call is billed as its own iteration, outside the top-level usage the meter
// reads) and server-side fallbacks (another model's prices).
const REFUSED_BETA = ['mcp-client', 'code-execution', 'files-api', 'skills', 'fast-mode', 'server-side-fallback', 'advisor-tool', 'message-threads', 'compact']
const REFUSED_TOOL = ['web_search', 'web_fetch', 'code_execution', 'mcp', 'advisor']
const REFUSED_FIELDS = ['inference_geo', 'service_tier', 'container', 'mcp_servers', 'thread', 'compaction', 'fallbacks']
// A content block's `source` the API would fetch from a URL (or a file) on its own servers: a way to any host, outside the
// allowlist and outside the reservation. Only what travels in the body is allowed.
const SOURCE_TYPES = ['base64', 'text', 'content']
const MAX_WALK_DEPTH = 64
const SUBSCRIPTION_MODEL = /^claude-[a-z0-9-]{1,80}$/
const MESSAGES = '/v1/messages'
const COUNT_TOKENS = '/v1/messages/count_tokens'

/** The request's headers by lower-case name; repeated ones are joined with a comma. `raw` is IncomingMessage.rawHeaders. */
export function headerMap(raw: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const name = raw[i].toLowerCase()
    out[name] = name in out ? `${out[name]}, ${raw[i + 1]}` : raw[i + 1]
  }
  return out
}

/** The beta that lets a Claude subscription token (an OAuth bearer) be used on the messages route. */
export const OAUTH_BETA = 'oauth-2025-04-20'

/**
 * What goes to the upstream: only these headers, with the real credential as the only one. Works from the raw list so
 * a repeated or oddly-cased header is seen. `authorization`, `cookie`, `proxy-authorization`, any client `x-api-key`
 * and everything else is dropped, whichever mode: the client's own credential (a placeholder, or one it stole) never
 * goes on. API mode sends `x-api-key: <key>`. Subscription mode sends `authorization: Bearer <token>` and adds the
 * `oauth-2025-04-20` beta to the client's, once (D19).
 */
export function forwardHeaders(raw: readonly string[], key: string, auth: 'subscription' | 'api' = 'api'): Record<string, string> {
  const out: Record<string, string> = {}
  const beta: string[] = []
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const name = raw[i].toLowerCase()
    const value = raw[i + 1]
    if (name === 'anthropic-beta') beta.push(value)
    else if ((name === 'content-type' || name === 'accept' || name === 'anthropic-version') && !(name in out)) out[name] = value
  }
  out['content-type'] ??= 'application/json'
  out['anthropic-version'] ??= '2023-06-01'
  if (auth === 'subscription') {
    // The client's own copies (any case, repeated) are dropped, so the oauth beta goes exactly once.
    const parts = beta.flatMap((b) => b.split(',')).map((b) => b.trim()).filter((b) => b && b.toLowerCase() !== OAUTH_BETA)
    parts.push(OAUTH_BETA)
    out['anthropic-beta'] = parts.join(',')
    out.authorization = `Bearer ${key}`
    return out
  }
  if (beta.length) out['anthropic-beta'] = beta.join(',')
  out['x-api-key'] = key
  return out
}

/** Epoch seconds (or milliseconds) from a rate-limit header, as an ISO time; undefined when it isn't a usable number. */
function isoOfEpoch(v: string | string[] | undefined): string | undefined {
  const n = Number(Array.isArray(v) ? v[0] : v)
  if (!Number.isFinite(n) || n <= 0) return undefined
  const ms = n < 1e12 ? n * 1000 : n
  return Number.isFinite(new Date(ms).getTime()) ? new Date(ms).toISOString() : undefined
}

/**
 * Whether an upstream reply is the plan's usage limit (D21): a 429 carrying the `anthropic-ratelimit-unified-*` headers.
 * `resetsAt` is the representative reset (`-reset`, epoch seconds), else `retry-after` from `now`; absent when neither is usable.
 */
export function usageLimitOf(status: number, headers: Record<string, string | string[] | undefined>, now: number): { resetsAt?: string } | null {
  if (status !== 429 || !Object.keys(headers).some((h) => h.toLowerCase().startsWith('anthropic-ratelimit-unified-'))) return null
  const at = isoOfEpoch(headers['anthropic-ratelimit-unified-reset'])
  if (at) return { resetsAt: at }
  const after = Number(Array.isArray(headers['retry-after']) ? headers['retry-after'][0] : headers['retry-after'])
  return Number.isFinite(after) && after > 0 ? { resetsAt: new Date(now + after * 1000).toISOString() } : {}
}

/** Method and address: what can be judged before the body is read. */
export function routeProblems(method: string, url: string): string[] {
  const q = url.indexOf('?')
  const path = q < 0 ? url : url.slice(0, q)
  const query = q < 0 ? '' : url.slice(q)
  if (path !== MESSAGES && path !== COUNT_TOKENS) return [`${method} ${path.slice(0, 80)} isn’t a route the factory allows: only POST /v1/messages and POST /v1/messages/count_tokens are`]
  if (method !== 'POST') return [`${method} ${path} isn’t allowed: only POST is`]
  if (query !== '' && query !== '?beta=true') return ['the query string isn’t allowed (only ?beta=true is)']
  return []
}

/** Why this body has a content source that isn't in it, or null. Walks everything, since a tool_result nests blocks. */
function sourceProblem(body: unknown): string | null {
  const stack: { node: unknown; depth: number }[] = [{ node: body, depth: 0 }]
  let seen = 0
  while (stack.length) {
    const { node, depth } = stack.pop() as { node: unknown; depth: number }
    if (!node || typeof node !== 'object') continue
    if (depth > MAX_WALK_DEPTH || ++seen > 5_000_000) return 'the body is nested too deeply to check'
    if (Array.isArray(node)) {
      for (const child of node) stack.push({ node: child, depth: depth + 1 })
      continue
    }
    const record = node as Record<string, unknown>
    const source = record.source
    // A string source (a search result's own address) is only text; an object says how the API would get the content.
    if (source && typeof source === 'object' && !Array.isArray(source)) {
      const type = (source as { type?: unknown }).type
      if (typeof type !== 'string' || !SOURCE_TYPES.includes(type)) return `a content source of type ${typeof type === 'string' ? type.slice(0, 40) : '(none)'} would be fetched by the API from outside, and isn’t allowed (only base64, text and content are)`
    }
    for (const child of Object.values(record)) if (child && typeof child === 'object') stack.push({ node: child, depth: depth + 1 })
  }
  return null
}

const startsWithAny = (value: string, prefixes: readonly string[]): boolean => prefixes.some((p) => value.toLowerCase().startsWith(p))

/**
 * Everything a model request must satisfy, as one list (empty means allowed). `body` is the parsed JSON.
 * Anything not named here is refused: the factory needs two routes and no server-side tools. API mode allows only a priced
 * model; subscription mode has no dollars to price, so any `claude-*` model id is allowed (D20), Haiku included.
 */
export function modelRequestProblems(method: string, url: string, headers: Record<string, string>, body: unknown, auth: 'subscription' | 'api' = 'api'): string[] {
  const route = routeProblems(method, url)
  if (route.length) return route
  const out: string[] = []
  const path = url.split('?')[0]
  if (!body || typeof body !== 'object' || Array.isArray(body)) return ['the body must be a JSON object']
  const b = body as Record<string, unknown>
  const modelOk = typeof b.model === 'string' && (auth === 'subscription' ? SUBSCRIPTION_MODEL.test(b.model) : !!priced(b.model))
  if (!modelOk) out.push(`the model ${typeof b.model === 'string' ? b.model.slice(0, 60) : '(none)'} ${auth === 'subscription' ? 'isn’t a Claude model id (claude-…)' : 'has no verified price, so it isn’t allowed'}`)
  if (path === MESSAGES && !(Number.isInteger(b.max_tokens) && (b.max_tokens as number) >= 1 && (b.max_tokens as number) <= MAX_TOKENS_LIMIT)) {
    out.push(`max_tokens must be a whole number from 1 to ${MAX_TOKENS_LIMIT}`)
  }
  if (b.speed !== undefined && b.speed !== 'standard') out.push('speed must be standard')
  for (const f of REFUSED_FIELDS) if (b[f] !== undefined) out.push(`${f} isn’t allowed`)
  if (b.tools !== undefined) {
    if (!Array.isArray(b.tools)) out.push('tools must be a list')
    else {
      for (const t of b.tools) {
        const type = t && typeof t === 'object' ? (t as { type?: unknown }).type : undefined
        if (typeof type === 'string' && startsWithAny(type, REFUSED_TOOL)) out.push(`the tool type ${type.slice(0, 60)} runs on the server and isn’t allowed`)
      }
    }
  }
  // Clearing edits only shorten the prompt; a compaction edit makes a billed call of its own.
  const edits = b.context_management && typeof b.context_management === 'object' ? (b.context_management as { edits?: unknown }).edits : undefined
  if (b.context_management !== undefined && (typeof b.context_management !== 'object' || b.context_management === null || (edits !== undefined && !Array.isArray(edits)))) out.push('context_management must be an object with a list of edits')
  else if (Array.isArray(edits)) {
    for (const e of edits) {
      const type = e && typeof e === 'object' ? (e as { type?: unknown }).type : undefined
      if (typeof type !== 'string' || type.toLowerCase().startsWith('compact')) out.push(`the context edit ${typeof type === 'string' ? type.slice(0, 60) : '(none)'} isn’t allowed: compaction is billed outside what the meter can bound`)
    }
  }
  const fetched = sourceProblem(body)
  if (fetched) out.push(fetched)
  for (const part of (headers['anthropic-beta'] ?? '').split(',')) {
    const v = part.trim()
    if (v && startsWithAny(v, REFUSED_BETA)) out.push(`the beta ${v.slice(0, 60)} isn’t allowed`)
  }
  return out
}

const HOST_ENTRY = /^(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/

/** Why this configuration can't run, as plain lines; empty when it can. */
export function configProblems(c: ProxyConfig): string[] {
  const out: string[] = []
  if (!c || c.v !== 1) return ['the configuration is not version 1']
  if (typeof c.runId !== 'string' || !/^r-[0-9a-f]{12}$/.test(c.runId)) out.push('runId must look like r- and twelve hex digits')
  if (!Number.isInteger(c.budgetMicros) || c.budgetMicros < 0) out.push('budgetMicros must be a whole number of 0 or more')
  if (!Array.isArray(c.connectAllow) || !c.connectAllow.every((h) => typeof h === 'string' && HOST_ENTRY.test(h))) out.push('connectAllow must be host names, optionally *.suffix')
  if (!Array.isArray(c.modelHosts) || !c.modelHosts.every((h) => typeof h === 'string' && HOST_ENTRY.test(h) && !h.startsWith('*'))) out.push('modelHosts must be host names')
  if (c.auth !== undefined && c.auth !== 'subscription' && c.auth !== 'api') out.push('auth must be subscription or api')
  if (c.auth === 'subscription' && !(Number.isInteger(c.budgetTurns) && (c.budgetTurns as number) >= 0)) out.push('budgetTurns must be a whole number of 0 or more in subscription mode')
  if (Array.isArray(c.connectAllow) && Array.isArray(c.modelHosts)) {
    for (const m of c.modelHosts) {
      if (c.connectAllow.some((e) => e.toLowerCase() === m.toLowerCase() || (e.startsWith('*.') && m.toLowerCase().endsWith(e.slice(1).toLowerCase())))) out.push(`${m} is a model host and must not be reachable by CONNECT`)
    }
  }
  const model = c.model
  if (!model || typeof model !== 'object') out.push('model is missing')
  else {
    if (model.key !== null && (typeof model.key !== 'string' || !model.key)) out.push('model.key must be null or a non-empty text')
    // It goes into an HTTP header: a character a header can't carry would fail after the reservation was made.
    else if (typeof model.key === 'string' && !/^[\x21-\x7e]+$/.test(model.key)) out.push('model.key must be printable characters without spaces')
    if (typeof model.allowPrivateUpstream !== 'boolean') out.push('model.allowPrivateUpstream must be true or false')
    else if (model.upstream !== 'https://api.anthropic.com' && model.upstream !== 'echo') {
      if (!model.allowPrivateUpstream) out.push('model.upstream must be https://api.anthropic.com (or echo)')
      else if (typeof model.upstream !== 'string' || !/^https?:\/\/[^/\s]+$/.test(model.upstream)) out.push('model.upstream must be an http(s) origin')
    }
  }
  return out
}

// ---- the server ----

const MAX_TUNNELS = 64
const MAX_MODEL_INFLIGHT = 16
const IDLE_MS = 5 * 60_000
const CONNECT_MS = 10_000
const FIRST_RECORD_MS = 10_000
const MAX_FIRST_RECORD = 16_384 + 5
const MAX_REFUSED_TARGETS = 200
const MAX_JSON_REPLY = 64 * 1024 * 1024

const json = (v: unknown): string => JSON.stringify(v)
const clip = (s: string, n = 200): string => (s.length > n ? `${s.slice(0, n)}…` : s).replace(/[\r\n\0]/g, ' ')
const usdOf = (micros: number): string => `$${(micros / 1e6).toFixed(2)}`
const errorBody = (message: string, type = 'permission_error'): string => json({ type: 'error', error: { type, message: `Foreman: ${message}` } })

export async function startProxy(c: ProxyConfig, io: ProxyIo): Promise<{ close(): Promise<void>; ports: { connect: number; model: number } }> {
  const problems = configProblems(c)
  if (problems.length) throw new Error(`The proxy configuration is not usable: ${problems.join('; ')}`)
  const run = c.runId
  const write = (line: LedgerLine): void => io.ledger(json(line))

  // refusals: logged at 1, 2, 4, 8 … per target, and at most MAX_REFUSED_TARGETS targets
  const refusedSeen = new Map<string, number>()
  const refuse = (kind: 'connect' | 'model', what: string, why: string): void => {
    let w = clip(what)
    let key = `${kind} ${w}`
    if (!refusedSeen.has(key) && refusedSeen.size >= MAX_REFUSED_TARGETS) {
      w = '(other)'
      key = `${kind} ${w}`
    }
    const n = (refusedSeen.get(key) ?? 0) + 1
    refusedSeen.set(key, n)
    if ((n & (n - 1)) === 0) write({ t: 'refused', run, kind, what: w, why: clip(why, 300), n })
  }

  // ---- CONNECT ----
  const sockets = new Set<Socket>()
  let tunnels = 0
  const refuseConnect = (socket: Socket, status: 403 | 502 | 503, what: string, why: string, log = true): void => {
    if (log) refuse('connect', what, why)
    const body = `Foreman: ${why}\n`
    socket.end(`HTTP/1.1 ${status} ${status === 403 ? 'Forbidden' : status === 502 ? 'Bad Gateway' : 'Service Unavailable'}\r\nConnection: close\r\nContent-Type: text/plain\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`)
  }

  const handleConnect = async (authority: string, client: Socket, head: Buffer): Promise<void> => {
    client.on('error', () => client.destroy())
    sockets.add(client)
    client.once('close', () => sockets.delete(client))
    if (tunnels >= MAX_TUNNELS) return refuseConnect(client, 503, authority, 'too many tunnels are open', false)
    const target = connectTarget(authority, c)
    if ('refused' in target) return refuseConnect(client, 403, `CONNECT ${authority}`, target.refused)
    const host = target.host
    let addresses: string[]
    try {
      addresses = await io.lookup(host)
    } catch {
      return refuseConnect(client, 502, `CONNECT ${authority}`, `${host} can’t be resolved`, false)
    }
    if (!addresses.length) return refuseConnect(client, 502, `CONNECT ${authority}`, `${host} has no address`, false)
    // Every address must be public: one that isn't makes the name a way to this computer or its network.
    for (const a of addresses) {
      const why = blockedAddress(a)
      if (why) return refuseConnect(client, 403, `CONNECT ${authority}`, `${host} resolves to ${a}, ${why}`)
    }
    if (client.destroyed) return
    tunnels++
    let counted = true
    const done = (): void => {
      if (counted) tunnels--
      counted = false
    }
    client.once('close', done)
    // IPv4 first: the egress network usually has no IPv6 route.
    const ordered = [...addresses.filter((a) => isIP(a) === 4), ...addresses.filter((a) => isIP(a) === 6)]
    client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
    // The first client record (the TLS ClientHello) must name the host that was asked for.
    let buffered: Buffer = head
    const first = await new Promise<Buffer | null>((resolve) => {
      let finished = false
      const finish = (v: Buffer | null): void => {
        if (finished) return
        finished = true
        clearTimeout(timer)
        client.off('data', onData)
        client.off('close', onClose)
        resolve(v)
      }
      // Not a TLS record at all (its first byte isn't a handshake): no need to wait for more of it.
      const complete = (): boolean => (buffered.length > 0 && buffered[0] !== 0x16) || (buffered.length >= 5 && buffered.length >= 5 + buffered.readUInt16BE(3))
      const onData = (d: Buffer): void => {
        buffered = Buffer.concat([buffered, d])
        if (complete() || buffered.length > MAX_FIRST_RECORD) finish(buffered)
      }
      const onClose = (): void => finish(null)
      const timer = setTimeout(() => finish(null), FIRST_RECORD_MS)
      client.on('data', onData)
      client.once('close', onClose)
      if (complete()) finish(buffered)
    })
    if (!first) {
      if (!client.destroyed) refuse('connect', `CONNECT ${authority}`, 'no TLS hello arrived')
      client.destroy()
      return
    }
    const sni = sniOf(first)
    if (sni !== host) {
      refuse('connect', `CONNECT ${authority}`, sni === null ? 'the first bytes weren’t a TLS hello naming a host' : `the TLS hello names ${sni}, not ${host}`)
      client.destroy()
      return
    }
    const upstream = await new Promise<Socket | null>((resolve) => {
      let i = 0
      const next = (): void => {
        if (i >= ordered.length || client.destroyed) return resolve(null)
        const s = netConnect({ host: ordered[i++], port: 443 })
        s.setTimeout(CONNECT_MS, () => s.destroy())
        s.once('connect', () => {
          s.setTimeout(0)
          resolve(s)
        })
        s.once('error', () => {
          s.destroy()
          next()
        })
      }
      next()
    })
    if (!upstream) {
      client.destroy()
      return
    }
    sockets.add(upstream)
    upstream.once('close', () => sockets.delete(upstream))
    upstream.on('error', () => client.destroy())
    client.on('error', () => upstream.destroy())
    client.once('close', () => upstream.destroy())
    upstream.once('close', () => client.destroy())
    client.setTimeout(IDLE_MS, () => client.destroy())
    upstream.setTimeout(IDLE_MS, () => upstream.destroy())
    upstream.write(first)
    client.pipe(upstream)
    upstream.pipe(client)
  }

  const connectServer: Server = createServer((req, res) => {
    // Absolute-form `GET http://…` and every other method: this port only tunnels.
    refuse('connect', `${req.method ?? ''} ${req.url ?? ''}`, 'only CONNECT host:443 is allowed')
    const body = 'Foreman: only CONNECT host:443 is allowed on this port\n'
    res.writeHead(403, { 'content-type': 'text/plain', 'content-length': Buffer.byteLength(body), connection: 'close' })
    res.end(body)
  })
  connectServer.on('connect', (req, socket, head) => void handleConnect(req.url ?? '', socket as Socket, head))
  connectServer.on('clientError', (_err, socket) => socket.destroy())

  // ---- the model route ----
  const subscription = c.auth === 'subscription'
  const budgetTurns = c.budgetTurns ?? 0
  let spent = 0
  // subscription mode: model calls committed so far
  let turns = 0
  let counter = 0
  let limited = false
  // The upstream said the plan's usage limit is reached (D21): every later model request in this run is refused.
  let planLimited = false
  let inflight = 0
  const open = new Map<number, number>()
  const cuts = new Set<() => void>()
  const openTotal = (): number => [...open.values()].reduce((a, b) => a + b, 0)

  const deny = (res: ServerResponse, why: string, what: string, status = 403, log = true): void => {
    if (log) refuse('model', what, why)
    if (res.headersSent) return void res.destroy()
    const body = errorBody(why, status === 429 ? 'rate_limit_error' : 'permission_error')
    res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), connection: 'close' })
    res.end(body, () => res.req.socket.destroy())
  }

  const readBody = (req: IncomingMessage): Promise<Buffer | null> =>
    new Promise((resolve) => {
      const parts: Buffer[] = []
      let size = 0
      req.on('data', (d: Buffer) => {
        size += d.length
        if (size > MAX_BODY_BYTES) {
          parts.length = 0
          req.removeAllListeners('data')
          resolve(null)
          return
        }
        parts.push(d)
      })
      req.once('end', () => resolve(Buffer.concat(parts)))
      req.once('error', () => resolve(null))
      req.once('close', () => resolve(size > MAX_BODY_BYTES || !req.complete ? null : Buffer.concat(parts)))
    })

  const checkedLookup: LookupFunction = (hostname, options, cb) => {
    io.lookup(hostname).then(
      (addresses) => {
        const bad = c.model.allowPrivateUpstream ? undefined : addresses.map((a) => blockedAddress(a)).find((w) => w !== null)
        if (bad || !addresses.length) return cb(new Error(bad ? `Foreman: the model host resolves to ${bad}` : 'Foreman: the model host has no address') as NodeJS.ErrnoException, '', 4)
        if (options.all) cb(null, addresses.map((address) => ({ address, family: isIP(address) })) as never, 4)
        else cb(null, addresses[0], isIP(addresses[0]))
      },
      (err: Error) => cb(err as NodeJS.ErrnoException, '', 4)
    )
  }

  const handleModel = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const method = req.method ?? ''
    const url = req.url ?? ''
    const what = `${method} ${url}`
    const route = routeProblems(method, url)
    if (route.length) return deny(res, route[0], what)
    const path = url.split('?')[0]
    const metered = path === MESSAGES
    if (c.model.key === null) return deny(res, 'No model key is saved: `foreman factory key set`', what)
    if (inflight >= MAX_MODEL_INFLIGHT) return deny(res, 'too many requests are in flight at once; try again', what, 429, false)
    inflight++
    let released = false
    const release = (): void => {
      if (!released) inflight--
      released = true
    }
    res.once('close', release)
    const raw = await readBody(req)
    if (raw === null) return deny(res, `the request body is missing or over ${MAX_BODY_BYTES / 1024 / 1024} MiB`, what)
    let parsed: unknown
    try {
      parsed = JSON.parse(raw.toString('utf8'))
    } catch {
      return deny(res, 'the body isn’t JSON', what)
    }
    const headers = headerMap(req.rawHeaders)
    const problems = modelRequestProblems(method, url, headers, parsed, subscription ? 'subscription' : 'api')
    if (problems.length) return deny(res, problems[0], what)
    const b = parsed as { model: string; max_tokens?: number }
    let n = 0
    let reserve = 0
    if (planLimited) return deny(res, 'the plan’s usage limit was reached; no more model requests are allowed in this run', what, 429)
    if (metered) {
      // Subscription mode counts calls: a call is admitted only while what is used and what is open still leave room (D20).
      reserve = subscription ? 0 : reserveMicros(b.model, raw.length, b.max_tokens as number)
      const over = subscription ? turns + open.size + 1 > budgetTurns : spent + openTotal() + reserve > c.budgetMicros
      if (limited || over) {
        // From here on every request is refused, however small: the run has reached what it may spend.
        if (!limited) write({ t: 'limit', run, spentMicros: subscription ? 0 : spent, budgetMicros: subscription ? 0 : c.budgetMicros })
        limited = true
        return deny(
          res,
          subscription
            ? `the model-call limit for this run was reached (${turns} of ${budgetTurns} calls used); no more model requests are allowed`
            : `the spending limit for this run was reached (${usdOf(spent)} spent of ${usdOf(c.budgetMicros)}); no more model requests are allowed`,
          what
        )
      }
      n = ++counter
      // Before the upstream is opened: a request that is cut off, or a proxy that is killed, still leaves this line. If it
      // can't be written the request fails here (500) with nothing reserved.
      write({ t: 'reserve', run, n, model: b.model, micros: reserve })
      open.set(n, reserve)
    }

    // ---- settle: exactly once, whatever way the request ends ----
    let up: ReturnType<typeof httpRequest> | undefined
    let status = 0
    let usage = zeroUsage()
    let replyModel = ''
    let sawUsage = false
    let sawStop = false
    let settled = false
    const settle = (complete: boolean, free = false): void => {
      if (settled) return
      settled = true
      cuts.delete(cut)
      release()
      if (!metered) return
      let micros = reserve
      let whole = !complete || !sawUsage
      if (subscription) {
        // No dollars: the call is one turn, and what it used is kept for the records.
        micros = 0
        whole = !complete && !free
      } else if (free || status >= 400) {
        // An error status, or a request that never reached the upstream, is not billed.
        micros = 0
        whole = !complete && !free
      } else if (!whole) {
        try {
          const own = costMicros(b.model, usage)
          // A reply that names another model is charged at the dearer of the two; one that isn't priced, whole.
          const other = replyModel && replyModel !== b.model ? (priced(replyModel) ? costMicros(replyModel, usage) : Infinity) : 0
          micros = Math.min(reserve, Math.max(own, other))
        } catch {
          micros = reserve
          whole = true
        }
      }
      // The books first, so a line that can't be written never leaves a request unaccounted for.
      spent += micros
      turns++
      open.delete(n)
      write({ t: 'commit', run, n, model: b.model, micros, usage, status, complete: !whole, tokens: { ...usage } })
    }
    const cut = (): void => {
      if (settled) return
      up?.destroy()
      res.destroy()
      settle(false)
    }
    cuts.add(cut)
    res.once('close', () => {
      if (!res.writableFinished) cut()
    })

    const forward = forwardHeaders(req.rawHeaders, c.model.key, subscription ? 'subscription' : 'api')
    if (c.model.upstream === 'echo') {
      const echo: EchoReply = {
        type: 'foreman-echo',
        forwarded: Object.keys(forward),
        apiKey: forward['x-api-key'] === c.model.key ? 'replaced' : 'missing',
        ...(subscription ? { bearer: forward.authorization === `Bearer ${c.model.key}` ? ('replaced' as const) : ('missing' as const) } : {})
      }
      const reply = json(echo)
      status = 200
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(reply) })
      res.end(reply, () => settle(true, true))
      return
    }

    const target = new URL(c.model.upstream)
    const send = target.protocol === 'https:' ? httpsRequest : httpRequest
    up = (send as typeof httpRequest)(
      {
        hostname: target.hostname,
        port: target.port || (target.protocol === 'https:' ? 443 : 80),
        method: 'POST',
        path: url,
        headers: { ...forward, 'content-length': String(raw.length) },
        lookup: checkedLookup,
        timeout: IDLE_MS
      },
      (ur) => {
        status = ur.statusCode ?? 502
        const limit = usageLimitOf(status, ur.headers, io.now())
        if (limit && !planLimited) {
          planLimited = true
          try {
            write({ t: 'usage-limit', run, ...limit })
          } catch {
            // the run is refused from here on either way; the settle below writes its own lines
          }
        }
        const encoded = ur.headers['content-encoding'] && ur.headers['content-encoding'] !== 'identity'
        const type = String(ur.headers['content-type'] ?? '')
        const sse = /text\/event-stream/i.test(type)
        const out: Record<string, string | string[]> = {}
        for (const [k, v] of Object.entries(ur.headers)) {
          if (v === undefined || ['connection', 'keep-alive', 'transfer-encoding', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'upgrade', 'set-cookie'].includes(k)) continue
          out[k] = v
        }
        res.writeHead(status, out)
        const decoder = new StringDecoder('utf8')
        let pending = ''
        const parts: Buffer[] = []
        let size = 0
        const feedLine = (line: string): void => {
          if (!line.startsWith('data:')) return
          try {
            const event = JSON.parse(line.slice(5).trim()) as { type?: string; message?: { model?: string } }
            if (event.type === 'message_stop') sawStop = true
            if (event.type === 'message_start' && typeof event.message?.model === 'string') replyModel = event.message.model
            const before = usage
            usage = foldUsage(usage, event)
            if (usage !== before) sawUsage = true
          } catch {
            // not JSON: nothing to count
          }
        }
        ur.on('data', (chunk: Buffer) => {
          if (!res.write(chunk)) {
            ur.pause()
            res.once('drain', () => ur.resume())
          }
          if (sse) {
            pending += decoder.write(chunk)
            const lines = pending.split('\n')
            pending = lines.pop() ?? ''
            for (const l of lines) feedLine(l.replace(/\r$/, ''))
          } else if (size <= MAX_JSON_REPLY) {
            size += chunk.length
            parts.push(chunk)
          }
        })
        ur.once('end', () => {
          if (sse) {
            pending += decoder.end()
            if (pending) feedLine(pending.replace(/\r$/, ''))
          } else if (size <= MAX_JSON_REPLY && status < 400) {
            try {
              const whole = JSON.parse(Buffer.concat(parts).toString('utf8')) as { model?: string }
              if (typeof whole.model === 'string') replyModel = whole.model
              const before = usage
              usage = foldUsage(usage, whole)
              if (usage !== before) sawUsage = true
            } catch {
              // an unreadable reply is charged whole below
            }
          }
          res.end(() => settle(!encoded && (!sse || status >= 400 || sawStop)))
        })
        ur.once('error', cut)
        ur.once('aborted', cut)
        ur.once('close', () => {
          if (!ur.complete) cut()
        })
      }
    )
    up.once('timeout', () => up?.destroy(new Error('timeout')))
    up.once('error', (err: NodeJS.ErrnoException) => {
      if (settled) return
      // Nothing reached the upstream when the connection or the address check failed: that costs nothing.
      const unsent = res.headersSent ? false : ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN'].includes(err.code ?? '') || /^Foreman:/.test(err.message)
      if (unsent) status = 502
      const body = errorBody('the model API couldn’t be reached', 'api_error')
      if (!res.headersSent) {
        res.writeHead(502, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), connection: 'close' })
        res.end(body)
      } else res.destroy()
      settle(false, unsent)
    })
    up.end(raw)
  }

  const modelServer: Server = createServer((req, res) => {
    handleModel(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500).end()
      else res.destroy()
    })
  })
  modelServer.on('clientError', (_err, socket) => socket.destroy())

  const listen = io.listen ?? { host: '127.0.0.1', connect: 0, model: 0 }
  const bind = (server: Server, port: number): Promise<number> =>
    new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, listen.host, () => resolve((server.address() as AddressInfo).port))
    })
  const ports = { connect: await bind(connectServer, listen.connect), model: await bind(modelServer, listen.model) }
  write({ t: 'ready', run, ports })

  return {
    ports,
    async close() {
      // Open requests are charged whole, and written, before anything goes down.
      for (const cut of [...cuts]) cut()
      for (const s of sockets) s.destroy()
      connectServer.closeAllConnections()
      modelServer.closeAllConnections()
      await Promise.all([new Promise<void>((r) => connectServer.close(() => r())), new Promise<void>((r) => modelServer.close(() => r()))])
    }
  }
}

/** The real input and output of the proxy container: the system resolver, and a ledger on stdout that is written before it returns. */
export function realIo(): ProxyIo {
  return {
    async lookup(host) {
      return (await dnsLookup(host, { all: true })).map((a) => a.address)
    },
    ledger(line) {
      const buf = Buffer.from(`LEDGER ${line}\n`)
      let off = 0
      // fd 1 may be a pipe that is full for a moment. A line that can't be written is an error, never a silent loss: the
      // request it belongs to is refused (a reservation) or the proxy stops (a commit), and what is open is charged whole.
      for (let tries = 0; off < buf.length; ) {
        try {
          off += writeSync(1, buf, off)
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== 'EAGAIN' || ++tries > 10_000) throw err
        }
      }
    },
    now: () => Date.now(),
    listen: { host: '0.0.0.0', connect: 3128, model: 8080 }
  }
}
