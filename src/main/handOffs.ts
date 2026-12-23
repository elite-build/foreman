// Starting a new chat from another one: a second opinion from a different
// model, or a continuation. The dialog previews what would be sent; Start
// builds it again from the source as it is now and refuses if it differs.
import { createHash } from 'node:crypto'
import { staticCapabilities } from '../shared/agentCatalog'
import { modelInfo } from '../shared/agents'
import {
  assembleHandOff,
  byteLength,
  carriedFiles,
  CONTINUE_MESSAGE,
  continueEligibility,
  continueFollowUp,
  defaultTask,
  lastAnswer,
  LIMIT_CONTINUE_MESSAGE,
  MAX_OPEN_TABS,
  notCarriedNote,
  REVIEW_MESSAGE,
  SECOND_OPINION_MESSAGE,
  taskFingerprint,
  taskLabel,
  userTasks,
  type CarriedFile,
  type ContextSection
} from '../shared/handOff'
import { reviewInstructions } from '../shared/prompts'
import type { Attachment, ChatItem, HandedOffFrom, HandOffKind, HandOffPreview, HandOffRequest, HandOffResult, Loadout, Session } from '../shared/types'
import { workspaceDiffPatch, workspaceDiffStat, workspaceDiffText } from './diff'
import { attachFromData, attachmentSize, copyAttachment, MAX_ATTACHMENT_BYTES } from './files'
import { workspaceTarget } from './runtime'
import type { SessionService } from './sessions'
import type { Store } from './store'
import type { WorkspaceService } from './workspaces'

const toBase64 = (text: string) => Buffer.from(text).toString('base64')
const hash = (text: string) => createHash('sha1').update(text).digest('hex').slice(0, 16)

/** The source changed in a way that makes this start wrong; nothing was started. */
class StaleHandOff extends Error {}

const TITLES: Partial<Record<HandOffKind, string>> = { 'second-opinion': 'Second opinion', review: 'Code review' }

type Diff = NonNullable<HandOffPreview['diff']> & { text: string }

interface Gathered {
  items: ChatItem[]
  // `files`: the message's attachments as found now, each carried or saying why not.
  tasks: { turnId: string; text: string; hash: string; files: CarriedFile[] }[]
  answer: { id: string; turnId: string; text: string; hash: string } | null
  diff: Diff | null
}

export class HandOffService {
  // Source chat and kind → the start in progress, so a double-click starts one chat.
  private starting = new Map<string, Promise<HandOffResult>>()

  constructor(
    private store: Store,
    private sessions: SessionService,
    private workspaces: WorkspaceService,
    // Docs/agents.md 7.2: told once a chat stopped at a usage limit has gone on in the new tab (core cancels its resume).
    private hooks: { continuedAtLimit?: (sourceId: string, session: Session) => void } = {}
  ) {}

  /** The source's task, answer and diff as they are right now. */
  private async gather(sourceId: string, kind: HandOffKind): Promise<Gathered> {
    const source = this.sessions.session(sourceId)
    const ws = this.workspaces.workspace(source.workspaceId)
    const items = await this.store.readChat(sourceId)
    const found = userTasks(items)
    // Opening the dialog is the person's doing, so a sleeping sandbox wakes to look at the task's attachments.
    const target = found.some((t) => t.attachments.length) ? workspaceTarget(ws, { wake: true }) : undefined
    const tasks = await Promise.all(
      found.map(async (t) => {
        const probes = target ? await Promise.all(t.attachments.map((a) => attachmentSize(target, a.path))) : []
        const files = carriedFiles(t.attachments, probes, MAX_ATTACHMENT_BYTES)
        return { turnId: t.turnId, text: t.text, files, hash: hash(taskFingerprint(t.text, files)) }
      })
    )
    const reply = lastAnswer(items)
    const answer = reply ? { ...reply, hash: hash(reply.text) } : null
    let diff: Diff | null = null
    if (kind === 'continue') {
      // Only the stat: the next chat can read the files itself.
      const text = await workspaceDiffText(ws, undefined, true)
      if (text !== 'No changes found.') {
        const stat = await workspaceDiffStat(ws)
        diff = { text, bytes: byteLength(text), hash: hash(text), ...stat, baseRef: ws.baseBranch, stat: true }
      }
    } else {
      const patch = await workspaceDiffPatch(ws)
      if (patch.text.trim()) {
        const text = patch.cut ? `${patch.text}\n[Diff truncated at the size limit.]` : patch.text
        diff = { text, bytes: byteLength(text), hash: hash(text), files: patch.files, additions: patch.additions, deletions: patch.deletions, baseRef: patch.baseRef, stat: false }
      }
    }
    return { items, tasks, answer, diff }
  }

