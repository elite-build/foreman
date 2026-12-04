import { describe, expect, it } from 'vitest'
import { agreeProtocol, outdatedSide } from '../src/shared/protocol'

describe('the protocol two sides talk in', () => {
  it('is the highest both speak', () => {
    expect(agreeProtocol({ min: 1, max: 3 }, { min: 2, max: 5 })).toBe(3)
    expect(agreeProtocol({ min: 2, max: 4 }, { min: 1, max: 2 })).toBe(2)
    expect(agreeProtocol({ min: 1, max: 1 }, { min: 1, max: 1 })).toBe(1)
  })

  it('is none when the ranges don’t meet, and the side behind is the one to update', () => {
    expect(agreeProtocol({ min: 1, max: 2 }, { min: 3, max: 4 })).toBeNull()
    expect(outdatedSide({ min: 1, max: 2 }, { min: 3, max: 4 })).toBe('server')
    expect(agreeProtocol({ min: 3, max: 4 }, { min: 1, max: 2 })).toBeNull()
    expect(outdatedSide({ min: 3, max: 4 }, { min: 1, max: 2 })).toBe('client')
  })
})
