// The methods of the adopted-repository commands (docs/research/software-factory-adopt.md §2).
import path from 'node:path'
import { factoryBranch } from '../../shared/factoryPublish'
import { createAppGit } from '../factoryStations/appGit'
import { ProfileChanged, rebaseOntoMain } from '../factoryRefresh'
import { githubEnvAsync } from '../github'
import { baselineVerdict, redId, setAside } from '../../shared/factoryBaseline'
import type { FactoryNewResult } from '../../shared/cli/factory'
import type { FactoryAdopt } from '../factoryAdopt'
import type { FactoryService, FactoryVia } from '../factory'
import type { FactoryRunner } from '../../shared/factoryRunner'
import { checkedRunner } from './factoryRunnerCheck'
import { parseRepoProfile } from '../../shared/factoryRepoProfile'
import { profileFingerprint } from '../factoryStations/profile'
import { appRefOf, appRow, factoryOn, findApp, findTarget, wrap } from './factory'
import { CliCodedError, type CliHost } from './host'
import { flagParam, numberParam, paramsObject, textList, textParam, type MethodDef } from './kit'
import { refused } from './refs'

const via = (ctx: { window?: boolean }): FactoryVia => (ctx.window ? 'window' : 'cli')

async function adoptOn(host: CliHost): Promise<{ factory: FactoryService; adopt: FactoryAdopt }> {
  const factory = await factoryOn(host)
  if (!host.factoryAdopt) throw new CliCodedError('not-supported', 'This Foreman can’t adopt a repository.')
  return { factory, adopt: host.factoryAdopt }
}

const adoptApp: MethodDef = {
  tier: 'admin',
  async handle(host, params, ctx): Promise<FactoryNewResult> {
    const { factory, adopt } = await adoptOn(host)
    if (ctx.cap) throw refused('A capped agent can’t adopt a repository.')
    const p = paramsObject(params)
    const optional = (k: string): string | undefined => textParam(p, k, { optional: true })
    const repo = optional('repo')
    const from = optional('from')
    const base = optional('base')
    const account = optional('account')
    const notSecret = optional('notSecret')
    const limitUsd = numberParam(p, 'limitUsd')
    const turns = numberParam(p, 'turns')
    // The runner for this app is the window's alone to set here, as in `factory-new`; checked before anything is fetched.
    let runner: FactoryRunner | undefined
    const given = ctx.window ? optional('runner') : undefined
    if (given !== undefined) {
      if (!host.factoryRunners) throw new CliCodedError('not-supported', 'This Foreman has no runners to choose between.')
      runner = await checkedRunner(host.factoryRunners, given, flagParam(p, 'acceptNoSandbox'))
    }
    ctx.progress('Fetching and checking the repository…')
    const app = await wrap(() =>
      adopt.adopt({
        name: textParam(p, 'name'),
        ...(repo ? { repo } : {}),
        ...(from ? { from } : {}),
        ...(base ? { base } : {}),
        ...(account ? { account } : {}),
        ...(notSecret ? { notSecrets: notSecret.split(',') } : {}),
        ...(limitUsd !== undefined ? { limitCents: Math.round(limitUsd * 100) } : {}),
        ...(turns !== undefined ? { turnLimit: turns } : {}),
        ...(runner ? { runner } : {})
      })
    )
    const apps = factory.apps()
    const row = appRow(app, factory.orders(app.id), appRefOf(app, apps), factory)
    const source = app.source
    return {
      id: app.id,
      app: row,
      text: [
        `Adopted ${source?.url} (${source?.base} at ${source?.baseCommit?.slice(0, 12)}) as ${app.name}: ${source?.files} files, copied into Foreman’s data folder.`,
        `Its own working tree was not read. Next: \`foreman factory profile ${appRefOf(app, apps)}\`.`
      ].join('\n')
    }
  }
}

const profile: MethodDef = {
  tier: 'admin',
  async handle(host, params, ctx): Promise<{ hash: string; confirmed: boolean; toml: string; text: string }> {
    const factory = await factoryOn(host)
    const p = paramsObject(params)
    const app = findApp(factory.apps(), textParam(p, 'app'))
    if (!app.source) throw refused(`${app.name} isn’t an adopted repository.`)
    const edited = textParam(p, 'toml', { optional: true })
    const confirm = textParam(p, 'confirm', { optional: true })
    if (edited !== undefined) await wrap(() => factory.setProfileDraft(app.id, edited))
    if (confirm !== undefined) await wrap(() => factory.confirmProfile(app.id, confirm, via(ctx)))
    const toml = factory.profileDraft(app.id)
    if (toml === undefined) throw refused(`${app.name} has no profile yet: Copy and Profile run first. \`foreman factory status ${app.name}\` says where it is.`)
    const parsed = parseRepoProfile(toml)
    const hash = parsed.profile ? profileFingerprint(parsed.profile) : ''
    const confirmed = factory.app(app.id)?.source?.profile?.fingerprint === hash
    const first = confirmed ? `# Confirmed (${hash.slice(0, 12)}).` : `# Not confirmed. To confirm it: foreman factory profile ${app.name} --confirm ${hash.slice(0, 12)}`
    return { hash, confirmed, toml, text: `${first}\n${toml.replace(/\n+$/, '')}` }
  }
}

