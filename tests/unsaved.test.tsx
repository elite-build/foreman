// @vitest-environment jsdom
// The one question before unsaved words are left (src/renderer/src/unsaved.ts).
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { answerLeave, guardLeave, markClean, useUnsaved, type UnsavedScope } from '../src/renderer/src/unsaved'

afterEach(async () => {
  await answerLeave('keep')
  cleanup()
})

function View({ dirty, save, discard, scope = 'page' }: { dirty: boolean; save?: () => Promise<boolean>; discard?: () => void; scope?: UnsavedScope }) {
  useUnsaved('v', { scope, label: 'notes.md', dirty, save: save ?? (async () => true), discard })
  return null
}

describe('leaving unsaved words', () => {
  it('leaves at once when nothing is unsaved, or what is unsaved isn’t lost by this way out', () => {
    const leave = vi.fn()
    const view = render(<View dirty={false} />)
    guardLeave(leave)
    view.rerender(<View dirty scope="file:w1" />)
    guardLeave(leave)
    expect(leave).toHaveBeenCalledTimes(2)
    guardLeave(leave, (s) => s === 'file:w1')
    expect(leave).toHaveBeenCalledTimes(2)
  })

  it('Keep editing stays; Discard drops the words and leaves', async () => {
    const leave = vi.fn()
    const discard = vi.fn()
    render(<View dirty discard={discard} />)
    guardLeave(leave)
    expect(leave).not.toHaveBeenCalled()
    await answerLeave('keep')
    expect(leave).not.toHaveBeenCalled()
    guardLeave(leave)
    await answerLeave('discard')
    expect(discard).toHaveBeenCalledTimes(1)
    expect(leave).toHaveBeenCalledTimes(1)
  })

  it('Save leaves only once the save worked', async () => {
    const leave = vi.fn()
    const save = vi.fn(async () => false)
    render(<View dirty save={save} />)
    guardLeave(leave)
    await answerLeave('save')
    expect(leave).not.toHaveBeenCalled()
    save.mockResolvedValue(true)
    guardLeave(leave)
    await answerLeave('save')
    expect(leave).toHaveBeenCalledTimes(1)
  })

  it('doesn’t ask about a view that just saved', () => {
    const leave = vi.fn()
    render(<View dirty />)
    markClean('v')
    guardLeave(leave)
    expect(leave).toHaveBeenCalledTimes(1)
  })
})
