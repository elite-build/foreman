// How many lines a Graph node's title takes in the UI font (src/shared/graphTitle.ts), for the layouts that size nodes.
import { describe, expect, it } from 'vitest'
import { graphTitleLines } from '../src/shared/graphTitle'

describe('graphTitleLines', () => {
  it('is one line for a title that fits the node, two for one that does not', () => {
    expect(graphTitleLines('Sign-in page copy', 180)).toBe(1)
    expect(graphTitleLines('Check against requirements', 180)).toBe(2)
    expect(graphTitleLines('List what changed in Atlas since 2.3', 230)).toBe(2)
    expect(graphTitleLines('Write the Atlas 2.4 launch post', 280)).toBe(1)
  })

  it('counts a CJK character wider than a letter, and takes the padding off both sides', () => {
    expect(graphTitleLines('要件と照らし合わせて確認する', 180)).toBe(2)
    expect(graphTitleLines('Admin setup guide', 160)).toBe(1)
    expect(graphTitleLines('Admin setup guide', 160, 40)).toBe(2)
  })
})
