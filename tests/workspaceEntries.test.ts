// The Files tab's New file, New folder and Rename (src/main/files.ts): inside the workspace, never over something there.
import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createWorkspaceEntry, renameWorkspaceEntry } from '../src/main/files'
import { tempDir } from './helpers'

describe('files made and renamed in a workspace', () => {
  it('makes an empty file or a folder, and never over one that exists', async () => {
    const dir = await tempDir()
    await createWorkspaceEntry(dir, 'src/new.ts', 'file')
    expect(await readFile(path.join(dir, 'src', 'new.ts'), 'utf8')).toBe('')
    await createWorkspaceEntry(dir, 'docs', 'folder')
    expect(existsSync(path.join(dir, 'docs'))).toBe(true)
    await writeFile(path.join(dir, 'src', 'new.ts'), 'kept')
    await expect(createWorkspaceEntry(dir, 'src/new.ts', 'file')).rejects.toThrow('already exists')
    expect(await readFile(path.join(dir, 'src', 'new.ts'), 'utf8')).toBe('kept')
  })

  it('renames, but not onto another file, and not from or to outside the workspace', async () => {
    const dir = await tempDir()
    await writeFile(path.join(dir, 'a.txt'), 'a')
    await writeFile(path.join(dir, 'b.txt'), 'b')
    await expect(renameWorkspaceEntry(dir, 'a.txt', 'b.txt')).rejects.toThrow('already exists')
    expect(await readFile(path.join(dir, 'b.txt'), 'utf8')).toBe('b')
    await expect(renameWorkspaceEntry(dir, 'a.txt', '../a.txt')).rejects.toThrow()
    await expect(createWorkspaceEntry(dir, '../c.txt', 'file')).rejects.toThrow()
    await expect(renameWorkspaceEntry(dir, '.', 'x')).rejects.toThrow()
    await renameWorkspaceEntry(dir, 'a.txt', 'c.txt')
    expect(existsSync(path.join(dir, 'a.txt'))).toBe(false)
    expect(await readFile(path.join(dir, 'c.txt'), 'utf8')).toBe('a')
  })
})
