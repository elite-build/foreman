// Dev-only demo: `npm run dev demo` (scripts/dev.mjs sets FOREMAN_DEMO=1; an installed build ignores it). The app runs on
// a data folder of its own, seeded once with the screenshot fixture (screenshots.ts: two repositories, three workspaces,
// their chats, a flow run and its checks, and an organization with AI employees and their work, screensOrganization.ts),
// made fuller for the demo (demoOrganization.ts: Acme with four code repositories and a team of eight, and Lumen, a
// small open-source organization, demoLumen.ts) and kept between launches, so what you click stays. Nothing reaches the
// network: agents answer from a script, which also drives the flow runs each launch starts (main/demoRun.ts) and the
// employees' runs in the channels the demo's director keeps moving (main/demoEmployees.ts); GitHub, integrations,
// cloud sandboxes and paired devices stay off (main/index.ts).
// `npm run dev demo reset` (FOREMAN_DEMO_RESET=1) throws the folder away and seeds it again.
// `npm run dev demo <scenario> [--with <part,…>] [--without <part,…>]` starts it with less (shared/scenarios.ts): only the
// parts the scenario names are seeded and set moving, in a folder of the scenario's own, and it opens on the scenario's
// screen. `npm run dev demo list` prints the scenarios and parts.
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { DATA_PARTS, DEMO_PARTS, scenarioFromEnv, type DemoPart, type Resolved } from '../shared/scenarios'

export const DEMO = process.env.FOREMAN_DEMO === '1'
export const DEMO_RESET = process.env.FOREMAN_DEMO_RESET === '1'

// Says the folder is the demo's, so a reset never deletes anything else: "seeding" until the fixture is in, then
// "ready <version>".
const MARKER = '.foreman-demo'

// The demo data's version. A demo kept from an earlier one opens as it was, with a line in the log saying a reset shows
// the current one: never wiped unasked, as people add their own repositories and workspaces to it.
// 2: two organizations, eight repositories, channels and flows that move, and work held at a usage limit.
// 3: two workspaces wear the starting labels, Important and Someday.
// 4: a chat paused at Claude's usage limit in quito, its message carrying an image, with room on Work and on Codex.
// 5: Acme has Ada as its program manager: options with what each means and her pick, what she learned from you, a pull
// request followed to ready, and her morning check posted in a channel and on her Triggers tab.
// 6: Ada has skills on a Skills tab, one written by you and one she proposed; Max proposes one in Needs you.
// 7: the software factory's apps and work orders (demoFactory.ts).
// 8: the factory's evidence in the shared schema (scenario variations, severities low/medium/high/info).
// 9: the factory's app pages: ledger-desk (Electron, past Setup, a work order paused at the usage limit) and shelf-api (Shape's questions open).
// 10: the factory's budgets in turns, not dollars, and tiny-habits on the host runner.
// 11: Acme's history outside its folder with a made-up publishing opt-in, and Shape's record on acme-reports and tiny-habits;
//     and, on the adopting branch, an adopted repository (foreman) on the factory floor.
// 12: the adopted repository's profile without affected_limit, which nothing read.
// 13: both of the above.
export const DEMO_VERSION = 13
const READY = `ready ${DEMO_VERSION}`

/** What this launch was asked to start with: `full` unless a scenario is named. A name nobody knows ends the launch. */
export function demoScenario(): Resolved {
  const scenario = scenarioFromEnv(process.env, 'full')
  if ('problems' in scenario) {
    for (const problem of scenario.problems) console.error(`[demo] ${problem}`)
    process.exit(1)
  }
  return scenario
}

/**
 * FOREMAN_DEMO_DIR, or "Foreman Demo" next to the app's own data folder. A scenario other than `full` has a folder of its
 * own beside it ("Foreman Demo (channels)"), so starting one never touches what you kept in another.
 */
export function demoFolder(appData: string, scenario?: string): string {
  return path.resolve(process.env.FOREMAN_DEMO_DIR || path.join(appData, scenario && scenario !== 'full' ? `Foreman Demo (${scenario})` : 'Foreman Demo'))
}

