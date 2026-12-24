// What the three runners (docker, wsl, host) share: the output tail a run keeps, and how a stream is read to its end.
import type { Readable } from 'node:stream'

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

