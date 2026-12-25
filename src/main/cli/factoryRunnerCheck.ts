// Whether a runner can be chosen: the one set of checks `foreman factory runner` and the Factory screen's actions make.
import { NO_SANDBOX_NOTICE, isFactoryRunner, type FactoryRunner } from '../../shared/factoryRunner'
import type { FactoryRunners } from '../factoryRunners'
import { invalid } from './kit'
import { refused } from './refs'

export async function checkedRunner(runners: FactoryRunners, value: string, acceptNoSandbox: boolean): Promise<FactoryRunner> {
  if (!isFactoryRunner(value)) throw invalid(`“${value}” is not a runner: use docker, wsl or host.`)
  const unavailable = runners.unavailable(value)
  if (unavailable) throw refused(unavailable)
  if (value === 'host' && !acceptNoSandbox) throw invalid('The host runner needs --i-accept-no-sandbox.', NO_SANDBOX_NOTICE)
  if (value === 'wsl') {
    // The distro has to be set up first: the doctor says what is missing.
    const problems = (await runners.doctor('wsl')).filter((i) => i.status === 'problem')
    if (problems.length) throw refused(`The wsl runner isn’t set up: ${problems.map((i) => `${i.name}: ${i.detail}`).join('; ')}.`, '`foreman factory runner wsl-setup` creates the foreman-factory distro.')
  }
  return value
}
