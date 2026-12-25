// `foreman factory …`, the publishing group's methods (docs/research/software-factory-impl-2.md §6): the per-app opt-in and the CI
// receipt. The rules are FactoryPublishing's (main/factoryPublishing.ts); these find the target, check the words and say what
// happened. `publish` itself is in './factory'.
import { requiredChecks } from '../../shared/factoryRepoPr'
import type { FactoryApp } from '../../shared/factory'
import type { FactoryCiReceiptResult, FactoryPublishingResult } from '../../shared/cli/factory'
import { factoryBranch, isGithubLogin, parseUpstream } from '../../shared/factoryPublish'
import type { FactoryService } from '../factory'
import { OPT_IN_NOTICE, type FactoryPublishing } from '../factoryPublishing'
import { FACTORY_OFF, findApp, findTarget } from './factory'
import type { CliHost } from './host'
import { CliCodedError } from './host'
import { invalid, paramsObject, textParam, type MethodDef } from './kit'
import { refused } from './refs'

/** Every method refuses while the switch is off, and where this Foreman has no factory or cannot publish. */
async function publishingOn(host: CliHost): Promise<{ factory: FactoryService; publishing: FactoryPublishing }> {
  if (!host.state().settings.flows) throw refused(FACTORY_OFF, '`foreman settings set experimental.flows on` does the same.')
  if (!host.factory) throw new CliCodedError('not-supported', 'This Foreman has no software factory.')
  if (!host.factoryPublishing) throw new CliCodedError('not-supported', 'This Foreman cannot publish.')
  await host.factory.start()
  return { factory: host.factory, publishing: host.factoryPublishing }
}

function describe(app: FactoryApp, publishing: FactoryPublishing): FactoryPublishingResult {
  const rec = publishing.record(app.id)
  if (!rec) return { app: app.name, optedIn: false, armed: false, text: `${app.name}: publishing is off. \`foreman factory publishing on ${app.name} --repo <owner/name> --account <login>\` turns it on.` }
  const armed = publishing.armedNow(app.id)
  const state = armed.armed ? 'on' : `off (${armed.why.replace(/\.$/, '')})`
  return { app: app.name, optedIn: true, armed: armed.armed, repo: rec.repo, account: rec.account, text: `${app.name}: publishing is ${state}. Repository ${rec.repo}, gh account ${rec.account}.` }
}

const on: MethodDef = {
  tier: 'admin',
  async handle(host, params): Promise<FactoryPublishingResult> {
    const { factory, publishing } = await publishingOn(host)
    const p = paramsObject(params)
    const app = findApp(factory.apps(), textParam(p, 'app'))
    const repo = textParam(p, 'repo').trim()
    const account = textParam(p, 'account').trim()
    if (!parseUpstream(repo)) throw invalid(`“${repo}” is not a repository in the form owner/name.`)
    if (!isGithubLogin(account)) throw invalid(`“${account}” is not a GitHub login.`)
    publishing.optIn(app, repo, account)
    const out = describe(app, publishing)
    return { ...out, text: `${out.text}\n${OPT_IN_NOTICE}` }
  }
}

const off: MethodDef = {
  tier: 'admin',
  async handle(host, params): Promise<FactoryPublishingResult> {
    const { factory, publishing } = await publishingOn(host)
    const app = findApp(factory.apps(), textParam(paramsObject(params), 'app'))
    publishing.optOut(app)
    return describe(app, publishing)
  }
}

const status: MethodDef = {
  tier: 'read',
  async handle(host, params): Promise<FactoryPublishingResult & { apps: FactoryPublishingResult[] }> {
    const { factory, publishing } = await publishingOn(host)
    const word = textParam(paramsObject(params), 'app', { optional: true })
    const apps = word ? [findApp(factory.apps(), word)] : factory.apps()
    const rows = apps.map((a) => describe(a, publishing))
    const first = rows[0]
    const text = rows.length ? rows.map((r) => r.text).join('\n') : 'There are no factory apps.'
    return { app: first?.app ?? '', optedIn: first?.optedIn ?? false, armed: first?.armed ?? false, ...(first?.repo ? { repo: first.repo } : {}), ...(first?.account ? { account: first.account } : {}), apps: rows, text }
  }
}

const ciReceipt: MethodDef = {
  tier: 'read',
  async handle(host, params, ctx): Promise<FactoryCiReceiptResult> {
    const { factory, publishing } = await publishingOn(host)
    const { app, order } = findTarget(factory, textParam(paramsObject(params), 'order'))
    if (!order) throw invalid('Name a work order as <app>/<n>, for example acme/1.')
    try {
      const r = await publishing.ciReceipt(app.id, factoryBranch(app.name, order.seq))
      const lines = [`${app.name}/${order.seq}: pull request ${r.url ?? ''} is ${r.state ?? 'unknown'}, head ${r.head.slice(0, 12) || 'unknown'}${r.mergeSha ? `, merged as ${r.mergeSha.slice(0, 12)}` : ''}.`]
      if (r.runs.length) for (const run of r.runs) lines.push(`  ${run.conclusion}  ${run.job}`)
      else lines.push('No checks have run on this head. Whether CI runs on a draft depends on the repository’s workflows.')
      if (app.source) {
        // Recording it is what a dependent work order waits for, so only a person's read records it, never an agent turn's.
        if (!ctx.caller?.token && !ctx.cap) await factory.recordCiReceipt({ appId: app.id, orderId: order.id }, r)
        const required = factory.repoFacts(app).profile.ci?.required ?? []
        if (required.length) lines.push('Required checks:', ...requiredChecks(r.runs, required).map((c) => `  ${c.result}  ${c.name}`))
      }
      return { ...r, text: lines.join('\n') }
    } catch (err) {
      throw refused(err instanceof Error ? err.message : String(err))
    }
  }
}

export const FACTORY_PUBLISHING_METHODS: Record<string, MethodDef> = {
  'factory-publishing-on': on,
  'factory-publishing-off': off,
  'factory-publishing-status': status,
  'factory-ci-receipt': ciReceipt
}
