// Auto (docs/router.md, section 20): what happens to a chat that started on "Auto" in the New workspace dialog.
//
//  1. At the first message, `decide` picks Haiku 5.5 or Opus 5.5 (shared/router/auto.ts) and `announce` says so in the chat.
//  2. After a Haiku chat's first turn, `turnEnded` runs the repository's checks. If they fail, the files go back to where
//     the task started, the chat moves to Opus, and the original message is sent again with a note of what failed.
//
// The takeover rewinds the person's files and chat, so it is narrow on purpose: it acts only on the first turn of the chat,
// only if that turn completed, only if nothing has been sent or queued since (checked again just before the rewind), only
// once (its state is saved on the chat before anything is touched), and only with checks the person has approved to run.
// Haiku's own end state stays saved as that turn's end checkpoint, so its attempt isn't lost.
import { modelInfo, type Loadout, type ModelInfo } from '../shared/agents'
import type { TFunction } from '../shared/i18n'
import { autoLoadout, decideAuto, type AutoPick, type AutoTakeover } from '../shared/router/auto'
import type { ChatItem, Session, TurnOutcome } from '../shared/types'

export type AutoChecksRun = { kind: 'passed' } | { kind: 'failed'; names: string[] } | { kind: 'unavailable' }

export interface AutoStartDeps {
  session(id: string): Session | undefined
  /** The Claude models this sign-in offers. */
  models(): readonly ModelInfo[]
  /** The repository's configured checks, and how many of them have never been approved to run here. */
  checks(workspaceId: string): { configured: number; unapproved: number }
  /** Runs the repository's checks, waiting if a run is already going; `wanted` turns false when the takeover is off. */
  runChecks(workspaceId: string, wanted: () => boolean): Promise<AutoChecksRun>
  readChat(sessionId: string): Promise<ChatItem[]>
  /** Roll the files and the conversation back to just before the message of this turn. */
  restore(sessionId: string, turnId: string): Promise<void>
  setModel(sessionId: string, loadout: Loadout): Promise<void>
  send(sessionId: string, text: string): Promise<unknown>
  /** A line of Foreman's own in the chat. */
  notice(sessionId: string, text: string): void
  t(): TFunction
  save(): void
  changed(): void
}

export interface AutoDecisionResult {
  loadout: Loadout
  auto: NonNullable<Session['auto']>
}

/** What the agent is told when it gets the task again: English, like every prompt Foreman writes for an agent. */
function retryNote(names: string[]): string {
  return `A first attempt on a faster model was rolled back because these checks failed: ${names.join(', ')}. Start again from the request above; the checks will judge the result.`
}

function userMessages(items: ChatItem[]): Extract<ChatItem, { kind: 'user' }>[] {
  return items.filter((i): i is Extract<ChatItem, { kind: 'user' }> => i.kind === 'user' && !i.steered)
}

export class AutoStart {
  constructor(private deps: AutoStartDeps) {}

  private label(pick: AutoPick): string {
    const loadout = autoLoadout(this.deps.models(), pick)
    return loadout ? modelInfo('claude', loadout.model).label : pick === 'haiku' ? 'Haiku' : 'Opus'
  }

  /**
   * The model for a new chat's first message. Undefined when this sign-in doesn't offer Opus: the chat then starts as it
   * would have without Auto. `plain` is false for anything Auto doesn't gamble on (attachments, an issue link, a cloud
   * workspace, no message at all).
   */
  decide(workspaceId: string, prompt: string, plain: boolean): AutoDecisionResult | undefined {
    const models = this.deps.models()
    const opus = autoLoadout(models, 'opus')
    if (!opus) return undefined
    const haiku = autoLoadout(models, 'haiku')
    const checks = this.deps.checks(workspaceId)
    const decision = decideAuto({ prompt, plain, hasChecks: checks.configured > 0, checksApproved: checks.unapproved === 0, haikuOffered: Boolean(haiku) })
    if (decision.pick === 'haiku' && haiku) return { loadout: haiku, auto: { pick: 'haiku', reason: decision.reason, takeover: 'watching' } }
    return { loadout: opus, auto: { pick: 'opus', reason: decision.reason } }
  }