/** The app's data folder inside the demo's; the fixture's repositories and worktrees sit beside it. */
export function demoDataDir(root: string): string {
  return path.join(root, 'data')
}

function marker(root: string): string | null {
  const file = path.join(root, MARKER)
  return existsSync(file) ? readFileSync(file, 'utf8').trim() : null
}

/**
 * Electron 45's Node (24.22) won't delete a read-only file on Windows, which every git object is, so a reset of a demo
 * holding repositories failed with EPERM. On that error the tree is made writable and deleted again.
 */
function removeTree(target: string): void {
  const remove = (): void => rmSync(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  try {
    remove()
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EPERM') throw err
    makeWritable(target)
    remove()
  }
}

function makeWritable(target: string): void {
  const stat = lstatSync(target, { throwIfNoEntry: false })
  if (!stat || stat.isSymbolicLink()) return
  if (stat.isDirectory()) for (const name of readdirSync(target)) makeWritable(path.join(target, name))
  else if (!(stat.mode & 0o200)) chmodSync(target, 0o666)
}

/**
 * Before the app is ready (Electron then holds files in the data folder): keep a seeded demo ('outdated' when an earlier
 * version of the demo data seeded it), or empty the folder and claim it for seeding: on a reset, after a seeding that
 * never finished, or the first time. A folder that has files but isn't a demo's is refused, never deleted.
 *
 * The marker is written first and everything else is deleted around it, so a delete that stops part way (a file another
 * program holds) leaves the folder still the demo's, "seeding": the next launch empties it again rather than refusing it.
 */
export function claimDemoFolder(root: string, reset: boolean): 'kept' | 'outdated' | 'seed' {
  const state = marker(root)
  if (state === null && existsSync(root) && readdirSync(root).length) {
    throw new Error(`${root} is not a Foreman demo folder. Empty it, or set FOREMAN_DEMO_DIR to another folder.`)
  }
  if (state?.startsWith('ready') && !reset) return state.split(' ')[1] === String(DEMO_VERSION) ? 'kept' : 'outdated'
  mkdirSync(root, { recursive: true })
  writeFileSync(path.join(root, MARKER), 'seeding\n')
  for (const name of readdirSync(root)) {
    if (name === MARKER) continue
    try {
      removeTree(path.join(root, name))
    } catch (err) {
      throw new Error(`Could not empty ${root} (${err instanceof Error ? err.message : String(err)}). Close whatever has a file open in it, then start the demo again.`)
    }
  }
  return 'seed'
}

/**
 * Once the app is ready: seed a claimed folder, then mark it ready so the next launch keeps it. The marker names the
 * parts it was seeded with when they aren't every one ("ready 2 team,channels").
 */
export async function seedDemo(root: string, seed: (root: string, dataDir: string) => Promise<unknown>, parts: readonly DemoPart[] = DEMO_PARTS): Promise<void> {
  await seed(root, demoDataDir(root))
  writeFileSync(path.join(root, MARKER), `${parts.length === DEMO_PARTS.length ? READY : `${READY} ${parts.join(',')}`}\n`)
}

/**
 * The data a kept demo has that this launch didn't ask for, or lacks: said in the log, never fixed unasked (a reset
 * seeds what was asked for). Null when they agree, or when the demo's own version is another.
 */
export function keptDemoDiffers(root: string, asked: readonly DemoPart[]): { seeded: DemoPart[]; asked: DemoPart[] } | null {
  const [ready, version, list] = (marker(root) ?? '').split(' ')
  if (ready !== 'ready' || version !== String(DEMO_VERSION)) return null
  const data = (parts: readonly string[]) => DATA_PARTS.filter((p) => parts.includes(p))
  const seeded = data(list === undefined ? DEMO_PARTS : list.split(','))
  const wanted = data(asked)
  return seeded.join() === wanted.join() ? null : { seeded, asked: wanted }
}
