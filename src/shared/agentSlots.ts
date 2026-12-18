// "Maximum agents running at once" and "Stop waiting for background tasks" (Settings → Advanced): their bounds,
// the choices the window offers, and the check the app and the command line share. 0 means no limit / never.

export const MAX_RUNNING_AGENTS = 64
export const MAX_BACKGROUND_WAIT_MINUTES = 24 * 60

export const RUNNING_AGENT_CHOICES: readonly number[] = [0, 1, 2, 3, 4, 5, 6, 8, 10, 12, 16]
export const BACKGROUND_WAIT_CHOICES: readonly number[] = [0, 5, 10, 15, 30, 60, 120]

// "Compact idle chats" (Settings → Agents & models → Claude Code): the context size over which a chat is compacted while it sits idle
// (docs/agents.md 3). 0 is off, the default.
export const MAX_IDLE_COMPACT_TOKENS = 10_000_000
export const IDLE_COMPACT_CHOICES: readonly number[] = [0, 50_000, 100_000, 150_000, 250_000, 500_000]

// "Compact long chats" (Settings → Agents & models → Claude Code): the auto-compact window a Claude chat is given, in tokens
// (Claude Code's `autoCompactWindow`; it compacts a little below it, and caps it at the model's own window, so it lowers
// where a 1M-context chat compacts and leaves a 200k model as it was). 0 leaves it to Claude Code (docs/agents.md 3).
export const MIN_COMPACT_WINDOW_TOKENS = 100_000
export const MAX_COMPACT_WINDOW_TOKENS = 1_000_000
export const DEFAULT_COMPACT_WINDOW_TOKENS = 400_000
export const COMPACT_WINDOW_CHOICES: readonly number[] = [0, 200_000, 300_000, 400_000, 500_000, 700_000]

/** 0 (Claude Code decides), or a whole number of tokens Claude Code accepts as a window. */
export function isCompactWindow(value: unknown): value is number {
  return value === 0 || (Number.isInteger(value) && (value as number) >= MIN_COMPACT_WINDOW_TOKENS && (value as number) <= MAX_COMPACT_WINDOW_TOKENS)
}

/** A whole number from 0 to `max`. */
export function isSlotSetting(value: unknown, max: number): value is number {
  return Number.isInteger(value) && (value as number) >= 0 && (value as number) <= max
}

/** The window's choices, with a value set elsewhere (the command line) kept in its place. */
export function choicesWith(choices: readonly number[], value: number): number[] {
  return choices.includes(value) ? [...choices] : [...choices, value].sort((a, b) => a - b)
}
