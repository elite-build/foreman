import { describe, expect, it } from 'vitest'
import type { IncomingMessage } from 'node:http'
import { clientKey, RateLimiter } from '../src/main/rateLimit'

describe('the rate limiter', () => {
  it('lets a key try up to the limit in a window, then says no until the window has moved on', () => {
    let now = 1_000_000
    const limiter = new RateLimiter(3, 60_000, () => now)
    expect([1, 2, 3, 4].map(() => limiter.take('a'))).toEqual([true, true, true, false])
    // Refused tries are not counted, so the window is the whole of the wait.
    now += 59_000
    expect(limiter.take('a')).toBe(false)
    now += 1_001
    expect(limiter.take('a')).toBe(true)
  })

  it('counts each key on its own', () => {
    const limiter = new RateLimiter(1, 60_000, () => 0)
    expect(limiter.take('a')).toBe(true)
    expect(limiter.take('a')).toBe(false)
    expect(limiter.take('b')).toBe(true)
  })

  it('does not grow without end when many different keys try once', () => {
    let now = 0
    const limiter = new RateLimiter(5, 1000, () => now)
    for (let i = 0; i < 2500; i++) limiter.take('k' + i)
    now += 5000
    limiter.take('fresh')
    expect((limiter as unknown as { hits: Map<string, number[]> }).hits.size).toBeLessThan(2000)
  })
})

describe('a flood of made-up keys', () => {
  it('never keeps more than the cap, forgets the oldest first, and still limits a key it kept', () => {
    const now = 0
    const limiter = new RateLimiter(2, 60_000, () => now)
    for (let i = 0; i < 5000; i++) limiter.take('k' + i)
    const hits = (limiter as unknown as { hits: Map<string, number[]> }).hits
    expect(hits.size).toBeLessThanOrEqual(2000)
    expect(hits.has('k4999')).toBe(true)
    expect(hits.has('k0')).toBe(false)
    // A key that is still kept is still limited.
    expect(limiter.take('k4999')).toBe(true)
    expect(limiter.take('k4999')).toBe(false)
  })
})

describe('who is asking', () => {
  const request = (headers: Record<string, string | string[]>, remoteAddress?: string) => ({ headers, socket: { remoteAddress } }) as unknown as IncomingMessage

  it('is the address Cloudflare saw when the request came through the tunnel, else the connection’s', () => {
    expect(clientKey(request({ 'cf-connecting-ip': '203.0.113.9' }, '127.0.0.1'))).toBe('203.0.113.9')
    expect(clientKey(request({ 'cf-connecting-ip': ['203.0.113.9', 'x'] }, '127.0.0.1'))).toBe('203.0.113.9')
    expect(clientKey(request({}, '127.0.0.1'))).toBe('127.0.0.1')
    expect(clientKey(request({ 'cf-connecting-ip': '  ' }, '10.0.0.2'))).toBe('10.0.0.2')
    expect(clientKey(request({}, undefined))).toBe('unknown')
  })

  it('cannot be made enormous by a header', () => {
    expect(clientKey(request({ 'cf-connecting-ip': 'x'.repeat(500) }, '127.0.0.1')).length).toBe(64)
  })
})
