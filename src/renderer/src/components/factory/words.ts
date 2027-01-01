// How the factory's states read: each is a shape (Status), a tone and a word (docs/research/software-factory-impl-2.md §5.2).
// Needs-you is warn, paused off, blocked error, done ok, running info. The words go through the locales.
import type { PlainKey } from '../../../../shared/i18n'
import type { LineStatus } from '../../../../shared/factory'
import type { StatusTone } from '../../ui'

export const STATUS_TONE: Record<LineStatus, StatusTone> = { queued: 'off', running: 'info', waiting: 'warn', paused: 'off', blocked: 'error', stopped: 'error', done: 'ok' }

export const STATUS_WORD: Record<LineStatus, PlainKey> = {
  queued: 'factory.status.queued',
  running: 'factory.status.running',
  waiting: 'factory.status.waiting',
  paused: 'factory.status.paused',
  blocked: 'factory.status.blocked',
  stopped: 'factory.status.stopped',
  done: 'factory.status.done'
}

export const STATION_WORD: Record<string, PlainKey> = {
  shape: 'factory.station.shape',
  approve: 'factory.station.approve',
  setup: 'factory.station.setup',
  copy: 'factory.station.copy',
  profile: 'factory.station.profile',
  confirm: 'factory.station.confirm',
  baseline: 'factory.station.baseline',
  request: 'factory.station.request',
  spec: 'factory.station.spec',
  tests: 'factory.station.tests',
  build: 'factory.station.build',
  verify: 'factory.station.verify',
  review: 'factory.station.review',
  'pull-request': 'factory.station.pullRequest'
}

// What the factory asks of a person is written for the command line. Where the sentence is how to do it in a terminal, the
// screen says how to do it here; why something is blocked or paused stays as it was recorded.
const ASKS: [command: string, key: PlainKey][] = [
  ['`foreman factory approve', 'factory.ask.approve'],
  ['`foreman factory publish', 'factory.ask.publish'],
  ['`foreman factory resume', 'factory.ask.resume'],
  ['`foreman factory doctor', 'factory.ask.check'],
  ['`foreman factory unhalt', 'factory.ask.halted'],
  ['`foreman factory key', 'factory.ask.key']
]

export function askWords(t: (key: PlainKey) => string, sentence: string, unanswered = false): string {
  if (unanswered) return t('factory.ask.answer')
  const found = ASKS.find(([command]) => sentence.includes(command))
  return found ? t(found[1]) : sentence
}

/** A line held back by a gate (queued or running, with something to do about it) waits on the person like one at an approval. */
export function shownStatus(row: { status: LineStatus; needsYou?: string }): LineStatus {
  return row.needsYou && (row.status === 'queued' || row.status === 'running') ? 'waiting' : row.status
}
