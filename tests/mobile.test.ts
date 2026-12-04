import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { request as httpRequest } from 'node:http'
import path from 'node:path'
import vm from 'node:vm'
import webpush from 'web-push'
import { WebSocket } from 'ws'
import { ApiDispatcher } from '../src/main/api/dispatch'
import { MobileService } from '../src/main/mobile'
import { API_PROTOCOL } from '../src/shared/api'
import type { Api, AppSnapshot, ApprovalRequest, MainEvent, Repo, Session, Workspace } from '../src/shared/types'
import type { MobileDevice } from '../src/shared/mobile'
import type { Store } from '../src/main/store'
import type { SecretStore } from '../src/main/secrets'

const services: MobileService[] = []
const sockets: WebSocket[] = []
const cleanupDirs: string[] = []
afterEach(async () => {
  for (const ws of sockets.splice(0)) ws.terminate()
  await Promise.all(services.splice(0).map((s) => s.close()))
  for (const dir of cleanupDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
    rmSync(path.join(path.dirname(dir), 'secret.txt'), { force: true })
  }
})

/** What the service needs besides its store, secrets and snapshot: the core's methods behind a dispatcher, and the socket's. */
function serving(api: Partial<Api>) {
  const listeners = new Set<(event: MainEvent) => void>()
  return {
    dispatcher: new ApiDispatcher({ api: api as Record<string, (...args: unknown[]) => unknown>, signals: {} }),
    onEvent: (listener: (event: MainEvent) => void) => {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    version: '1.2.3', platform: 'test', name: () => 'Desk',
    emit: (event: MainEvent) => { for (const l of listeners) l(event) }
  }
}

type Frame = Record<string, unknown> & { t: string }

/** Opens /api/ws with these headers: the HTTP status it was refused with, or the open socket and its frames. */
function upgrade(url: string, headers: Record<string, string>): Promise<{ status: number } | { ws: WebSocket; next: () => Promise<Frame>; closed: Promise<number> }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers })
    sockets.push(ws)
    const frames: Frame[] = []
    const waiters: ((frame: Frame) => void)[] = []
    ws.on('message', (data) => {
      const frame = JSON.parse(String(data)) as Frame
      const waiter = waiters.shift()
      if (waiter) waiter(frame)
      else frames.push(frame)
    })
    const closed = new Promise<number>((done) => ws.on('close', (code) => done(code)))
    ws.on('error', () => undefined)
    ws.once('unexpected-response', (req, res) => {
      resolve({ status: res.statusCode ?? 0 })
      req.destroy()
    })
    ws.once('open', () => resolve({ ws, closed, next: () => new Promise<Frame>((done) => { const f = frames.shift(); if (f) done(f); else waiters.push(done) }) }))
    ws.once('error', reject)
  })
}
const hello = { t: 'hello', protocol: API_PROTOCOL, version: '1.2.3', client: { kind: 'phone', name: 'iPhone' } }

