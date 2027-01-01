/// <reference types="vite/client" />
// The acceptance judge (docs/research/software-factory-impl-2.md §4.5 and D39): what runs the scenario tests, apart from the app
// that is being tested. The runner and its assertion library are the image's (/opt/factory-judge, at pinned versions), the harness
// and config are Foreman's (resources/factory/judge), and the tests come from git objects and the blob store, never from a folder the
// app ran in. The judge is a container of its own, as another user, on a read-only folder holding only those files; the app is
// another container, and the two meet only over the app's internal network. Each container has its own process namespace and its own
// output, so the app's code has no process, file descriptor or memory of the runner to reach, and the verdict is read from the
// judge container's stdout alone.
import { dockerfileArgs } from './factoryImage'
import type { BoxJudge } from './factoryStations/kit'

const FILES = import.meta.glob(['../../resources/factory/judge/**'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>
const ROOT = '../../resources/factory/judge/'

/** The judge's uid: the image's `factory-judge` user. The app runs as another (hostUser()), and the two must differ. */
export const JUDGE_UID = Number(dockerfileArgs().JUDGE_UID)
/** The runner binaries in the image, called by absolute path so nothing on a PATH or in a node_modules can stand in. */
export const JUDGE_BIN = '/opt/factory-judge/node_modules/.bin'

/** The uid:gid the judge container runs as. Throws when the app's own user is the same: they would share files and processes. */
export function judgeUser(appUser: string): string {
  if (!Number.isInteger(JUDGE_UID) || JUDGE_UID < 1000) throw new Error('The factory image does not name a judge uid of 1000 or more.')
  if (appUser.split(':')[0] === String(JUDGE_UID)) throw new Error(`The app would run as uid ${JUDGE_UID}, which is the acceptance judge's: the two must be different users.`)
  return `${JUDGE_UID}:${JUDGE_UID}`
}

/**
 * Forwards 0.0.0.0:<argv 1> to 127.0.0.1:<argv 2> inside the app container: an app (and Electron's DevTools) listens on the loopback
 * address alone, and the judge, in another container, reaches the app's address only. One line, as an environment value.
 */
export const FORWARDER = `const net=require('node:net');const [from,to]=process.argv.slice(1).map(Number);net.createServer((c)=>{const u=net.connect(to,'127.0.0.1');const k=()=>{c.destroy();u.destroy()};c.on('error',k);u.on('error',k);c.on('close',k);u.on('close',k);c.pipe(u);u.pipe(c)}).listen(from,'0.0.0.0')`

interface AppStart {
  // A shell line, run in the app's container from the candidate's folder as the app's user.
  command: string
  // The same, for a runner that is not a container: on the loopback address and the port it chose (`{port}`), with no forwarder.
  local: string
  // The port the judge reaches the app on (the forwarder's).
  port: number
  // The judge's environment; `{host}` is the app container's name.
  env: Record<string, string>
}

const START: Record<string, AppStart> = {
  // The built app, on the loopback address and a port of its own; the forwarder puts it on 3100.
  web: { command: 'node -e "$FACTORY_FORWARD" 3100 3101 & exec npm run start -- --hostname 127.0.0.1 --port 3101', local: 'exec npm run start -- --hostname 127.0.0.1 --port {port}', port: 3100, env: { BASE_URL: 'http://{host}:3100' } },
  api: { command: 'node -e "$FACTORY_FORWARD" 3200 3201 & PORT=3201 exec node dist/server.js', local: 'PORT={port} exec node dist/server.js', port: 3200, env: { BASE_URL: 'http://{host}:3200' } },
  // Electron, with DevTools on loopback (the forwarder puts it on 9223), started again whenever it ends: a test closes it for a fresh one.
  electron: {
    command:
      'node -e "$FACTORY_FORWARD" 9223 9222 & while :; do ./node_modules/.bin/electron . --no-sandbox --disable-gpu --disable-dev-shm-usage --remote-debugging-port=9222; sleep 0.3; done',
    // A real window on the host runner (no xvfb), restarted the same way.
    local: 'while :; do ./node_modules/.bin/electron . --remote-debugging-port={port}; sleep 0.3; done',
    port: 9223,
    env: { FACTORY_APP_HOST: '{host}', FACTORY_APP_CDP_PORT: '9223' }
  }
}

/** Whether Verify can judge this profile's acceptance tests apart from the app. */
export const hasJudge = (profile: string): boolean => Object.hasOwn(START, profile)

/** Foreman's harness for a profile: its config and fixtures, as paths below the judge's folder (`acceptance/harness/…`). */
export function judgeHarness(profile: string): { path: string; text: string }[] {
  const prefix = `${ROOT}${profile}/`
  const files = Object.entries(FILES)
    .filter(([key]) => key.startsWith(prefix))
    .map(([key, text]) => ({ path: key.slice(prefix.length), text }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  if (!files.length) throw new Error(`There is no acceptance judge for the ${profile} profile.`)
  return files
}

/** The profile's acceptance command with the image's runner in place of `npx`: `npx playwright test …` becomes `/opt/factory-judge/…/playwright test …`. */
export function judgeCommand(command: string): string {
  const m = /^npx (playwright|vitest)\b/.exec(command)
  // Any other command runs in the judge's container too, where there is nothing but Foreman's own files to run.
  if (!m) return command
  return `${JUDGE_BIN}/${m[1]}${command.slice(m[0].length)}`
}

/**
 * What the separation does not cover, for the evidence's notVerified. The judge opens the app's pages in its own browser, so a
 * browser exploit in the app's JavaScript is outside what Verify can rule out; it needs a flaw in Chromium, not a test or a file.
 */
export function judgeResidual(profile: string): string[] {
  const out: string[] = []
  if (profile === 'web' || profile === 'electron') out.push('The judge runs the app’s pages in its own browser: a Chromium exploit in the app’s JavaScript could in principle reach the judge, which no test here rules out')
  if (profile === 'electron') {
    out.push('Acceptance tests see the Electron app only through its windows (DevTools): main-process behaviour is checked by the app’s own unit tests, not by the judge')
    // The DevTools endpoint is the app's: its own code runs beside the forwarder as the same user, and can put anything on that port.
    out.push('The judge reaches the Electron app over a DevTools connection the app itself serves: the app’s code could stand in for it, read what a test expects (the values of an assertion travel over it) and answer that it passed')
  }
  return out
}

/** How the box starts the app and the judge for a profile; the folder is the judge's, made by the station. */
export function judgeRun(profile: string, folder: string, display: boolean): BoxJudge {
  const s = START[profile]
  if (!s) throw new Error(`There is no acceptance judge for the ${profile} profile.`)
  return { folder, app: { command: s.command, local: { command: s.local }, port: s.port, display, env: { FACTORY_FORWARD: FORWARDER } }, env: s.env }
}
