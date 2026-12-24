import { expect, test } from 'vitest'
import { createTestDb } from '../../src/db/client'
import { addNote, listNotes } from '../../src/db/notes'

test('notes come back in the order they were added', async () => {
  const db = await createTestDb()
  await addNote(db, 'first')
  await addNote(db, 'second')
  expect(await listNotes(db)).toEqual(['first', 'second'])
})
