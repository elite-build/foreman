// `foreman factory runner`, the methods (decision 2026-12-24): where an app's factory work runs. Showing it is a read; setting it and
// the WSL setup are admin and never an agent's, so an agent can't move its own app out of the box. The service records `runner-set`.
import type { FactoryRunnerResult } from '../../shared/cli/factory'
import { NO_SANDBOX_NOTICE, WSL_NOTICE, isFactoryRunner, type FactoryRunner } from '../../shared/factoryRunner'
import type { FactoryService } from '../factory'
import type { FactoryRunners } from '../factoryRunners'
import { FACTORY_OFF, findApp, wrap } from './factory'
import type { CliHost } from './host'
import { CliCodedError } from './host'
import { flagParam, invalid, paramsObject, textParam, type MethodDef } from './kit'
import { refused } from './refs'
import type { CliContext } from './methods'

/** The lines of a chunk of output, each sent to the terminal as a progress line (version 2 requests only; --quiet hides them). */
export const progressLines = (ctx: Pick<CliContext, 'progress'>) => (chunk: string): void => {
  for (const line of chunk.split(/\r?\n/)) if (line.trim()) ctx.progress(line.trimEnd())
}

async function runnersOn(host: CliHost): Promise<{ factory: FactoryService; runners: FactoryRunners }> {
  if (!host.state().settings.flows) throw refused(FACTORY_OFF, '`foreman settings set experimental.flows on` does the same.')
  if (!host.factory) throw new CliCodedError('not-supported', 'This Foreman has no software factory.')
  if (!host.factoryRunners) throw new CliCodedError('not-supported', 'This Foreman has no runners to choose between.')
  await host.factory.start()
  return { factory: host.factory, runners: host.factoryRunners }
}

function describe(factory: FactoryService, appId?: string): FactoryRunnerResult {
  const apps = (appId ? factory.apps().filter((a) => a.id === appId) : factory.apps()).map((a) => ({ app: a.name, runner: factory.runnerOf(a.id), own: factory.hasOwnRunner(a.id) }))
  const dflt = factory.defaultRunner()
  const lines = [appId ? '' : `Default runner: ${dflt}`, ...apps.map((a) => `${a.app}: ${a.runner}${a.own ? '' : ' (the default)'}`)].filter(Boolean)
  if (!apps.length && !appId) lines.push('There are no factory apps.')
  return { default: dflt, apps, text: lines.join('\n') }
}

const show: MethodDef = {
  tier: 'read',
  async handle(host, params): Promise<FactoryRunnerResult> {
    const { factory } = await runnersOn(host)
    const word = textParam(paramsObject(params), 'app', { optional: true })
    return describe(factory, word ? findApp(factory.apps(), word).id : undefined)
  }
}

const set: MethodDef = {
  tier: 'admin',
  async handle(host, params, ctx): Promise<FactoryRunnerResult> {
    const { factory, runners } = await runnersOn(host)
    const p = paramsObject(params)
    const word = textParam(p, 'app', { optional: true })
    const value = textParam(p, 'runner')
    if (!isFactoryRunner(value)) throw invalid(`“${value}” is not a runner: use docker, wsl or host.`)
    const runner: FactoryRunner = value
    const target = word ? findApp(factory.apps(), word) : null
    const unavailable = runners.unavailable(runner)
    if (unavailable) throw refused(unavailable)
    if (runner === 'host' && !flagParam(p, 'acceptNoSandbox')) throw invalid('The host runner needs --i-accept-no-sandbox.', NO_SANDBOX_NOTICE)
    const notes: string[] = []
    if (runner === 'wsl') {
      // The distro has to be set up first: the doctor says what is missing.
      const problems = (await runners.doctor('wsl')).filter((i) => i.status === 'problem')
      if (problems.length) throw refused(`The wsl runner isn’t set up: ${problems.map((i) => `${i.name}: ${i.detail}`).join('; ')}.`, '`foreman factory runner wsl-setup` creates the foreman-factory distro.')
    }
    await wrap(() => factory.setRunner(target?.id ?? null, runner))
    if (runner === 'host') {
      ctx.progress('Checking the host (the first time this installs the acceptance judge’s runner, which takes a few minutes)…')
      const problems = (await runners.doctor('host', { onOutput: progressLines(ctx) })).filter((i) => i.status === 'problem')
      notes.push(problems.length ? `Not ready yet: ${problems.map((i) => `${i.name}: ${i.detail}`).join('; ')}. Work orders wait until \`foreman factory doctor\` passes.` : 'The host doctor passed: work orders may start.')
    } else if (runner === 'wsl') notes.push(WSL_NOTICE)
    const out = describe(factory, target?.id)
    const heading = target ? `${target.name} now runs on ${runner}.` : `The default runner is now ${runner}.`
    return { ...out, text: [heading, ...(runner === 'host' ? [NO_SANDBOX_NOTICE] : []), ...notes, '', out.text].join('\n') }
  }
}

const wslSetup: MethodDef = {
  tier: 'admin',
  async handle(host, _params, ctx): Promise<FactoryRunnerResult> {
    const { factory, runners } = await runnersOn(host)
    const unavailable = runners.unavailable('wsl')
    if (unavailable) throw refused(unavailable)
    const steps = await runners.setupWsl({ onOutput: progressLines(ctx) })
    const failed = steps.find((s) => s.status === 'problem')
    const lines = steps.map((s) => `${s.status === 'ok' ? 'ok     ' : 'PROBLEM'}  ${s.name}: ${s.detail}`)
    if (failed) throw refused([...lines, '', `Setup stopped at “${failed.name}”. Run it again to go on from there.`].join('\n'))
    return { ...describe(factory), steps, text: [...lines, '', 'The foreman-factory distro is ready. `foreman factory runner <app> wsl` uses it.'].join('\n') }
  }
}

export const FACTORY_RUNNER_METHODS: Record<string, MethodDef> = {
  'factory-runner': show,
  'factory-runner-set': set,
  'factory-runner-wsl-setup': wslSetup
}