  /** The chat's line about the choice, in the person's language. */
  announce(sessionId: string, result: AutoDecisionResult): void {
    const t = this.deps.t()
    const model = this.label(result.auto.pick)
    const haiku = this.label('haiku')
    const text = (() => {
      switch (result.auto.reason) {
        case 'checks-cover':
          return t('autoStart.haiku', { model, opus: this.label('opus') })
        case 'not-plain':
          return t('autoStart.opus.notPlain', { model })
        case 'risk':
          return t('autoStart.opus.risk', { model })
        case 'looks':
          return t('autoStart.opus.looks', { model })
        case 'unsure':
          return t('autoStart.opus.unsure', { model })
        case 'no-checks':
          return t('autoStart.opus.noChecks', { model })
        case 'checks-unapproved':
          return t('autoStart.opus.checksUnapproved', { model })
        case 'no-haiku':
          return t('autoStart.opus.noHaiku', { model, haiku })
      }
    })()
    this.deps.notice(sessionId, text)
  }

  private watching(sessionId: string): boolean {
    return this.deps.session(sessionId)?.auto?.takeover === 'watching'
  }

  private settle(sessionId: string, state: AutoTakeover): void {
    const session = this.deps.session(sessionId)
    if (!session?.auto) return
    session.auto = { ...session.auto, takeover: state }
    this.deps.save()
    this.deps.changed()
  }

  /** Nothing has been said since the first message: one message of the person's, none queued, no turn running. */
  private untouched(session: Session, items: ChatItem[], turnId: string): Extract<ChatItem, { kind: 'user' }> | undefined {
    const users = userMessages(items)
    const first = users[0]
    if (users.length !== 1 || !first || first.turnId !== turnId || session.queue.length > 0 || session.status === 'running') return undefined
    return first
  }

  /** A turn of this chat ended. Only the first turn of a Haiku chat that Auto started is ever judged. */
  async turnEnded(sessionId: string, outcome: TurnOutcome): Promise<void> {
    const session = this.deps.session(sessionId)
    if (!session || session.auto?.pick !== 'haiku' || session.auto.takeover !== 'watching') return
    const turnId = session.lastTurn?.turnId
    // A turn that was stopped, cut or failed hands the chat back to the person: nothing is taken over.
    if (outcome !== 'completed' || !turnId) return this.settle(sessionId, 'skipped')
    const first = this.untouched(session, await this.deps.readChat(sessionId), turnId)
    // No checkpoint before the message (a folder that isn't a repository): there is nothing to roll back to.
    if (!first?.checkpoint) return this.settle(sessionId, 'skipped')

    const result = await this.deps.runChecks(session.workspaceId, () => this.watching(sessionId))
    if (!this.watching(sessionId)) return
    if (result.kind === 'unavailable') return this.settle(sessionId, 'skipped')
    if (result.kind === 'passed') return this.settle(sessionId, 'not-needed')

    // The checks took a while: look again before touching anything.
    const live = this.deps.session(sessionId)
    const still = live ? this.untouched(live, await this.deps.readChat(sessionId), turnId) : undefined
    if (!still) return this.settle(sessionId, 'skipped')

    // Saved before the rewind, so a restart or a second turn end can never take over twice.
    this.settle(sessionId, 'took-over')
    const opus = autoLoadout(this.deps.models(), 'opus')
    const t = this.deps.t()
    const names = { from: this.label('haiku'), to: this.label('opus') }
    if (!opus) return this.deps.notice(sessionId, t('autoStart.takeoverUnavailable', names))
    try {
      await this.deps.restore(sessionId, turnId)
    } catch {
      return this.deps.notice(sessionId, t('autoStart.takeoverUnavailable', names))
    }
    await this.deps.setModel(sessionId, opus).catch(() => undefined)
    this.deps.notice(sessionId, t('autoStart.takeover', { ...names, checks: result.names.join(', ') }))
    await this.deps.send(sessionId, `${still.text}\n\n${retryNote(result.names)}`)
  }
}