const baseline: MethodDef = {
  tier: 'admin',
  async handle(host, params, ctx): Promise<{ text: string }> {
    const factory = await factoryOn(host)
    const p = paramsObject(params)
    const app = findApp(factory.apps(), textParam(p, 'app'))
    if (!app.source) throw refused(`${app.name} isn’t an adopted repository.`)
    if (flagParam(p, 'run')) {
      await wrap(() => factory.rerunBaseline(app.id, via(ctx)))
      return { text: `Baseline of ${app.name} runs again. \`foreman factory wait ${app.name}\` returns when it needs you.` }
    }
    const { report, quarantine } = factory.baselineOf(app.id)
    if (!report) return { text: `${app.name} has no Baseline yet: \`foreman factory status ${app.name}\` says where it is.` }
    const lines = [
      `Baseline of ${report.commit.slice(0, 12)}, ${report.at}: ${baselineVerdict(report, quarantine).reason}`,
      `${report.environment}; install ${Math.round(report.installMs / 1000)} s, suite ${Math.round(report.suiteMs / 1000)} s`,
      ...report.checks.map((c) => `  check ${c.name}: ${c.outcome}`),
      ...report.red.map((t) => `  red: ${redId(t)}${setAside(t, quarantine) ? ' (set aside)' : ''}`),
      ...report.flaky.map((t) => `  flaky: ${redId(t)}`)
    ]
    return { text: lines.join('\n') }
  }
}

const quarantine: MethodDef = {
  tier: 'admin',
  async handle(host, params, ctx): Promise<{ text: string }> {
    const factory = await factoryOn(host)
    const p = paramsObject(params)
    const app = findApp(factory.apps(), textParam(p, 'app'))
    const { aside } = await wrap(() => factory.quarantine(app.id, textList(p, 'tests'), textParam(p, 'reopenWhen'), via(ctx)))
    return { text: `Set aside for ${app.name}: ${aside.join('; ')}.` }
  }
}

const request: MethodDef = {
  tier: 'act',
  async handle(host, params, ctx): Promise<{ text: string }> {
    const factory = await factoryOn(host)
    if (ctx.cap) throw refused('A capped agent can’t ask the factory for work.')
    const p = paramsObject(params)
    const app = findApp(factory.apps(), textParam(p, 'app'))
    await wrap(() => factory.submitRequest(app.id, textParam(p, 'request'), via(ctx)))
    return { text: `Shaping ${app.name}’s request. \`foreman factory wait ${app.name}\` returns when it needs you.` }
  }
}

/** The adopted app and order a command names as `<app>/<n>`. */
function adoptedOrder(factory: FactoryService, ref: string) {
  const { app, order } = findTarget(factory, ref)
  if (!order) throw refused('Name a work order as <app>/<n>, for example foreman/1.')
  if (!app.source) throw refused(`${app.name} isn’t an adopted repository.`)
  return { app, order, ref: `${app.name}/${order.seq}` }
}

const refresh: MethodDef = {
  tier: 'act',
  async handle(host, params, ctx): Promise<{ text: string }> {
    const factory = await factoryOn(host)
    if (ctx.cap) throw refused('A capped agent can’t refresh a work order.')
    const { app, order, ref } = adoptedOrder(factory, textParam(paramsObject(params), 'order'))
    const gitDir = host.factoryGitDir?.(app.id)
    if (!gitDir) throw new CliCodedError('not-supported', 'This Foreman can’t refresh a work order.')
    if (factory.stationRunning(app.id)) throw refused(`A station is running for ${app.name}; refresh when it finishes.`)
    ctx.progress('Fetching the base branch and rebasing…')
    const account = app.source?.account
    const env = account ? await githubEnvAsync(account) : undefined
    // Confined to the data folder the git directory is in, as every other factory git is (`<data>/factory/git/<id>.git`).
    const dataDir = path.dirname(path.dirname(path.dirname(gitDir)))
    const git = () => createAppGit(app.folder, gitDir, dataDir)
    const done = await rebaseOntoMain({ git: git(), scratch: path.join(dataDir, 'factory-scratch'), ...(env ? { env } : {}) }, app, order).catch(async (e) => {
      // Kept as the next profile to confirm, so `factory profile` shows it.
      if (e instanceof ProfileChanged) await factory.setProfileDraft(app.id, e.text).catch(() => undefined)
      throw refused(`${ref} wasn’t refreshed: ${e instanceof Error ? e.message : String(e)}`)
    })
    if ('current' in done) return { text: done.current }
    await wrap(() => factory.rebaseOrder({ appId: app.id, orderId: order.id }, done, () => git().setOrderRef(order.seq, done.head)))
    return { text: `${done.note} ${ref} goes on at ${done.to}; publish it again once it has been verified and reviewed.` }
  }
}

const takeOver: MethodDef = {
  tier: 'admin',
  async handle(host, params): Promise<{ text: string }> {
    const factory = await factoryOn(host)
    const { app, order, ref } = adoptedOrder(factory, textParam(paramsObject(params), 'order'))
    const branch = factoryBranch(app.name, order.seq)
    // A refresh clears the order's own record until it is published again; publishing's record of the branch stays.
    const url = (order.publish && !order.publish.dryRun ? order.publish.url : undefined) ?? host.factoryPublishing?.published(app.id, branch)?.url
    if (!url) throw refused(`${ref} has no published pull request to take over.`)
    await wrap(() => factory.takeOver({ appId: app.id, orderId: order.id }))
    return { text: `${ref} is yours: the factory won’t push ${branch} again. Start a workspace of ${app.name}’s repository with ${branch} as its base to go on with ${url}.` }
  }
}

export const FACTORY_ADOPT_METHODS: Record<string, MethodDef> = {
  'factory-refresh': refresh,
  'factory-take-over': takeOver,
  'factory-request': request,
  'factory-baseline': baseline,
  'factory-quarantine': quarantine,
  'factory-adopt': adoptApp,
  'factory-profile': profile
}
