import { defineConfig } from 'drizzle-kit'

// Development and tests use PGlite (src/db/client.ts); production reads DATABASE_URL.
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema.ts',
  out: './drizzle',
  dbCredentials: { url: process.env.DATABASE_URL ?? 'postgres://localhost:5432/app' }
})
