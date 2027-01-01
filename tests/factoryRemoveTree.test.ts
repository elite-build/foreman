// Removing the factory's folders on Windows, where an antivirus scan or a git process letting go of a pack holds a file for
// a moment and the delete fails with EPERM: it is tried again, and a scratch folder that still can't go never fails the step.
import { describe, expect, it, vi } from 'vitest'

const rm = vi.fn()
vi.mock('node:fs/promises', async (real) => ({ ...(await real<typeof import('node:fs/promises')>()), rm: (...args: unknown[]) => rm(...args) }))

const { removeScratch, removeTree } = await import('../src/main/factoryStations/fsSafe')

const held = () => Object.assign(new Error("EPERM, Permission denied: 'C:\\Temp\\foreman-factory-export-x'"), { code: 'EPERM' })

describe('removing the factory’s folders', () => {
  it('asks for retries, so a file held for a moment doesn’t fail the delete', async () => {
    rm.mockReset().mockResolvedValue(undefined)
    await removeTree('/scratch/x')
    expect(rm).toHaveBeenCalledWith('/scratch/x', expect.objectContaining({ recursive: true, force: true, maxRetries: expect.any(Number) }))
    expect(rm.mock.calls[0][1].maxRetries).toBeGreaterThan(0)
  })

  it('still fails a removal the step depends on', async () => {
    rm.mockReset().mockRejectedValue(held())
    await expect(removeTree('/scratch/x')).rejects.toThrow(/EPERM/)
  })

  it('leaves a scratch folder that still can’t go for the temp sweep, without failing the step', async () => {
    rm.mockReset().mockRejectedValue(held())
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await expect(removeScratch('/scratch/x')).resolves.toBeUndefined()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('/scratch/x'))
    warn.mockRestore()
  })
})