  private defaultModel(sourceId: string, kind: HandOffKind): Loadout {
    const source = this.sessions.session(sourceId)
    if (kind === 'continue') return { agent: source.agent, model: source.model, effort: source.effort, fast: source.fastMode }
    return this.store.state.settings.reviewModel
  }

  async prepare(sourceId: string, kind: HandOffKind): Promise<HandOffPreview> {
    const { items, tasks, answer, diff } = await this.gather(sourceId, kind)
    const eligibility = kind === 'continue' ? continueEligibility(this.sessions.session(sourceId), items) : undefined
    // Stopped at a usage limit: the unfinished message is the task, and its template's follow-up (meant for an answer) doesn't apply.
    const limit = eligibility?.ok && eligibility.limit ? eligibility.turnId : undefined
    const follow = eligibility?.ok && !limit ? continueFollowUp(items, eligibility.turnId) : null
    return {
      kind,
      sourceId,
      tasks: tasks.map((t) => ({
        turnId: t.turnId,
        label: taskLabel({ text: t.text, attachments: t.files }),
        bytes: byteLength(t.text),
        hash: t.hash,
        ...(t.files.length ? { files: t.files.map(({ name, kind, bytes, notCarried }) => ({ name, kind, ...(bytes !== undefined ? { bytes } : {}), ...(notCarried ? { notCarried } : {}) })) } : {})
      })),
      defaultTaskTurnId: (limit && tasks.find((t) => t.turnId === limit)?.turnId) || defaultTask(tasks, answer),
      answer: answer ? { bytes: byteLength(answer.text), hash: answer.hash, turnId: answer.turnId } : undefined,
      diff: diff ? { bytes: diff.bytes, hash: diff.hash, files: diff.files, additions: diff.additions, deletions: diff.deletions, baseRef: diff.baseRef, stat: diff.stat } : undefined,
      message: kind === 'review' ? REVIEW_MESSAGE : kind === 'continue' ? (limit ? LIMIT_CONTINUE_MESSAGE : (follow?.prompt ?? CONTINUE_MESSAGE)) : SECOND_OPINION_MESSAGE,
      model: follow?.model ?? this.defaultModel(sourceId, kind),
      followUp: follow ? { title: follow.title, prompt: follow.prompt, model: follow.model } : undefined,
      blocked: eligibility && !eligibility.ok ? eligibility.reason : undefined,
      ...(limit ? { stoppedAtLimit: true as const } : {})
    }
  }

  /** Start the chat. Concurrent starts of the same hand-off share one result. */
  start(sourceId: string, request: HandOffRequest): Promise<HandOffResult> {
    const key = `${sourceId}:${request.kind}`
    const running = this.starting.get(key)
    if (running) return running
    const promise = this.run(sourceId, request).finally(() => this.starting.delete(key))
    this.starting.set(key, promise)
    return promise
  }

