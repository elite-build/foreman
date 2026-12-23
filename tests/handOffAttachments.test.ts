// A hand-off that sends the task carries the images and files attached to that message (copies, in the same workspace),
// names the ones it can't carry (gone, too large) in the preview and in the new chat's message, and counts them in the
// preview → Start check.
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { registerDriver } from '../src/main/agents/registry'
import { claudeDriver } from '../src/main/agents/claude'
import { codexDriver } from '../src/main/agents/codex'
import type { AgentDriver, TurnRequest } from '../src/main/agents/types'
import { HandOffService } from '../src/main/handOffs'
import { SessionService } from '../src/main/sessions'
import { Store } from '../src/main/store'
import { carriedFiles, notCarriedNote, taskFingerprint, taskLabel, userTasks } from '../src/shared/handOff'
import type { Attachment, ChatItem, HandOffPreview, HandOffRequest, Workspace } from '../src/shared/types'
import { makeRepo, tempDir } from './helpers'

afterEach(() => {
  registerDriver(claudeDriver)
  registerDriver(codexDriver)
})

const shot: Attachment = { name: 'shot.png', path: '/w/.context/attachments/a1/shot.png', kind: 'image' }
const log: Attachment = { name: 'build.log', path: '/w/.context/attachments/a2/build.log', kind: 'text' }

describe('the task’s attachments (shared)', () => {
  it('come with the message they were attached to; a message of files alone is a task too', () => {
    const items: ChatItem[] = [
      { kind: 'user', id: 'u1', turnId: 't1', text: 'Why does this fail?', at: 'now', attachments: [shot] },
      { kind: 'user', id: 'u2', turnId: 't2', text: '  ', at: 'now', attachments: [log] },
      { kind: 'user', id: 'u3', turnId: 't3', text: '', at: 'now' }
    ]
    const tasks = userTasks(items)
    expect(tasks.map((t) => [t.turnId, t.attachments.map((a) => a.name)])).toEqual([
      ['t1', ['shot.png']],
      ['t2', ['build.log']]
    ])
    expect(taskLabel(tasks[1])).toBe('build.log')
  })

  it('carries each one found and no larger than the cap, and says why the others stay', () => {
    const files = carriedFiles([shot, log, { ...shot, name: 'gone.png' }], [1200, 5000, 'missing'], 4096)
    expect(files.map((f) => [f.name, f.bytes, f.notCarried])).toEqual([
      ['shot.png', 1200, undefined],
      ['build.log', 5000, 'tooLarge'],
      ['gone.png', undefined, 'missing']
    ])
    expect(notCarriedNote(files)).toBe('\n\nAttached to the task but not carried over:\n- build.log: too large to copy\n- gone.png: the file is gone')
    expect(notCarriedNote(files.slice(0, 1))).toBe('')
  })

  it('count in the stale check: a file that changed or went makes a different fingerprint; no files leaves the text’s', () => {
    const before = taskFingerprint('fix it', carriedFiles([shot], [1200], 4096))
    expect(taskFingerprint('fix it', carriedFiles([shot], [1300], 4096))).not.toBe(before)
    expect(taskFingerprint('fix it', carriedFiles([shot], ['missing'], 4096))).not.toBe(before)
    expect(taskFingerprint('fix it', [])).toBe('fix it')
  })
})

function fakeDriver(seen: TurnRequest[]): AgentDriver {
  return {
    ...codexDriver,
    createTurn: (req, cb) => {
      seen.push(req)
      return { run: async () => cb.finished({ ok: true }), stop: async () => {}, steer: () => false, setPlanMode: async () => {}, setModel: async () => {} }
    }
  }
}

