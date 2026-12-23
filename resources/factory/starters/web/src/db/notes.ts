import type { Db } from './client'
import { notes } from './schema'

export async function addNote(db: Db, body: string): Promise<void> {
  await db.insert(notes).values({ body })
}

export async function listNotes(db: Db): Promise<string[]> {
  const rows = await db.select().from(notes).orderBy(notes.id)
  return rows.map((row) => row.body)
}