  private async run(sourceId: string, request: HandOffRequest): Promise<HandOffResult> {
    const source = this.sessions.session(sourceId)
    const ws = this.workspaces.workspace(source.workspaceId)
    const open = this.store.state.sessions.filter((s) => s.workspaceId === ws.id && !s.closedAt).length
    if (open >= MAX_OPEN_TABS) throw new Error(`Maximum of ${MAX_OPEN_TABS} chats per workspace. Close one first.`)
    if (!request.message.trim()) throw new Error('Write a first message')

    // What was previewed has to be what is sent.
    const now = await this.gather(sourceId, request.kind)
    let atLimit = false
    if (request.kind === 'continue') {
      const eligibility = continueEligibility(source, now.items)
      if (!eligibility.ok) return { stale: `${eligibility.reason} Continue is no longer available here.` }
      atLimit = Boolean(eligibility.limit)
    }
    const sections: ContextSection[] = []
    // The task's own attachments, as previewed (the hash covers them): they go with it, and the ones that can't are named.
    let files: CarriedFile[] = []
    if (request.taskTurnId) {
      const task = now.tasks.find((t) => t.turnId === request.taskTurnId)
      if (!task || task.hash !== request.expect.task) return { stale: 'The chat changed since this preview (a message was rewound or edited, or an attachment changed).' }
      sections.push({ kind: 'task', label: 'Task', text: task.text })
      files = task.files
    }
    if (request.answer) {
      if (!now.answer || now.answer.hash !== request.expect.answer) return { stale: 'The chat’s last answer changed since this preview.' }
      const label = modelInfo(source.agent, source.model).label
      sections.push({ kind: 'answer', label: `Last answer from ${label}`, text: now.answer.text })
    }
    if (request.diff) {
      if (!now.diff || now.diff.hash !== request.expect.diff) return { stale: 'The files changed since this preview.' }
      sections.push({ kind: 'diff', label: now.diff.stat ? `Diff stat against ${now.diff.baseRef}` : `Diff against ${now.diff.baseRef}`, text: now.diff.text })
    }

    // Where the new chat came from, kept on it: the source, the turn it was taken after, the sections and their hashes.
    const afterTurn = (request.answer ? now.answer?.turnId : undefined) ?? request.taskTurnId
    const handedOffFrom: HandedOffFrom = {
      sessionId: sourceId,
      kind: request.kind,
      ...(afterTurn ? { turnId: afterTurn } : {}),
      sections: sections.map((s) => s.kind),
      hashes: { ...(request.taskTurnId ? { task: request.expect.task } : {}), ...(request.answer ? { answer: request.expect.answer } : {}), ...(request.diff ? { diff: request.expect.diff } : {}) },
      at: new Date().toISOString()
    }
    const assembled = assembleHandOff(request.message, sections)
    const attachments: Attachment[] = []
    // Copied first: one that went missing since the look above makes the start stale before anything else is written.
    for (const file of files) {
      if (file.notCarried) continue
      try {
        attachments.push(await copyAttachment(workspaceTarget(ws, { wake: true }), file))
      } catch {
        return { stale: `The task’s attachment “${file.name}” changed since this preview.` }
      }
    }
    if (request.kind === 'review') {
      const prompts = this.workspaces.settingsFor(ws.repoId).prompts
      const instructions = reviewInstructions({ base: ws.baseBranch, customPrompt: prompts.codeReview, hasDiffTool: staticCapabilities(request.model.agent)?.features.diffTool === true })
      attachments.push(await attachFromData(workspaceTarget(ws, { wake: true }), 'Review request.md', toBase64(instructions)))
    }
    // A cloud workspace's go into its sandbox.
    for (const file of assembled.attachments) attachments.push(await attachFromData(workspaceTarget(ws, { wake: true }), file.name, toBase64(file.content)))

    try {
      const session = await this.sessions.handOff(sourceId, {
        model: request.model,
        text: assembled.text + notCarriedNote(files),
        attachments,
        title: request.kind === 'continue' ? (source.title ? `${source.title} (continued)` : 'Continued chat') : TITLES[request.kind],
        // #16: enforced by the session (refused for an agent that can't enforce it).
        readOnly: request.readOnly || undefined,
        prepare: (target) => {
          target.handedOffFrom = handedOffFrom
        },
        // The last look, right before the tab is created: the attachments above took a moment.
        guard: async () => {
          if (request.kind !== 'continue') return
          const eligibility = continueEligibility(source, await this.store.readChat(sourceId))
          if (!eligibility.ok) throw new StaleHandOff(`${eligibility.reason} Continue is no longer available here.`)
        }
      })
      if (atLimit) this.hooks.continuedAtLimit?.(sourceId, session)
      return { session }
    } catch (err) {
      if (err instanceof StaleHandOff) return { stale: err.message }
      throw err
    }
  }
}
