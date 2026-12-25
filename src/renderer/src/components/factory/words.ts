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

/** A line held back by a gate (queued or running, with something to do about it) waits on the person like one at an approval. */
export function shownStatus(row: { status: LineStatus; needsYou?: string }): LineStatus {
  return row.needsYou && (row.status === 'queued' || row.status === 'running') ? 'waiting' : row.status
}
