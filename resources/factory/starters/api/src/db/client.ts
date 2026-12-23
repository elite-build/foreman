import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import * as schema from './schema.js'

/** An in-process Postgres for development and tests. Production code reads DATABASE_URL instead. */
export async function createTestDb() {
  const client = new PGlite()
  await client.exec('create table notes (id integer primary key generated always as identity, body text not null)')
  return drizzle(client, { schema })
}

export type Db = Awaited<ReturnType<typeof createTestDb>>
