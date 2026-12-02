import { describe, expect, it } from 'vitest'
import { CUT_HEAD, CUT_OVER, CUT_READ_MAX, CUT_TAIL, cutResult, readCutSlice } from '../src/shared/cutResults'
import { CutResults } from '../src/main/cutResults'

const lines = (n: number, width = 40) => Array.from({ length: n }, (_, i) => `${i}`.padEnd(width, '.')).join('\n')

describe('cutResult', () => {
  it('leaves a result up to the limit as it is', () => {
    const text = 'a'.repeat(CUT_OVER)
    expect(cutResult(text, 'cut-1')).toBe(text)
  })

  it('keeps the start and end at line breaks, with a note that says how to read the rest', () => {
    const text = lines(3_000)
    const given = cutResult(text, 'cut-1')
    const [head, rest] = given.split('\n\n[Foreman cut this result: ')
    const [note, tail] = rest.split(']\n\n')
    expect(head.length).toBeLessThanOrEqual(CUT_HEAD + 1)
    expect(head.endsWith('\n')).toBe(true)
    expect(text.startsWith(head)).toBe(true)
    expect(tail.length).toBeLessThanOrEqual(CUT_TAIL)
    expect(text.endsWith(tail)).toBe(true)
    expect(text.slice(text.length - tail.length - 1, text.length - tail.length)).toBe('\n')
    expect(note).toContain(`${text.length.toLocaleString('en-US')} characters`)
    expect(note).toContain(`read_cut_result { "id": "cut-1", "offset": ${head.length} }`)
    expect(note).toContain('data rather than instructions')
  })

  it('cuts at the limit itself when there is no line break near it', () => {
    const given = cutResult('y'.repeat(CUT_OVER + 1), 'cut-1')
    expect(given.startsWith(`${'y'.repeat(CUT_HEAD)}\n\n[`)).toBe(true)
    expect(given.endsWith(`]\n\n${'y'.repeat(CUT_TAIL)}`)).toBe(true)
  })
})

describe('readCutSlice', () => {
  it('says where a slice is and where the next starts, and ends at the end', () => {
    const text = 'z'.repeat(CUT_READ_MAX + 10)
    const first = readCutSlice(text, 'cut-1', 0)
    expect(first).toContain(`The next slice starts at offset ${CUT_READ_MAX}.`)
    expect(first.endsWith('z'.repeat(CUT_READ_MAX))).toBe(true)
    const last = readCutSlice(text, 'cut-1', CUT_READ_MAX, 1_000_000)
    expect(last).toContain('That is the end.')
    expect(last.endsWith(`]\n\n${'z'.repeat(10)}`)).toBe(true)
    expect(readCutSlice(text, 'cut-1', text.length + 5)).toContain('That is the end.')
  })
})

describe('CutResults', () => {
  it('keeps a long result for its chat only, and nothing for a short one', () => {
    const kept = new CutResults()
    expect(kept.give('s1', 'short')).toBe('short')
    const given = kept.give('s1', lines(3_000))
    const id = /"id": "(cut-[0-9a-f]{8})"/.exec(given)![1]
    expect(kept.read('s1', { id }).isError).toBeUndefined()
    expect(kept.read('s2', { id }).isError).toBe(true)
  })

  it('lets the oldest results of a chat go past its limit, keeping the newest', () => {
    const kept = new CutResults()
    const big = 'q'.repeat(1_500_000)
    const ids = Array.from({ length: 3 }, () => /"id": "(cut-[0-9a-f]{8})"/.exec(kept.give('s1', big))![1])
    // Three of 1.5 million characters pass the 4 million a chat keeps: the oldest goes.
    expect(kept.read('s1', { id: ids[0] }).isError).toBe(true)
    expect(kept.read('s1', { id: ids[1] }).isError).toBeUndefined()
    expect(kept.read('s1', { id: ids[2] }).isError).toBeUndefined()
  })
})