async function setup() {
  const root = await tempDir('foreman-handoff-files-')
  const store = new Store(root)
  await store.load()
  vi.spyOn(store, 'save').mockImplementation(() => {})
  const dir = await makeRepo()
  const ws: Workspace = { id: 'ws', repoId: 'repo', name: 'ws', branch: 'b', baseBranch: 'main', path: dir, portBase: 50040, state: 'ready', createdAt: new Date().toISOString() }
  const workspaces = { workspace: () => ws, env: () => ({}), settingsFor: () => ({ prompts: { general: '', codeReview: '', renameBranch: '' } }), agentContext: () => '' }
  const sessions = new SessionService(store, { forAgent: () => ({}) } as never, workspaces as never, {
    changed() {}, item() {}, reset() {}, approval() {}, approvalResolved() {}, notify() {}, turnEnded() {}
  })
  const handOffs = new HandOffService(store, sessions, workspaces as never)
  const source = sessions.createSession(ws.id, { agent: 'claude', title: 'work' })
  const folder = path.join(dir, '.context', 'attachments', 'a1')
  await mkdir(folder, { recursive: true })
  const image = path.join(folder, 'shot.png')
  await writeFile(image, 'png bytes')
  const attachments: Attachment[] = [
    { name: 'shot.png', path: image, kind: 'image' },
    { name: 'gone.png', path: path.join(folder, 'gone.png'), kind: 'image' }
  ]
  await store.appendChat(source.id, { kind: 'user', id: 'u1', turnId: 't1', text: 'Why does the button look like this?', at: 'now', attachments })
  await store.appendChat(source.id, { kind: 'assistant', id: 'a1', turnId: 't1', text: 'Its padding is doubled.' })
  const open = () => store.state.sessions.filter((s) => s.workspaceId === ws.id && !s.closedAt)
  const request = (preview: HandOffPreview): HandOffRequest => {
    const task = preview.tasks.find((t) => t.turnId === preview.defaultTaskTurnId)!
    return { kind: 'second-opinion', model: { agent: 'codex', model: 'gpt-6.1-sol', fast: false }, message: preview.message, taskTurnId: task.turnId, answer: false, diff: false, expect: { task: task.hash } }
  }
  return { store, handOffs, source, image, open, request }
}

describe('carrying the task’s attachments (main)', () => {
  it('lists them in the preview, the gone one as not carried, without failing', async () => {
    const { handOffs, source } = await setup()
    const preview = await handOffs.prepare(source.id, 'second-opinion')
    expect(preview.tasks[0].files).toEqual([
      { name: 'shot.png', kind: 'image', bytes: 9 },
      { name: 'gone.png', kind: 'image', notCarried: 'missing' }
    ])
  })

  it('copies the found one into the new chat’s message and names the gone one there', async () => {
    const seen: TurnRequest[] = []
    registerDriver(fakeDriver(seen))
    const { handOffs, source, image, store, request } = await setup()
    const result = await handOffs.start(source.id, request(await handOffs.prepare(source.id, 'second-opinion')))
    if (!('session' in result)) throw new Error(`not started: ${result.stale}`)
    const first = (await store.readChat(result.session.id)).find((i): i is Extract<ChatItem, { kind: 'user' }> => i.kind === 'user')!
    const carried = first.attachments ?? []
    expect(carried.map((a) => [a.name, a.kind])).toEqual([['shot.png', 'image']])
    // A copy of its own: the source chat's file stays where it was.
    expect(carried[0].path).not.toBe(image)
    expect(await readFile(carried[0].path, 'utf8')).toBe('png bytes')
    expect(await readFile(image, 'utf8')).toBe('png bytes')
    await vi.waitFor(() => expect(seen).toHaveLength(1))
    expect(seen[0].prompt).toContain('- gone.png: the file is gone')
  })

  it('carries nothing when the task isn’t sent', async () => {
    registerDriver(fakeDriver([]))
    const { handOffs, source, store, request } = await setup()
    const preview = await handOffs.prepare(source.id, 'second-opinion')
    const result = await handOffs.start(source.id, { ...request(preview), taskTurnId: undefined, answer: true, expect: { answer: preview.answer?.hash } })
    if (!('session' in result)) throw new Error('not started')
    const first = (await store.readChat(result.session.id)).find((i): i is Extract<ChatItem, { kind: 'user' }> => i.kind === 'user')!
    expect(first.attachments ?? []).toEqual([])
  })

  it('says stale, and starts nothing, when an attachment went or changed since the preview', async () => {
    registerDriver(fakeDriver([]))
    const { handOffs, source, image, open, request } = await setup()
    const req = request(await handOffs.prepare(source.id, 'second-opinion'))
    await writeFile(image, 'different, longer bytes')
    expect(await handOffs.start(source.id, req)).toMatchObject({ stale: expect.stringContaining('attachment') })
    await rm(image)
    expect(await handOffs.start(source.id, req)).toMatchObject({ stale: expect.any(String) })
    expect(open()).toHaveLength(1)
    // A fresh preview lists it as not carried, and starting from it works.
    const again = await handOffs.prepare(source.id, 'second-opinion')
    expect(again.tasks[0].files?.map((f) => f.notCarried)).toEqual(['missing', 'missing'])
    expect('session' in (await handOffs.start(source.id, request(again)))).toBe(true)
  })
})
