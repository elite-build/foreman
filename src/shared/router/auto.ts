// Auto (docs/router.md, section 20): the model a new chat starts on when the person picks "Auto" in the New workspace
// dialog. Pure: everything it needs comes in as arguments, so it needs no Electron and no clock.
//
// The rule rests on SWE-bench's public results for the Claude models run the same way on the same tasks: a faster model
// first and Opus when the tests fail solved more than Opus alone for about half the money, but only because every miss
// was caught. So Haiku is chosen only where a check would catch a miss, and everything uncertain goes to Opus.
import type { EffortLevel, Loadout } from '../agents'

/** Why Auto chose what it did; the chat's line about it is rendered from this, in the person's language. */
export type AutoReason =
  // Haiku:
  | 'checks-cover'
  // Opus, in the order they are tried:
  | 'not-plain'
  | 'risk'
  | 'looks'
  | 'unsure'
  | 'no-checks'
  | 'checks-unapproved'
  | 'no-haiku'

export type AutoPick = 'haiku' | 'opus'

export interface AutoInput {
  /** The first message, as typed. */
  prompt: string
  /** A plain message in a local workspace: no attachments, no issue or pull request link, not a cloud workspace. */
  plain: boolean
  /** The repository has checks configured. */
  hasChecks: boolean
  /** Every configured check's command has been approved to run here (a command nobody approved can't run on its own). */
  checksApproved: boolean
  /** The account offers Haiku. */
  haikuOffered: boolean
}

export interface AutoDecision {
  pick: AutoPick
  reason: AutoReason
}

// Words only; English. A message in another language matches none of them, which is the safe direction: it is not
// "mechanical", so it goes to Opus.
/** A request that names a mechanical change a check can judge. */
const MECHANICAL = /\b(fix(?:es|ed|ing)?|bug|typos?|rename|renaming|failing tests?|type ?errors?|lint(?:ing)?|bump|unused|dead code|null check|off[- ]by[- ]one|crash(?:es|ing)?|regression|add(?:ing)? (?:a |some )?(?:unit |regression )?tests?)\b/i
/** A request judged by how it looks, or one with no checkable end. */
const LOOKS = /\b(design|redesign|look|looks|style|styling|layout|ui|ux|mock(?:s|up|ups)?|sidebar|polish|pretty|prettier|animat\w*|colou?rs?|fonts?|spacing|visual\w*|improve|improving|better|nicer|clean ?up|rethink|explore|brainstorm|plan|investigate|research|why)\b/i
/** A request that touches something Auto doesn't gamble on. */
const RISK = /\b(migrat\w*|schema|database|db|sqlite|auth\w*|log ?in|sign[- ]?in|password|secrets?|tokens?|credentials?|api keys?|payments?|billing|security|encrypt\w*|permissions?|drop table|production|ipc|preload)\b/i

/** Haiku 5.5 when a check would catch a miss, Opus 5.5 for everything else. */
export function decideAuto(input: AutoInput): AutoDecision {
  const opus = (reason: AutoReason): AutoDecision => ({ pick: 'opus', reason })
  if (!input.plain || !input.prompt.trim()) return opus('not-plain')
  if (RISK.test(input.prompt)) return opus('risk')
  if (LOOKS.test(input.prompt)) return opus('looks')
  if (!MECHANICAL.test(input.prompt)) return opus('unsure')
  if (!input.hasChecks) return opus('no-checks')
  if (!input.checksApproved) return opus('checks-unapproved')
  if (!input.haikuOffered) return opus('no-haiku')
  return { pick: 'haiku', reason: 'checks-cover' }
}

type Offered = readonly { id: string; efforts: readonly EffortLevel[]; defaultEffort?: EffortLevel }[]

/** Auto's effort for both models: medium, which is each model's own default. */
const AUTO_EFFORT: EffortLevel = 'medium'

/** The Claude model for a pick, from the models this sign-in offers (never a hand-typed id); undefined when not offered. */
export function autoLoadout(models: Offered, pick: AutoPick): Loadout | undefined {
  const model = models.find((m) => m.id.toLowerCase().includes(pick))
  if (!model) return undefined
  return { agent: 'claude', model: model.id, effort: model.efforts.includes(AUTO_EFFORT) ? AUTO_EFFORT : model.defaultEffort, fast: false }
}

/** What Auto does when a Haiku chat's checks fail: its state, kept on the chat so a restart or a repeated turn end can't act twice. */
export type AutoTakeover = 'watching' | 'took-over' | 'not-needed' | 'skipped'
