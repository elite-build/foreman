// Writing into a folder that came out of git: nothing on the way to the file, and not the file, may be a link. A candidate
// commit is the agent's, so it can hold `acceptance/orders/1` as a link to a folder outside the scratch copy, and a plain
// write would then land there.
import { lstat, mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'

/** A path that goes through a link, or is not what it should be. */
export class UnsafePath extends Error {}

const missing = (e: unknown): boolean => (e as NodeJS.ErrnoException).code === 'ENOENT'

/** Writes `text` at `rel` below `root`, making folders as needed. Throws when any part of the path is a link or not a folder. */
export async function writeInside(root: string, rel: string, text: string): Promise<void> {
  const parts = rel.split('/').filter(Boolean)
  if (parts.length === 0 || parts.some((p) => p === '..')) throw new UnsafePath(`${rel} is not a path inside the folder.`)
  let at = root
  for (const part of parts.slice(0, -1)) {
    at = path.join(at, part)
    try {
      const st = await lstat(at)
      if (st.isSymbolicLink() || !st.isDirectory()) throw new UnsafePath(`${path.relative(root, at).split(path.sep).join('/')} is a link or not a folder`)
    } catch (e) {
      if (!missing(e)) throw e
      await mkdir(at)
    }
  }
  const file = path.join(at, parts[parts.length - 1])
  try {
    const st = await lstat(file)
    if (!st.isFile()) throw new UnsafePath(`${rel} is a link or not a plain file`)
  } catch (e) {
    if (!missing(e)) throw e
  }
  // `wx` would refuse an existing file (a variation replacing a visible test of the same name is the point), so the file was just checked to be a plain one.
  await writeFile(file, text)
}
