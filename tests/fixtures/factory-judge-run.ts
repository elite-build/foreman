// The real acceptance judge for the Docker integration tests (docs/research/software-factory-impl-2.md D39): the app in one
// container, the judge in another, through Foreman's own box and acceptance runner against a real daemon. Nothing here fakes a
// container; the stand-ins are only the parts of Foreman that aren't Docker (the sandbox's pass, a scratch folder maker).
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { dockerCli } from '../../src/main/cloud/dockerProvider'
import { createBox } from '../../src/main/factoryStations/box'
import { runAcceptance } from '../../src/main/factoryStations/acceptance'
import type { BoxResult, StationDeps, StationKit } from '../../src/main/factoryStations/kit'
import type { FactoryApp, FactoryOrder } from '../../src/shared/factory'
import type { TargetProfile } from '../../src/shared/factoryProfiles'

/** The app id the integration tests use: its first 8 letters and digits name the network and containers, `foreman-factory-itjudge…`. */
export const JUDGE_IT_PREFIX = 'foreman-factory-itjudge'

export function judgedKit(imageId: string, scratches: string[]): StationKit {
  const deps = {
    cli: dockerCli,
    sandbox: { pass: () => ({ daemonId: 'it', imageId, at: new Date().toISOString() }) },
    egress: {},
    secrets: {},
    dataDir: os.tmpdir(),
    demo: () => false,
    db: () => {
      throw new Error('not used')
    }
  } as unknown as StationDeps
  return {
    box: createBox(deps),
    scratch: async (_appId: string, label: string) => {
      const dir = await mkdtemp(path.join(os.tmpdir(), `foreman-factory-judge-${label}-`))
      scratches.push(dir)
      return { dir, dispose: () => rm(dir, { recursive: true, force: true }) }
    }
  } as unknown as StationKit
}

/** One judged acceptance run on a folder that holds a built app: the tests go to the judge, the folder to the app's container. */
export function judge(kit: StationKit, profile: TargetProfile, appFolder: string, tests: { path: string; text: string }[], targets: string[], nonce: string): Promise<BoxResult> {
  const app = { id: `itjudge${nonce}`, name: 'it', folder: appFolder, target: profile.name, profile: null } as unknown as FactoryApp
  const order = { id: `order-${nonce}`, seq: 1 } as unknown as FactoryOrder
  return runAcceptance(kit, { app, order, station: 'verify', profile, appFolder, tests, targets, timeoutMs: 8 * 60_000, signal: new AbortController().signal, maxOutputBytes: 4 * 1024 * 1024 })
}
