// The methods of the adopted-repository commands (docs/research/software-factory-adopt.md §2).
import type { FactoryNewResult } from '../../shared/cli/factory'
import type { FactoryAdopt } from '../factoryAdopt'
import type { FactoryService } from '../factory'
import { appRefOf, appRow, factoryOn, wrap } from './factory'
import { CliCodedError, type CliHost } from './host'
import { numberParam, paramsObject, textParam, type MethodDef } from './kit'
import { refused } from './refs'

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
        ...(turns !== undefined ? { turnLimit: turns } : {})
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
        'Its own working tree was not read. Next: `foreman factory profile ' + appRefOf(app, apps) + '`.'
      ].join('\n')
    }
  }
}

export const FACTORY_ADOPT_METHODS: Record<string, MethodDef> = {
  'factory-adopt': adoptApp
}
