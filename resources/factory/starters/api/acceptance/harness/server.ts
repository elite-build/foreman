import { spawn, type ChildProcess } from 'node:child_process'

// Shared by the smoke test and the acceptance runs: the built service (npm run build first), on 127.0.0.1.
// Vitest's globalSetup: it starts `node dist/server.js`, waits for /health, and stops it afterwards.
export const PORT = 3201
export const baseURL = `http://127.0.0.1:${PORT}`

let child: ChildProcess | undefined

export async function setup(): Promise<void> {
  child = spawn(process.execPath, ['dist/server.js'], { env: { ...process.env, PORT: String(PORT) }, stdio: 'inherit' })
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`The service exited with code ${child.exitCode} before it was ready.`)
    try {
      if ((await fetch(`${baseURL}/health`)).ok) return
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  throw new Error('The service did not answer /health within 30 seconds.')
}

export async function teardown(): Promise<void> {
  child?.kill()
}
