// One acceptance run, judged apart from the app (docs/research/software-factory-impl-2.md §4.5 and D39). The caller says which app
// folder to start and which test files to run; this makes a fresh folder of Foreman's own for the judge (the profile's harness,
// then the tests), asks the box to start the app and the judge in separate containers, and removes the folder. Nothing in that folder
// is copied from a folder the app has run in: the tests are text the station read from git objects and the blob store.
import { chmod, readdir } from 'node:fs/promises'
import path from 'node:path'
import { judgeCommand, judgeHarness, judgeRun } from '../factoryJudge'
import type { FactoryApp, FactoryOrder } from '../../shared/factory'
import { acceptanceCommand } from '../../shared/factoryVerify'
import { writeInside } from './fsSafe'
import type { BoxResult, StationKit } from './kit'

export interface AcceptanceRun {
  app: FactoryApp
  order: FactoryOrder
  station: string
  profile: ReturnType<StationKit['profile']>
  // The app's own folder (a scratch copy that holds its built output): started, never given the tests.
  appFolder: string
  // The test files for the judge, as paths below the folder (`acceptance/orders/3/S1.test.ts`) and their text.
  tests: { path: string; text: string }[]
  targets: readonly string[]
  timeoutMs: number
  signal: AbortSignal
  maxOutputBytes: number
}

/** Makes every folder under `dir` listable and every file readable, whoever owns them: the judge runs as another user than Foreman's. */
async function readable(dir: string): Promise<void> {
  await chmod(dir, 0o755)
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) await readable(p)
    // A link is never followed: chmod would change what it points at.
    else if (e.isFile()) await chmod(p, 0o644)
  }
}

export async function runAcceptance(kit: StationKit, r: AcceptanceRun): Promise<BoxResult> {
  const acc = r.profile.acceptance
  if (!acc) throw new Error('The profile has no acceptance tests to run.')
  const scratch = await kit.scratch(r.app.id, `judge-${r.order.seq}`)
  try {
    // The harness first, then the tests: a test file of the same name as a harness file replaces nothing of Foreman's, because the
    // harness is written last.
    for (const t of r.tests) await writeInside(scratch.dir, t.path, t.text)
    for (const h of judgeHarness(r.profile.name)) await writeInside(scratch.dir, h.path, h.text)
    await readable(scratch.dir)
    return await kit.box.run({
      app: r.app,
      order: r.order,
      station: r.station,
      folder: r.appFolder,
      command: ['sh', '-c', acceptanceCommand(judgeCommand(acc.command), r.targets)],
      proxy: 'none',
      timeoutMs: r.timeoutMs,
      signal: r.signal,
      maxOutputBytes: r.maxOutputBytes,
      judge: judgeRun(r.profile.name, scratch.dir, r.profile.display)
    })
  } finally {
    await scratch.dispose().catch(() => undefined)
  }
}