describe('paired mobile access', () => {
  it('requires desktop approval, an authenticated cookie, and the expected origin for mutations', async () => {
    const credentials = new Map<string, string>()
    const state = { settings: { mobileEnabled: false, mobileUrl: '' }, mobileDevices: [] as MobileDevice[] }
    const store = { state, save: vi.fn() } as unknown as Store
    const secrets = {
      appSecret: (key: string) => credentials.get(key),
      setAppSecret: (key: string, value: string | null) => value === null ? credentials.delete(key) : credentials.set(key, value)
    } as unknown as SecretStore
    const approvals: ApprovalRequest[] = [{ id: 'approval-1', sessionId: 'chat-1', kind: 'tool', toolName: 'Edit', input: { path: 'src/app.ts' } }]
    const respondApproval = vi.fn(async () => { approvals.splice(0) })
    const sendMessage = vi.fn(async () => 'queued' as const)
    const cancel = vi.fn(async () => undefined)
    const runChecks = vi.fn(async () => ({ started: true }))
    // G2: Home → Recent's history, for the phone.
    const attentionHistory = vi.fn(async () => ({
      events: [
        { id: 'e2', kind: 'ci-failed', workspaceId: 'ws-1', topic: 'ci', key: 'k', firstAt: '2026-10-22T10:00:00Z', at: '2026-10-22T10:05:00Z', count: 2, pr: 9, gitlab: true },
        { id: 'e1', kind: 'turn-ended', workspaceId: 'removed', topic: 't', key: 'k', firstAt: '2026-10-22T09:00:00Z', at: '2026-10-22T09:00:00Z', count: 1 }
      ],
      seenAt: '2026-10-22T10:00:00Z'
    }))
    const api = { respondApproval, sendMessage, cancel, runChecks, attentionHistory } as unknown as Api
    const needed = [{ name: 'test', command: 'npm test', source: 'local' as const }]
    const snapshot = { repos: [], workspaces: [], sessions: [], settings: { ...state.settings, promptTemplates: [] } } as unknown as AppSnapshot
    const service = new MobileService({
      store, secrets, ...serving(api), snapshot: () => snapshot, approvals: () => approvals,
      consentNeeded: () => needed,
      appPath: process.cwd(), onChanged: vi.fn(), onEnabledChange: vi.fn()
    }, 0)
    services.push(service)
    const origin = 'https://foreman.example.ts.net'
    const info = await service.configure(true, origin)
    const base = `http://127.0.0.1:${info.port}`
    expect(info.port).toBeGreaterThan(0)
    expect((await fetch(base + '/api/state')).status).toBe(401)
    // The page may open its socket: same origin, named as wss: too for WebKit that doesn't read 'self' as covering it.
    const page = await fetch(base + '/')
    expect(page.headers.get('content-security-policy')).toContain("connect-src 'self' wss://foreman.example.ts.net;")
    expect((await fetch(base + '/live.js')).headers.get('content-type')).toBe('text/javascript; charset=utf-8')

    const pairing = await service.startPairing()
    // The secret is in the fragment, which a browser never sends, so no request line, proxy or log ever holds it.
    expect(new URL(pairing.pairing!.url).search).toBe('')
    const token = new URL(pairing.pairing!.url).hash.slice('#pair='.length)
    expect(token.length).toBeGreaterThan(20)
    const start = await fetch(base + '/api/pair/start', {
      method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, name: 'Test phone' })
    })
    const request = await start.json() as { id: string; code: string }
    expect(start.status).toBe(200)
    expect(service.info().pending?.code).toBe(request.code)
    expect((await fetch(base + '/api/pair/start', {
      method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, name: 'Another phone' })
    })).status).toBe(410)
    expect((await fetch(base + '/api/pair/status?id=' + request.id)).headers.get('set-cookie')).toBeNull()

    service.approve(request.id, true)
    const status = await fetch(base + '/api/pair/status?id=' + request.id)
    const cookie = status.headers.get('set-cookie')!
    expect(cookie).toContain('HttpOnly; Secure; SameSite=Strict')
    const auth = cookie.split(';')[0]
    const stateResponse = await fetch(base + '/api/state', { headers: { Cookie: auth } })
    expect(stateResponse.status).toBe(200)
    expect(await stateResponse.json()).not.toHaveProperty('settings')
    const sent = await fetch(base + '/api/chat/chat-1/send', {
      method: 'POST', headers: { Cookie: auth, Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Please continue' })
    })
    expect(sent.status).toBe(200)
    expect(sendMessage).toHaveBeenCalledWith('chat-1', 'Please continue', { mode: 'queue' })
    const stopped = await fetch(base + '/api/chat/chat-1/stop', {
      method: 'POST', headers: { Cookie: auth, Origin: origin }
    })
    expect(stopped.status).toBe(200)
    expect(cancel).toHaveBeenCalledWith('chat-1')
    const checkRequest = (expected: unknown) => fetch(base + '/api/workspace/ws-1/checks', {
      method: 'POST', headers: { Cookie: auth, Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ approve: true, expected })
    })
    expect((await checkRequest([{ ...needed[0], command: 'changed' }])).status).toBe(409)
    expect(runChecks).not.toHaveBeenCalled()
    expect((await checkRequest(needed)).status).toBe(200)
    expect(runChecks).toHaveBeenCalledWith('ws-1', true)
    expect((await fetch(base + '/api/approval/approval-1', {
      method: 'POST', headers: { Cookie: auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'tool', allow: true })
    })).status).toBe(403)
    const answer = () => fetch(base + '/api/approval/approval-1', {
      method: 'POST', headers: { Cookie: auth, Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'tool', allow: true })
    })
    expect((await answer()).status).toBe(200)
    // G2: answered on the phone, which Home → Recent records.
    expect(respondApproval).toHaveBeenCalledWith('approval-1', { kind: 'tool', allow: true, message: undefined }, 'phone')
    expect((await answer()).status).toBe(409)
    // A flow's pick: one of the results it offered, else none (the run stops).
    const pickAnswer = async (chosen: unknown) => {
      approvals.push({ id: 'pick-1', sessionId: 'chat-1', kind: 'pick', flowRunId: 'run', flowName: 'Siblings', step: 'choose', ask: 'Which?', choices: [{ step: 'try-a', workspaceId: 'w1', summary: '' }, { step: 'try-b', workspaceId: 'w2', summary: '' }] })
      return fetch(base + '/api/approval/pick-1', { method: 'POST', headers: { Cookie: auth, Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'pick', chosen }) })
    }
    expect((await pickAnswer('try-b')).status).toBe(200)
    expect(respondApproval).toHaveBeenLastCalledWith('pick-1', { kind: 'pick', chosen: 'try-b' }, 'phone')
    expect((await pickAnswer('try-z')).status).toBe(200)
    expect(respondApproval).toHaveBeenLastCalledWith('pick-1', { kind: 'pick', chosen: null }, 'phone')
    const old = new Date(Date.now() - 20 * 60_000).toISOString()
    snapshot.repos.push({ id: 'repo-1', name: 'Repo' } as Repo)
    snapshot.workspaces.push({ id: 'ws-1', repoId: 'repo-1', name: 'Stalled work', branch: 'feature/stall', state: 'ready', status: 'in-progress', createdAt: old } as Workspace)
    snapshot.sessions.push({ id: 'chat-1', workspaceId: 'ws-1', agent: 'claude', model: 'opus', status: 'running', turnId: 'turn-1', turnStartedAt: old, lastActivityAt: old, queue: [] } as unknown as Session)
    const attention = await (await fetch(base + '/api/state', { headers: { Cookie: auth } })).json() as { workspaces: { bucket: string; label: string; stalled: boolean }[] }
    expect(attention.workspaces[0]).toMatchObject({ bucket: 'attention', label: 'Possible stall', stalled: true })
    // G2: the phone's PR glyph and Recent list (history only, removed workspaces left out).
    snapshot.workspaces[0].prInfo = { number: 9, state: 'OPEN', url: 'u', facts: { readAt: old, provider: 'gitlab', checks: 'failing', checksPassed: 1, checksTotal: 3, checksFailing: 2, requiredOnly: false, review: 'unknown', mergeable: 'unknown', draft: false } }
    const withPr = await (await fetch(base + '/api/state', { headers: { Cookie: auth } })).json() as { workspaces: { pr: unknown }[] }
    expect(withPr.workspaces[0].pr).toMatchObject({ state: 'ci-failing', number: 9, provider: 'gitlab', failing: 2 })
    // docs/ai-employees.md §15: what a project waits on, in English, with a link to its channel in the full app.
    Object.assign(snapshot, {
      organizations: [{ id: 'acme', name: 'Acme', createdAt: old }],
      employees: { acme: { head: 'h', employees: [{ id: 'pri', name: 'Priya' }] } },
      projects: { acme: [{ id: 'p1', orgId: 'acme', slug: 'new-sidebar', title: 'New sidebar', requirement: '', repoId: 'repo-1', pmId: 'pri', phase: 'planning', plans: [], parts: {}, replans: 0, steps: [], artifacts: {}, waits: [{ id: 'w1', kind: 'questions', since: old }], decisions: [], notes: [], createdAt: old, updatedAt: old, workspaceId: 'ws-p' }] }
    })
    // The project's own workspace is its channel's: not a row beside it, so nothing is counted twice.
    snapshot.workspaces.push({ id: 'ws-p', repoId: 'repo-1', name: 'Project work', branch: 'priya/new-sidebar', state: 'ready', status: 'in-progress', createdAt: old } as Workspace)
    const withProjects = await (await fetch(base + '/api/state', { headers: { Cookie: auth } })).json() as { projects: unknown[]; workspaces: { id: string }[] }
    expect(withProjects.workspaces.map((w) => w.id)).toEqual(['ws-1'])
    expect(withProjects.projects).toEqual([{ id: 'project:p1:w1', orgId: 'acme', projectId: 'p1', organization: 'Acme', channel: '#new-sidebar', text: 'Priya has questions for you', since: old, link: '/app?org=acme&channel=p1' }])
    const recent = await (await fetch(base + '/api/recent', { headers: { Cookie: auth } })).json() as { events: { name: string; text: string }[]; seenAt: string }
    expect(recent).toEqual({ seenAt: '2026-10-22T10:00:00Z', events: [expect.objectContaining({ name: 'Stalled work', text: 'CI failed · MR !9', count: 2 })] })
    expect((await fetch(base + '/api/recent')).status).toBe(401)
    const push = vi.spyOn(webpush, 'sendNotification').mockResolvedValue({ statusCode: 201 } as never)
    state.mobileDevices[0].push = { endpoint: 'https://push.example.test/abc', keys: { p256dh: 'key', auth: 'auth' } }
    service.notify({ type: 'notify', workspaceId: 'w1', sessionId: 'chat-1', title: 'Secret project', body: 'Needs permission: private command' })
    await vi.waitFor(() => expect(push).toHaveBeenCalled())
    expect(push.mock.calls[0][1]).toBe(JSON.stringify({ title: 'Foreman needs you', body: 'Open your attention inbox.', url: '/' }))
    push.mockRestore()
    service.revoke(service.info().devices[0].id)
    expect((await fetch(base + '/api/state', { headers: { Cookie: auth } })).status).toBe(401)
  })

  it('pairs on the selected LAN address without Tailscale and keeps transport credentials separate', async () => {
    const credentials = new Map<string, string>()
    const state = { settings: { mobileEnabled: false, mobileUrl: '', mobileLanEnabled: false, mobileLanAddress: '' }, mobileDevices: [] as MobileDevice[] }
    const store = { state, save: vi.fn() } as unknown as Store
    const secrets = {
      appSecret: (key: string) => credentials.get(key),
      setAppSecret: (key: string, value: string | null) => value === null ? credentials.delete(key) : credentials.set(key, value)
    } as unknown as SecretStore
    const sendMessage = vi.fn(async () => 'queued' as const)
    const snapshot = { repos: [], workspaces: [], sessions: [], settings: { ...state.settings, promptTemplates: [] } } as unknown as AppSnapshot
    const service = new MobileService({
      store, secrets, ...serving({ sendMessage } as unknown as Api), snapshot: () => snapshot,
      approvals: () => [], consentNeeded: () => [], appPath: process.cwd(),
      onChanged: vi.fn(), onEnabledChange: vi.fn()
    }, 0, 0, () => [{ name: 'test LAN', address: '127.0.0.1', netmask: '255.0.0.0' }])
    services.push(service)

    const info = await service.configureLan(true, '127.0.0.1')
    const origin = `http://127.0.0.1:${info.lan.port}`
    expect(info.lan.enabled).toBe(true)
    const lanPage = await fetch(origin + '/')
    expect(lanPage.status).toBe(200)
    expect(lanPage.headers.get('content-security-policy')).toContain(`connect-src 'self' ws://127.0.0.1:${info.lan.port};`)
    const wrongHost = await new Promise<number>((resolve, reject) => {
      const req = httpRequest(origin + '/api/state', { headers: { Host: 'other.example' } }, (res) => { res.resume(); resolve(res.statusCode ?? 0) })
      req.on('error', reject)
      req.end()
    })
    expect(wrongHost).toBe(403)
    expect((await fetch(origin + '/api/state')).status).toBe(401)

    const pairing = await service.startPairing('lan')
    expect(pairing.pairing?.mode).toBe('lan')
    const secret = new URL(pairing.pairing!.url).hash.slice('#pair='.length)
    const started = await fetch(origin + '/api/pair/start', {
      method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: secret, name: 'Nearby phone' })
    })
    expect(started.status).toBe(200)
    const request = await started.json() as { id: string; code: string }
    expect(service.info().pending?.code).toBe(request.code)
    service.approve(request.id, true)
    const result = await fetch(origin + '/api/pair/status?id=' + request.id)
    const cookie = result.headers.get('set-cookie')!
    expect(cookie).toContain('HttpOnly; SameSite=Strict; Max-Age=86400')
    expect(cookie).not.toContain('Secure')
    const auth = cookie.split(';')[0]
    expect((await fetch(origin + '/api/state', { headers: { Cookie: auth } })).status).toBe(200)
    expect((await fetch(origin + '/api/push-key', { headers: { Cookie: auth } })).status).toBe(403)
    expect((await fetch(origin + '/api/chat/chat-1/send', {
      method: 'POST', headers: { Cookie: auth, Origin: 'https://other.example', 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Please continue' })
    })).status).toBe(403)
    expect((await fetch(origin + '/api/chat/chat-1/send', {
      method: 'POST', headers: { Cookie: auth, Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Please continue' })
    })).status).toBe(200)
    expect(sendMessage).toHaveBeenCalledOnce()
    const lanSocket = await upgrade(origin.replace('http:', 'ws:') + '/api/ws', { Cookie: auth, Origin: origin })
    if (!('ws' in lanSocket)) throw new Error(`Refused with ${lanSocket.status}`)
    lanSocket.ws.send(JSON.stringify(hello))
    expect(await lanSocket.next()).toMatchObject({ t: 'welcome', ok: true })

    const privateInfo = await service.configure(true, 'https://foreman.example.ts.net')
    const privateBase = `http://127.0.0.1:${privateInfo.port}`
    expect((await fetch(privateBase + '/api/state', { headers: { Cookie: auth } })).status).toBe(401)
    const privatePairing = await service.startPairing('private')
    const privateToken = new URL(privatePairing.pairing!.url).hash.slice('#pair='.length)
    expect((await fetch(origin + '/api/pair/start', {
      method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: privateToken, name: 'Wrong transport' })
    })).status).toBe(410)
    await service.configureLan(false, '127.0.0.1')
    // Turning the listener off ends its sockets.
    expect(await lanSocket.next()).toEqual({ t: 'bye', reason: 'off' })
    expect(await lanSocket.closed).toBe(1000)
    expect((await fetch(privateBase + '/')).status).toBe(200)
    service.revoke(service.info().devices[0].id)
  })

  it('applies the access chosen at pairing to the routes and the socket, and checks the upgrade like a POST', async () => {
    const credentials = new Map<string, string>()
    const state = { settings: { mobileEnabled: false, mobileUrl: '' }, mobileDevices: [] as MobileDevice[] }
    const store = { state, save: vi.fn() } as unknown as Store
    const secrets = {
      appSecret: (key: string) => credentials.get(key),
      setAppSecret: (key: string, value: string | null) => value === null ? credentials.delete(key) : credentials.set(key, value)
    } as unknown as SecretStore
    const sendMessage = vi.fn(async () => 'queued' as const)
    const cancel = vi.fn(async () => undefined)
    const getChat = vi.fn(async () => ({ items: [] }))
    const snapshot = { repos: [], workspaces: [], sessions: [], settings: { ...state.settings, promptTemplates: [] } } as unknown as AppSnapshot
    const serve = serving({ sendMessage, cancel, getChat } as unknown as Api)
    const service = new MobileService({
      store, secrets, ...serve, snapshot: () => snapshot, approvals: () => [], consentNeeded: () => [],
      appPath: process.cwd(), onChanged: vi.fn(), onEnabledChange: vi.fn()
    }, 0)
    services.push(service)
    const origin = 'https://foreman.example.ts.net'
    const base = `http://127.0.0.1:${(await service.configure(true, origin)).port}`
    const pair = async (body: Record<string, unknown>, access?: 'read' | 'operate' | 'admin') => {
      const token = new URL((await service.startPairing()).pairing!.url).hash.slice('#pair='.length)
      const started = await fetch(base + '/api/pair/start', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token, ...body }) })
      if (started.status !== 200) return { status: started.status, cookie: '' }
      const { id } = await started.json() as { id: string }
      const kind = service.info().pending?.kind
      service.approve(id, true, access)
      const cookie = (await fetch(base + '/api/pair/status?id=' + id)).headers.get('set-cookie')!.split(';')[0]
      return { status: 200, cookie, kind }
    }
    const send = (cookie: string) => fetch(base + '/api/chat/chat-1/send', {
      method: 'POST', headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'Go on' })
    })

    // Watch: reads answer, work is refused with the dispatcher's reason.
    const watcher = await pair({ name: 'Watcher' }, 'read')
    expect(watcher.kind).toBe('phone')
    expect(state.mobileDevices[0]).toMatchObject({ name: 'Watcher', kind: 'phone', scopes: ['read'] })
    expect((await fetch(base + '/api/state', { headers: { Cookie: watcher.cookie } })).status).toBe(200)
    expect((await fetch(base + '/api/chat/chat-1', { headers: { Cookie: watcher.cookie } })).status).toBe(200)
    // The page asks what it may do, and a phone that may only watch is told so (the route itself is a read).
    const watching = await fetch(base + '/api/session', { headers: { Cookie: watcher.cookie } })
    expect(watching.status).toBe(200)
    expect(await watching.json()).toEqual({ id: state.mobileDevices[0].id, name: 'Watcher', kind: 'phone', scopes: ['read'] })
    expect((await fetch(base + '/api/session')).status).toBe(401)
    const refused = await send(watcher.cookie)
    expect(refused.status).toBe(403)
    expect(await refused.json()).toEqual({ error: 'This phone can watch but not operate. Approve it again with more access.', code: 'refused' })
    expect((await fetch(base + '/api/chat/chat-1/stop', { method: 'POST', headers: { Cookie: watcher.cookie, Origin: origin } })).status).toBe(403)
    expect(sendMessage).not.toHaveBeenCalled()
    expect(cancel).not.toHaveBeenCalled()

    // No access named: Operate, as every phone could before.
    const operator = await pair({ name: 'Operator' })
    expect(state.mobileDevices[1]).toMatchObject({ kind: 'phone', scopes: ['read', 'operate'] })
    expect(await (await fetch(base + '/api/session', { headers: { Cookie: operator.cookie } })).json()).toMatchObject({ name: 'Operator', scopes: ['read', 'operate'] })
    expect((await send(operator.cookie)).status).toBe(200)
    // A browser says so, and anything else is not a kind.
    expect((await pair({ name: 'Chrome', kind: 'browser' }, 'admin')).kind).toBe('browser')
    expect(state.mobileDevices[2]).toMatchObject({ kind: 'browser', scopes: ['read', 'operate', 'admin'] })
    expect((await pair({ name: 'Toaster', kind: 'toaster' })).status).toBe(400)
    // A record saved before scopes existed operates.
    state.mobileDevices.push({ id: 'old-phone', name: 'Old', pairedAt: '2026-01-01T00:00:00Z', transport: 'private' })
    credentials.set('mobile:old-phone', 'old-secret')
    expect((await send('foreman_mobile=old-phone.old-secret')).status).toBe(200)
    expect(sendMessage).toHaveBeenCalledTimes(2)

    // The upgrade: the path, the origin (required) and the credential, by cookie or bearer.
    const ws = base.replace('http:', 'ws:') + '/api/ws'
    expect(await upgrade(ws, { Cookie: 'foreman_mobile=nobody.wrong', Origin: origin })).toEqual({ status: 401 })
    expect(await upgrade(ws, { Cookie: watcher.cookie, Origin: 'https://evil.example' })).toEqual({ status: 403 })
    expect(await upgrade(ws, { Cookie: watcher.cookie })).toEqual({ status: 403 })
    expect(await upgrade(base.replace('http:', 'ws:') + '/api/other', { Cookie: watcher.cookie, Origin: origin })).toEqual({ status: 404 })
    const live = await upgrade(ws, { Cookie: watcher.cookie, Origin: origin })
    if (!('ws' in live)) throw new Error(`Refused with ${live.status}`)
    live.ws.send(JSON.stringify(hello))
    expect(await live.next()).toMatchObject({ t: 'welcome', ok: true, session: { id: state.mobileDevices[0].id, kind: 'phone', name: 'Watcher', scopes: ['read'] }, version: '1.2.3', name: 'Desk' })
    live.ws.send(JSON.stringify({ t: 'call', id: 1, method: 'sendMessage', args: ['chat-1', 'hi'] }))
    expect(await live.next()).toMatchObject({ t: 'reply', id: 1, ok: false, code: 'refused' })
    serve.emit({ type: 'notify', workspaceId: 'w', sessionId: 'chat-1', title: 't', body: 'b' })
    expect(await live.next()).toMatchObject({ t: 'event', event: { type: 'notify' } })
    const bearer = await upgrade(ws, { Authorization: `Bearer ${operator.cookie.slice('foreman_mobile='.length)}`, Origin: origin })
    if (!('ws' in bearer)) throw new Error(`Refused with ${bearer.status}`)
    bearer.ws.send(JSON.stringify(hello))
    expect(await bearer.next()).toMatchObject({ t: 'welcome', ok: true, session: { name: 'Operator', scopes: ['read', 'operate'] } })
    expect(service.connections).toBe(2)

    // Revoking ends the live socket at once, and only that device's.
    service.revoke(state.mobileDevices[0].id)
    expect(await live.next()).toEqual({ t: 'bye', reason: 'revoked' })
    expect(await live.closed).toBe(1000)
    await vi.waitFor(() => expect(service.connections).toBe(1))
    // Quitting says goodbye to the rest.
    await service.close()
    expect(await bearer.next()).toEqual({ t: 'bye', reason: 'shutdown' })
  })

  it('gives the phone the window’s actions: steering, the queue, diff comments, usage, terminal output and Resume now (#127)', async () => {
    const credentials = new Map<string, string>()
    const state = { settings: { mobileEnabled: false, mobileUrl: '' }, mobileDevices: [] as MobileDevice[] }
    const store = { state, save: vi.fn() } as unknown as Store
    const secrets = {
      appSecret: (key: string) => credentials.get(key),
      setAppSecret: (key: string, value: string | null) => value === null ? credentials.delete(key) : credentials.set(key, value)
    } as unknown as SecretStore
    const usage = { tabs: { 'chat-1': { turns: 3, agentMs: 600_000, costUsd: 1.5 } }, total: { turns: 3, agentMs: 600_000, costUsd: 1.5, partial: false } }
    const terminals = [{ id: 'p1', kind: 'script', command: 'npm run dev', startedAt: '2026-11-10T10:00:00Z', text: 'ready on :5173' }]
    const api = {
      sendMessage: vi.fn(async () => 'steered' as const), steerQueued: vi.fn(async () => undefined), removeQueued: vi.fn(async () => undefined),
      resumeLimitNow: vi.fn(async () => undefined), continueOnAccount: vi.fn(async () => undefined), addComment: vi.fn(async () => undefined), deleteComment: vi.fn(async () => undefined),
      updateComment: vi.fn(async () => undefined), workspaceUsage: vi.fn(async () => usage), terminalOutput: vi.fn(async () => terminals)
    }
    const at = '2026-11-10T10:00:00Z'
    const comment = (id: string, author: 'user' | 'agent', commentState: string, workspaceId = 'ws-1') => ({ id, workspaceId, file: 'src/a.ts', line: 4, body: 'Why?', author, state: commentState, createdAt: at })
    const snapshot = {
      repos: [{ id: 'repo-1', name: 'Repo' }],
      workspaces: [{ id: 'ws-1', repoId: 'repo-1', name: 'Work', branch: 'b', state: 'ready', status: 'in-progress', createdAt: at }],
      sessions: [
        { id: 'chat-1', workspaceId: 'ws-1', agent: 'claude', model: 'opus', status: 'running', turnId: 't', turnStartedAt: new Date().toISOString(), lastActivityAt: new Date().toISOString(), queue: [{ id: 'q1', text: 'Then run the tests', attachments: [] }], contextUsage: { used: 84_000, limit: 200_000, breakdown: { categories: [] } } },
        { id: 'chat-2', workspaceId: 'ws-1', agent: 'cursor', model: 'auto', status: 'idle', queue: [] },
        // Docs/agents.md 7.2: paused at a usage limit with its resume armed; the account named Work has room.
        { id: 'chat-3', workspaceId: 'ws-1', agent: 'claude', model: 'opus', status: 'idle', queue: [], lastTurn: { outcome: 'limit', turnId: 't9', endedAt: at, resetAt: '2026-11-10T14:20:00Z' }, limitResume: { turnId: 't9', resetAt: '2026-11-10T14:20:00Z', at: '2026-11-10T14:21:00Z', source: 'five_hour', text: 'Continue where you left off.', armedAt: at, auto: true } }
      ],
      limits: [
        { agent: 'claude', windows: [{ kind: 'session', usedPercent: 100, state: 'blocked', resetsAt: '2026-11-10T14:20:00Z' }], updatedAt: at },
        { agent: 'claude', instance: 'ai-work', windows: [{ kind: 'session', usedPercent: 22, state: 'ok' }], updatedAt: at }
      ],
      // Shown: yours still pending and the agent's still open, in a workspace the phone lists; not sent, resolved or elsewhere.
      comments: [comment('c-mine', 'user', 'pending'), comment('c-agent', 'agent', 'open'), comment('c-sent', 'user', 'sent'), comment('c-done', 'agent', 'resolved'), comment('c-gone', 'user', 'pending', 'ws-archived')],
      settings: { ...state.settings, promptTemplates: [], followUpMode: 'steer', agentInstances: [{ id: 'ai-work', agent: 'claude', label: 'Work', auth: 'login' }] }
    } as unknown as AppSnapshot
    const serve = serving(api as unknown as Api)
    const service = new MobileService({
      store, secrets, ...serve, snapshot: () => snapshot, approvals: () => [], consentNeeded: () => [],
      appPath: process.cwd(), onChanged: vi.fn(), onEnabledChange: vi.fn()
    }, 0)
    services.push(service)
    const origin = 'https://foreman.example.ts.net'
    const base = `http://127.0.0.1:${(await service.configure(true, origin)).port}`
    const pair = async (access: 'read' | 'operate') => {
      const token = new URL((await service.startPairing()).pairing!.url).hash.slice('#pair='.length)
      const started = await fetch(base + '/api/pair/start', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token, name: access }) })
      const { id } = await started.json() as { id: string }
      service.approve(id, true, access)
      return (await fetch(base + '/api/pair/status?id=' + id)).headers.get('set-cookie')!.split(';')[0]
    }
    const phone = await pair('operate')
    const post = (path: string, body: unknown, cookie = phone) => fetch(base + path, { method: 'POST', headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const get = (path: string, cookie = phone) => fetch(base + path, { headers: { Cookie: cookie } })

    // What the page needs to offer them.
    const model = await (await get('/api/state')).json() as { sessions: Record<string, unknown>[]; comments: { id: string }[]; followUpMode: string; agentCapabilities: Record<string, { turns: { steer: { level: string } } }> }
    expect(model.followUpMode).toBe('steer')
    expect(model.sessions[0]).toMatchObject({ canSteer: true, queued: 1, queue: [{ id: 'q1', text: 'Then run the tests' }], context: { used: 84_000, limit: 200_000 } })
    expect(model.sessions[1]).toMatchObject({ canSteer: false, queue: [], context: null })
    // docs/agents.md 2.3: the record of each agent in use rides along, and canSteer is what it says.
    expect(Object.keys(model.agentCapabilities).sort()).toEqual(['claude', 'cursor'])
    expect(model.sessions.map((s) => [s.agent, s.canSteer, model.agentCapabilities[s.agent as string].turns.steer.level === 'native'])).toEqual([['claude', true, true], ['cursor', false, false], ['claude', true, true]])
    // Docs/agents.md 7: each account's windows ride along, and a paused chat names the accounts it could continue on.
    expect((model as unknown as { limits: unknown[] }).limits).toHaveLength(2)
    expect(model.sessions[2]).toMatchObject({ lastTurn: { outcome: 'limit', resetAt: '2026-11-10T14:20:00Z' }, limitResume: { auto: true }, continueOn: [{ instance: 'ai-work', label: 'Work' }] })
    expect(model.sessions[0].continueOn).toBeUndefined()
    expect(model.comments).toEqual([
      { id: 'c-mine', workspaceId: 'ws-1', file: 'src/a.ts', line: 4, side: 'new', body: 'Why?', author: 'user', state: 'pending' },
      { id: 'c-agent', workspaceId: 'ws-1', file: 'src/a.ts', line: 4, side: 'new', body: 'Why?', author: 'agent', state: 'open' }
    ])

    // Steering: the phone says which; anything else queues.
    const steered = await post('/api/chat/chat-1/send', { text: 'Use the other file', mode: 'steer' })
    expect(await steered.json()).toEqual({ disposition: 'steered' })
    expect(api.sendMessage).toHaveBeenLastCalledWith('chat-1', 'Use the other file', { mode: 'steer' })
    await post('/api/chat/chat-1/send', { text: 'Later', mode: 'sideways' })
    expect(api.sendMessage).toHaveBeenLastCalledWith('chat-1', 'Later', { mode: 'queue' })
    // A queued message: sent into the turn now, or deleted.
    expect((await post('/api/chat/chat-1/queued/q1', { action: 'steer' })).status).toBe(200)
    expect(api.steerQueued).toHaveBeenCalledWith('chat-1', 'q1')
    expect((await post('/api/chat/chat-1/queued/q1', { action: 'remove' })).status).toBe(200)
    expect(api.removeQueued).toHaveBeenCalledWith('chat-1', 'q1')
    expect((await post('/api/chat/chat-1/queued/q1', { action: 'edit' })).status).toBe(400)
    // A missed limit resume: Resume now.
    expect((await post('/api/chat/chat-1/resume-at', { now: true })).status).toBe(200)
    expect(api.resumeLimitNow).toHaveBeenCalledWith('chat-1')
    // Continue on another account: a button the person presses; the account is named, null is the default one.
    expect((await post('/api/chat/chat-3/resume-at', { continueOn: 'ai-work' })).status).toBe(200)
    expect(api.continueOnAccount).toHaveBeenLastCalledWith('chat-3', 'ai-work')
    expect((await post('/api/chat/chat-3/resume-at', { continueOn: null })).status).toBe(200)
    expect(api.continueOnAccount).toHaveBeenLastCalledWith('chat-3', null)
    expect((await post('/api/chat/chat-3/resume-at', { continueOn: 7 })).status).toBe(400)

    // Diff comments: on a line, checked; yours deleted while pending, the agent's resolved while open, nothing else.
    expect((await post('/api/workspace/ws-1/comment', { file: 'src/a.ts', line: 4, body: '  Rename this  ' })).status).toBe(200)
    expect(api.addComment).toHaveBeenCalledWith('ws-1', 'src/a.ts', 4, 'Rename this')
    // #164: a removed line goes as a one-line selection on the old side, quoting the line as the phone showed it.
    expect((await post('/api/workspace/ws-1/comment', { file: 'src/a.ts', line: 7, side: 'old', quote: 'return cache.get(key)', body: 'Why was this removed?' })).status).toBe(200)
    expect(api.addComment).toHaveBeenLastCalledWith('ws-1', 'src/a.ts', 7, 'Why was this removed?', { action: 'comment', side: 'old', start: 7, end: 7, lines: ['return cache.get(key)'], scope: 'all', at: expect.any(String) })
    for (const bad of [
      { file: 'src/a.ts', line: 0, body: 'x' }, { file: 'src/a.ts', line: 1.5, body: 'x' }, { file: '', line: 1, body: 'x' }, { file: 'src/a.ts', line: 1, body: '  ' },
      { file: 'src/a.ts', line: 1, side: 'both', body: 'x' }, { file: 'src/a.ts', line: 1, side: 'old', body: 'x' }, { file: 'src/a.ts', line: 1, side: 'old', quote: 'y'.repeat(10_001), body: 'x' }
    ]) {
      expect((await post('/api/workspace/ws-1/comment', bad)).status).toBe(400)
    }
    expect(api.addComment).toHaveBeenCalledTimes(2)
    expect((await post('/api/comment/c-mine', { action: 'delete' })).status).toBe(200)
    expect(api.deleteComment).toHaveBeenCalledWith('c-mine')
    expect((await post('/api/comment/c-agent', { action: 'resolve' })).status).toBe(200)
    expect(api.updateComment).toHaveBeenCalledWith('c-agent', { state: 'resolved' })
    for (const [id, action] of [['c-agent', 'delete'], ['c-sent', 'delete'], ['c-mine', 'resolve'], ['c-done', 'resolve'], ['nope', 'delete']]) {
      expect((await post('/api/comment/' + id, { action })).status).toBe(409)
    }
    expect((await post('/api/comment/c-mine', { action: 'edit' })).status).toBe(400)
    expect(api.deleteComment).toHaveBeenCalledTimes(1)
    expect(api.updateComment).toHaveBeenCalledTimes(1)

    // Usage and terminal output.
    expect(await (await get('/api/workspace/ws-1/usage')).json()).toEqual(usage)
    expect(await (await get('/api/workspace/ws-1/terminals')).json()).toEqual(terminals)
    expect(api.terminalOutput).toHaveBeenCalledWith('ws-1')

    // A phone that may only watch reads usage, but neither comments nor reads terminals (their output is operate's).
    const watcher = await pair('read')
    expect((await get('/api/workspace/ws-1/usage', watcher)).status).toBe(200)
    expect((await get('/api/workspace/ws-1/terminals', watcher)).status).toBe(403)
    expect((await post('/api/workspace/ws-1/comment', { file: 'src/a.ts', line: 4, body: 'x' }, watcher)).status).toBe(403)
    expect((await post('/api/chat/chat-1/queued/q1', { action: 'steer' }, watcher)).status).toBe(403)
    expect(api.terminalOutput).toHaveBeenCalledTimes(1)

    // On its Terminal tab the phone views the workspace, and gets that workspace's terminal output live and no other.
    const live = await upgrade(base.replace('http:', 'ws:') + '/api/ws', { Cookie: phone, Origin: origin })
    if (!('ws' in live)) throw new Error(`Refused with ${live.status}`)
    live.ws.send(JSON.stringify(hello))
    expect(await live.next()).toMatchObject({ t: 'welcome', ok: true })
    live.ws.send(JSON.stringify({ t: 'view', view: { workspaceId: 'ws-1' } }))
    live.ws.send(JSON.stringify({ t: 'ping' }))
    expect(await live.next()).toEqual({ t: 'pong' })
    serve.emit({ type: 'pty-data', ptyId: 'p2', data: 'elsewhere', workspaceId: 'ws-2' })
    serve.emit({ type: 'pty-data', ptyId: 'p1', data: 'compiled', workspaceId: 'ws-1' })
    expect(await live.next()).toMatchObject({ t: 'event', event: { type: 'pty-data', ptyId: 'p1', data: 'compiled' } })
  })

  it('hands the native app its credential once, in the status reply, and that credential opens the socket', async () => {
    const credentials = new Map<string, string>()
    const state = { settings: { mobileEnabled: false, mobileUrl: '' }, mobileDevices: [] as MobileDevice[] }
    const store = { state, save: vi.fn() } as unknown as Store
    const secrets = {
      appSecret: (key: string) => credentials.get(key),
      setAppSecret: (key: string, value: string | null) => value === null ? credentials.delete(key) : credentials.set(key, value)
    } as unknown as SecretStore
    const snapshot = { repos: [], workspaces: [], sessions: [], settings: { ...state.settings, promptTemplates: [] } } as unknown as AppSnapshot
    const service = new MobileService({
      store, secrets, ...serving({} as Api), snapshot: () => snapshot, approvals: () => [], consentNeeded: () => [],
      appPath: process.cwd(), onChanged: vi.fn(), onEnabledChange: vi.fn()
    }, 0)
    services.push(service)
    const origin = 'https://foreman.example.ts.net'
    const base = `http://127.0.0.1:${(await service.configure(true, origin)).port}`
    const start = async (body: Record<string, unknown>) => {
      const token = new URL((await service.startPairing()).pairing!.url).hash.slice('#pair='.length)
      return fetch(base + '/api/pair/start', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token, ...body }) })
    }
    // Only a phone may be the app, and `client` takes no other value.
    expect((await start({ name: 'Pixel', kind: 'browser', client: 'app' })).status).toBe(400)
    expect((await start({ name: 'Pixel', client: 'widget' })).status).toBe(400)

    const started = await start({ name: 'Pixel', client: 'app' })
    const { id } = await started.json() as { id: string }
    const waiting = await fetch(base + '/api/pair/status?id=' + id)
    expect(await waiting.json()).toEqual({ state: 'waiting' })
    service.approve(id, true)
    const approved = await fetch(base + '/api/pair/status?id=' + id)
    expect(approved.headers.get('set-cookie')).toBeNull()
    const { state: answer, credential } = await approved.json() as { state: string; credential: string }
    expect(answer).toBe('approved')
    expect(credential).toBe(`${state.mobileDevices[0].id}.${credentials.get(`mobile:${state.mobileDevices[0].id}`)}`)
    expect(state.mobileDevices[0]).toMatchObject({ name: 'Pixel', kind: 'phone' })
    // Once: asking again finds no request.
    expect((await fetch(base + '/api/pair/status?id=' + id)).status).toBe(410)

    const ws = base.replace('http:', 'ws:') + '/api/ws'
    const live = await upgrade(ws, { Authorization: `Bearer ${credential}`, Origin: origin })
    if (!('ws' in live)) throw new Error(`Refused with ${live.status}`)
    live.ws.send(JSON.stringify(hello))
    expect(await live.next()).toMatchObject({ t: 'welcome', ok: true, session: { name: 'Pixel', kind: 'phone', scopes: ['read', 'operate'] } })
    expect(await upgrade(ws, { Authorization: `Bearer ${credential}x`, Origin: origin })).toEqual({ status: 401 })
    // The routes take it too, so the app can tell signed out from unreachable; a POST still needs the origin.
    expect((await fetch(base + '/api/session', { headers: { Authorization: `Bearer ${credential}` } })).status).toBe(200)
    expect((await fetch(base + '/api/session', { headers: { Authorization: `Bearer ${credential}x` } })).status).toBe(401)
    expect((await fetch(base + '/api/workspace/w/archive', { method: 'POST', headers: { Authorization: `Bearer ${credential}`, 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(403)
  })

  it('serves the phone page’s own live.js a welcome, its calls and the broadcasts of the chat it views', async () => {
    const credentials = new Map<string, string>()
    const state = { settings: { mobileEnabled: false, mobileUrl: '' }, mobileDevices: [] as MobileDevice[] }
    const store = { state, save: vi.fn() } as unknown as Store
    const secrets = {
      appSecret: (key: string) => credentials.get(key),
      setAppSecret: (key: string, value: string | null) => value === null ? credentials.delete(key) : credentials.set(key, value)
    } as unknown as SecretStore
    const getChat = vi.fn(async (_id: string, live?: boolean) => [{ id: 'i1', kind: 'assistant', text: live ? 'Writ' : '', streaming: true }])
    const snapshot = { repos: [], workspaces: [], sessions: [], settings: { ...state.settings, promptTemplates: [] } } as unknown as AppSnapshot
    const serve = serving({ getChat } as unknown as Api)
    const service = new MobileService({
      store, secrets, ...serve, snapshot: () => snapshot, approvals: () => [], consentNeeded: () => [],
      appPath: process.cwd(), onChanged: vi.fn(), onEnabledChange: vi.fn()
    }, 0)
    services.push(service)
    const origin = 'https://foreman.example.ts.net'
    const base = `http://127.0.0.1:${(await service.configure(true, origin)).port}`
    const token = new URL((await service.startPairing()).pairing!.url).hash.slice('#pair='.length)
    const started = await fetch(base + '/api/pair/start', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token, name: 'iPhone' }) })
    const { id } = await started.json() as { id: string }
    service.approve(id, true)
    const cookie = (await fetch(base + '/api/pair/status?id=' + id)).headers.get('set-cookie')!.split(';')[0]
    // The page's chat route can include the reply being written, which chat-append then continues.
    expect(await (await fetch(base + '/api/chat/chat-1?live=1', { headers: { Cookie: cookie } })).json()).toEqual([expect.objectContaining({ text: 'Writ' })])
    expect(getChat).toHaveBeenLastCalledWith('chat-1', true)

    // live.js as the page loads it, with `ws` as its WebSocket; a browser sends the page's cookie and origin itself.
    const window: Record<string, unknown> = {}
    vm.runInNewContext(readFileSync(path.join(process.cwd(), 'resources/mobile/live.js'), 'utf8'), { window })
    class PageSocket extends WebSocket {
      constructor(url: string) {
        super(url, { headers: { Cookie: cookie, Origin: origin } })
        sockets.push(this)
      }
    }
    type Live = { setView(view: unknown): void; call(method: string, args: unknown[]): Promise<unknown>; close(): void }
    const statuses: string[] = []
    const events: MainEvent[] = []
    let scopes: string[] = []
    const live = (window.ForemanLive as { connect(options: Record<string, unknown>): Live }).connect({
      url: base.replace('http:', 'ws:') + '/api/ws', WebSocket: PageSocket, setTimeout, clearTimeout, document: null,
      client: { kind: 'phone', name: 'iPhone' },
      onStatus: (s: string) => statuses.push(s),
      onWelcome: (w: { session: { scopes: string[] } }) => { scopes = w.session.scopes },
      onEvent: (event: MainEvent) => events.push(event)
    })
    await vi.waitFor(() => expect(statuses).toEqual(['connecting', 'live']))
    expect(scopes).toEqual(['read', 'operate'])
    expect(await live.call('getChat', ['chat-1', true])).toEqual([expect.objectContaining({ id: 'i1' })])

    serve.emit({ type: 'state', snapshot })
    await vi.waitFor(() => expect(events).toEqual([{ type: 'state', snapshot }]))
    // The chat it views, and no other's. A call after the view frame is answered after the server read it.
    live.setView({ sessionId: 'chat-1' })
    await live.call('getChat', ['chat-1'])
    serve.emit({ type: 'chat-append', sessionId: 'chat-2', itemId: 'x', from: 0, text: 'other' })
    serve.emit({ type: 'chat-append', sessionId: 'chat-1', itemId: 'i1', from: 4, text: 'ing' })
    await vi.waitFor(() => expect(events).toHaveLength(2))
    expect(events[1]).toEqual({ type: 'chat-append', sessionId: 'chat-1', itemId: 'i1', from: 4, text: 'ing' })

    // Revoked on the desktop: the page hears it and stops.
    service.revoke(state.mobileDevices[0].id)
    await vi.waitFor(() => expect(statuses.at(-1)).toBe('revoked'))
    live.close()
  })
  it('serves the renderer at /app to a signed-in browser, sends one without a cookie to pair or to how to sign in', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'foreman-renderer-'))
    cleanupDirs.push(dir)
    mkdirSync(path.join(dir, 'assets'))
    // As the build writes it: the meta tag over several lines.
    writeFileSync(path.join(dir, 'index.html'), [
      '<!doctype html><html><head>',
      '    <meta',
      '      http-equiv="Content-Security-Policy"',
      `      content="default-src 'self'; connect-src 'self' ws://localhost:*"`,
      '    />',
      '<title>Foreman</title><script type="module" crossorigin src="./assets/index-abc.js"></script></head><body><div id="root"></div></body></html>'
    ].join('\n'))
    writeFileSync(path.join(dir, 'assets', 'index-abc.js'), 'console.log(1)')
    writeFileSync(path.join(path.dirname(dir), 'secret.txt'), 'no')
    const credentials = new Map<string, string>()
    const state = { settings: { mobileEnabled: false, mobileUrl: '' }, mobileDevices: [] as MobileDevice[] }
    const store = { state, save: vi.fn() } as unknown as Store
    const secrets = {
      appSecret: (key: string) => credentials.get(key),
      setAppSecret: (key: string, value: string | null) => value === null ? credentials.delete(key) : credentials.set(key, value)
    } as unknown as SecretStore
    const snapshot = { repos: [{ id: 'r1', name: 'secret-repo' }], workspaces: [], sessions: [], settings: { ...state.settings, promptTemplates: [] } } as unknown as AppSnapshot
    const service = new MobileService({
      store, secrets, ...serving({} as Api), snapshot: () => snapshot, approvals: () => [], consentNeeded: () => [],
      appPath: process.cwd(), rendererPath: dir, onChanged: vi.fn(), onEnabledChange: vi.fn()
    }, 0)
    services.push(service)
    const origin = 'https://foreman.example.ts.net'
    const base = `http://127.0.0.1:${(await service.configure(true, origin)).port}`
    const get = (url: string, cookie?: string) => fetch(base + url, { redirect: 'manual', headers: cookie ? { Cookie: cookie } : {} })

    // No cookie: how to sign in, and nothing of this computer's work.
    const signIn = await get('/app')
    expect(signIn.status).toBe(200)
    const signInText = await signIn.text()
    expect(signInText).toContain('foreman phone link --browser')
    expect(signInText).not.toContain('secret-repo')
    expect(signInText).not.toContain('index-abc.js')
    // The pairing secret is never read from the query: a link that puts it there gets the sign-in page, not a pairing.
    const queried = await get('/app?pair=abc_123')
    expect(queried.status).toBe(200)
    expect(await queried.text()).toContain('foreman phone link --browser')
    // A browser's link is the phone page with the secret in the fragment; it pairs, then goes on to /app and only there.
    // (Its script has no build step to catch a slip, so it is parsed here.)
    const script = readFileSync(path.join(process.cwd(), 'resources/mobile/app.js'), 'utf8')
    expect(() => new vm.Script(script)).not.toThrow()
    expect(script).not.toMatch(/location\.search\)\.get\('pair'\)/)
    expect((await get('/?then=/app')).status).toBe(200)
    for (const evil of ['/evil', '//evil.example', 'https://evil.example/app']) {
      const res = await get(`/?then=${encodeURIComponent(evil)}`)
      expect(res.status).toBe(302)
      expect(res.headers.get('location')).toBe('/')
    }
    expect((await get('/assets/index-abc.js')).status).toBe(401)
    expect((await get('/app/anything')).status).toBe(404)

    // Signed in as a browser.
    const token = new URL((await service.startPairing()).pairing!.url).hash.slice('#pair='.length)
    const started = await fetch(base + '/api/pair/start', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token, name: 'Chrome on Mac', kind: 'browser' }) })
    const { id } = await started.json() as { id: string }
    expect(service.info().pending?.kind).toBe('browser')
    service.approve(id, true)
    const cookie = (await fetch(base + '/api/pair/status?id=' + id)).headers.get('set-cookie')!.split(';')[0]

    const app = await get('/app', cookie)
    expect(app.status).toBe(200)
    const html = await app.text()
    expect(html).toContain('<script type="module" crossorigin src="./assets/index-abc.js">')
    // Electron's meta CSP is gone; one header names this page's socket.
    expect(html).not.toContain('Content-Security-Policy')
    const csp = app.headers.get('content-security-policy')!
    expect(csp).toContain("script-src 'self';")
    expect(csp).toContain("connect-src 'self' wss://foreman.example.ts.net;")
    expect(csp).toContain("frame-ancestors 'none'")
    expect(csp).not.toContain('ws://localhost')
    expect(app.headers.get('x-frame-options')).toBe('DENY')
    expect(app.headers.get('cache-control')).toBe('no-store')
    expect((await get('/app/', cookie)).headers.get('location')).toBe('/app')

    const asset = await get('/assets/index-abc.js', cookie)
    expect(asset.status).toBe(200)
    expect(asset.headers.get('content-type')).toBe('text/javascript; charset=utf-8')
    expect(asset.headers.get('cache-control')).toContain('immutable')
    expect(await asset.text()).toBe('console.log(1)')
    // Sent as written: fetch would tidy the dots away before they reached the server.
    const raw = (url: string) => new Promise<number>((resolve, reject) => {
      const req = httpRequest(base + '/', { path: url, headers: { Cookie: cookie } }, (res) => { res.resume(); resolve(res.statusCode ?? 0) })
      req.on('error', reject)
      req.end()
    })
    for (const bad of ['/assets/../secret.txt', '/assets/..%2fsecret.txt', '/assets/%2e%2e%2fsecret.txt', '/assets/..%5Csecret.txt', '/assets/..\\secret.txt', '/assets/missing.js', '/assets/index-abc.exe']) {
      expect([400, 404]).toContain(await raw(bad))
    }
  })
})
