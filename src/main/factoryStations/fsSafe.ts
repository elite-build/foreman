// Writing into a folder that came out of git: nothing on the way to the file, and not the file, may be a link. A candidate
// commit is the agent's, so it can hold `acceptance/orders/1` as a link to a folder outside the scratch copy, and a plain
// write would then land there.
import { lstat, mkdir, readdir, rm, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'

/**
 * Removes a folder or file, trying again for a few seconds when it is held: on Windows an antivirus scan or a git process
 * that is still letting go of a freshly written pack makes the delete fail with EPERM or EBUSY for a moment.
 */
export async function removeTree(p: string): Promise<void> {
  await rm(p, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
}

/** Removes a scratch folder of the factory's own; when it still can't be removed it is left for the temp sweep, never failing the step. */
export async function removeScratch(p: string): Promise<void> {
  await removeTree(p).catch((e: unknown) => console.warn(`Factory: left ${p} for the temp sweep (${e instanceof Error ? e.message : String(e)})`))
}

/** A path that goes through a link, or is not what it should be. */
export class UnsafePath extends Error {}

const missing = (e: unknown): boolean => (e as NodeJS.ErrnoException).code === 'ENOENT'

/** Walks `rel` below `root`: every folder on the way must be a real folder (made when `make`), and the file a plain one or absent. */
async function walk(root: string, rel: string, make: boolean): Promise<{ file: string; exists: boolean }> {
  const parts = rel.split('/').filter(Boolean)
  if (parts.length === 0 || parts.some((p) => p === '..' || p === '.')) throw new UnsafePath(`${rel} is not a path inside the folder.`)
  let at = root
  for (let i = 0; i < parts.length - 1; i++) {
    at = path.join(at, parts[i])
    try {
      const st = await lstat(at)
      if (st.isSymbolicLink() || !st.isDirectory()) throw new UnsafePath(`${path.relative(root, at).split(path.sep).join('/')} is a link or not a folder`)
    } catch (e) {
      if (!missing(e)) throw e
      // Nothing below a missing folder can be a link yet.
      if (!make) return { file: path.join(at, ...parts.slice(i + 1)), exists: false }
      await mkdir(at)
    }
  }
  const file = path.join(at, parts[parts.length - 1])
  try {
    const st = await lstat(file)
    if (!st.isFile()) throw new UnsafePath(`${rel} is a link or not a plain file`)
    return { file, exists: true }
  } catch (e) {
    if (!missing(e)) throw e
    return { file, exists: false }
  }
}

/** Throws (UnsafePath) when `writeInside(root, rel, …)` would: so a station can refuse a folder before it runs anything in it. */
export async function checkInside(root: string, rel: string): Promise<void> {
  await walk(root, rel, false)
}

/** Writes `text` at `rel` below `root`, making folders as needed. Throws when any part of the path is a link or not a folder. */
export async function writeInside(root: string, rel: string, text: string | Uint8Array): Promise<void> {
  const { file, exists } = await walk(root, rel, true)
  // A variation replacing a visible test of the same name is the point, so an existing plain file is replaced: removed first,
  // then made new (`wx`), so a hard link put there by something that ran in the folder is never written through.
  if (exists) await unlink(file)
  await writeFile(file, text, { flag: 'wx' })
}

/** Every plain file below `rel` (relative to `root`, forward slashes), never following a link: a link, or anything else, throws. */
export async function filesInside(root: string, rel: string): Promise<string[]> {
  const out: string[] = []
  const walkDir = async (at: string): Promise<void> => {
    let entries
    try {
      entries = await readdir(path.join(root, ...at.split('/')), { withFileTypes: true })
    } catch (e) {
      if (missing(e)) return
      throw e
    }
    for (const d of entries) {
      const p = `${at}/${d.name}`
      if (d.isDirectory()) await walkDir(p)
      else if (d.isFile()) out.push(p)
      else throw new UnsafePath(`${p} is a link or not a plain file`)
    }
  }
  // The folder itself is checked too: `readdir` would follow it were it a link.
  await walk(root, `${rel}/x`, false)
  try {
    const st = await lstat(path.join(root, ...rel.split('/')))
    if (st.isSymbolicLink() || !st.isDirectory()) throw new UnsafePath(`${rel} is a link or not a folder`)
  } catch (e) {
    if (missing(e)) return out
    throw e
  }
  await walkDir(rel)
  return out.sort()
}

/** Removes the file (or link) at `rel` below `root`, when there is one; nothing on the way to it may be a link. */
export async function removeInside(root: string, rel: string): Promise<void> {
  const parts = rel.split('/').filter(Boolean)
  let at = root
  for (let i = 0; i < parts.length - 1; i++) {
    at = path.join(at, parts[i])
    try {
      const st = await lstat(at)
      if (st.isSymbolicLink() || !st.isDirectory()) throw new UnsafePath(`${path.relative(root, at).split(path.sep).join('/')} is a link or not a folder`)
    } catch (e) {
      if (missing(e)) return
      throw e
    }
  }
  try {
    const st = await lstat(path.join(at, parts[parts.length - 1]))
    if (st.isDirectory()) throw new UnsafePath(`${rel} is a folder`)
  } catch (e) {
    if (missing(e)) return
    throw e
  }
  await unlink(path.join(at, parts[parts.length - 1]))
}
