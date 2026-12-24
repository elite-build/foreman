// What the three runners (docker, wsl, host) share: the output tail a run keeps, and how a stream is read to its end.
import type { Readable, Writable } from 'node:stream'

export const DEFAULT_OUTPUT_BYTES = 1024 * 1024
// How long to wait for the output streams to end once the process has exited.
export const STREAM_END_MS = 2000

export const short = (id: string): string => id.replace(/[^a-z0-9]/gi, '').toLowerCase().slice(0, 8) || 'app'
export const label = (v: string): string => v.replace(/[\r\n\0]/g, ' ').slice(0, 120)

/** The last `max` bytes of a stream, with a note on top when the start was dropped. */
export class Tail {
  private chunks: Buffer[] = []
  private size = 0
  private dropped = false
  constructor(private readonly max: number) {}

  push(chunk: Buffer): void {
    this.chunks.push(chunk)
    this.size += chunk.length
    // Compacted at twice the limit, so a long stream isn't re-copied on every chunk.
    if (this.size > this.max * 2) this.compact()
  }

  private compact(): void {
    const all = Buffer.concat(this.chunks)
    if (all.length > this.max) this.dropped = true
    this.chunks = [all.subarray(Math.max(0, all.length - this.max))]
    this.size = this.chunks[0].length
  }

  text(): string {
    this.compact()
    const body = this.chunks[0].toString('utf8')
    return this.dropped ? `[earlier output dropped]\n${body}` : body
  }
}

export function collect(stream: Readable, tail: Tail): Promise<void> {
  return new Promise((resolve) => {
    stream.on('data', (c: Buffer | string) => tail.push(Buffer.isBuffer(c) ? c : Buffer.from(c)))
    stream.once('end', resolve)
    stream.once('close', resolve)
    stream.once('error', () => resolve())
  })
}


/** A child process of a runner that is not a container (host, wsl): its streams are kept as tails. */
export interface RunChild {
  pid?: number
  stdin: Writable
  stdout: Readable
  stderr: Readable
  exited: Promise<number>
  kill(): void
}
export interface Started {
  child: RunChild
  out: Tail
  err: Tail
  ended: Promise<unknown>
}

/** Sends stdin and starts keeping the child's output (the last `max` bytes of each stream). */
export function attach(child: RunChild, o: { stdin?: string; max: number }): Started {
  const out = new Tail(o.max)
  const err = new Tail(o.max)
  const ended = Promise.all([collect(child.stdout, out), collect(child.stderr, err)])
  child.stdin.on('error', () => undefined)
  child.stdin.end(o.stdin ?? '')
  return { child, out, err, ended }
}

/**
 * Waits for `main` to exit with the run's timeout and abort calling `kill` (which must end every process the run started), and
 * answers as the docker runner does: a null code for a timeout or an abort, and the output tail once the streams have ended.
 */
export async function supervise(main: Started, kill: () => void, r: { timeoutMs: number; signal: AbortSignal }): Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean; aborted: boolean }> {
  let timedOut = false
  let aborted = false
  let killed = false
  const once = (): void => {
    if (killed) return
    killed = true
    kill()
  }
  const timer = setTimeout(() => {
    timedOut = true
    once()
  }, r.timeoutMs)
  const onAbort = (): void => {
    aborted = true
    once()
  }
  r.signal.addEventListener('abort', onAbort, { once: true })
  if (r.signal.aborted) onAbort()
  let code: number
  try {
    code = await main.child.exited
  } finally {
    clearTimeout(timer)
    r.signal.removeEventListener('abort', onAbort)
  }
  await Promise.race([main.ended, new Promise<void>((resolve) => setTimeout(resolve, STREAM_END_MS).unref?.())])
  return { code: timedOut || aborted ? null : code, stdout: main.out.text(), stderr: main.err.text(), timedOut, aborted }
}
