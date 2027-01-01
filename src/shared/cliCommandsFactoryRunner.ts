// `foreman factory …`, the runner group (decision 2026-12-24): where an app's factory work runs, and the WSL distro's setup.
// `cliCommandsFactory.ts` includes this group; the table test is tests/cliFactoryRunner.test.ts.
import type { CommandSpec } from './cliCommands'
import { FACTORY_OFF_NOTE } from './cliCommandsFactoryKit'
import { FACTORY_RUNNERS } from './factoryRunner'

const RUNNER_DETAILS = `Where an app's work orders run their agent and their commands (the "runner"). docker is the default and the only sealed one: a container with no host mounts but the app's folder, no way out but an allowlisting proxy that holds the model credential. wsl runs the work in a dedicated WSL distro (foreman-factory, set up by \`foreman factory runner wsl-setup\`) that sees only the work folder: it uses less memory than Docker Desktop, but it has unrestricted internet access and the model token is in the agent's environment, and its runs take turns (one at a time, whichever app). host runs everything directly on this computer, as you, with your own Claude login and no container: no sealing at all, and it needs --i-accept-no-sandbox. A host agent can even run this foreman command as you (it reads its token from the data folder), so it could approve, publish or change runners itself: choose host only for apps and plans you trust. On macOS and Linux host means this computer and wsl is refused.
With <app> and a runner it sets that app's; with --default and a runner it sets the factory's default, which every app without a setting of its own uses (a new factory starts on docker). With only <app> it shows that app's runner, and with nothing it shows the default and every app's. A change is recorded as a runner-set event. A work order that is running keeps its runner until its station ends; the next station uses the new one.
Work done on host or wsl says so in the work order's evidence ("Not sealed" or "Partly sealed") and in its pull request. \`foreman factory doctor\` checks the chosen runner, and no station starts until it passes. Exit codes: 0 done, 2 a missing or unusable option, 7 the factory is off or the runner can't be used here, 8 no such app. Never from an agent turn: an agent must not move its own app out of the box.
${FACTORY_OFF_NOTE}`

const SETUP_DETAILS = `Creates the WSL distro the wsl runner uses, once, and prints each step. It installs Ubuntu 24.04 as a distro named foreman-factory (your other distros are not touched), writes /etc/wsl.conf there with the Windows drives not mounted, Windows programs not runnable and the Windows PATH off, creates the users factory (runs the agent and the app) and factory-judge (uid 1999, runs the acceptance tests), installs Node and Claude Code at the versions the Docker image pins and the acceptance judge's runner, then stops the distro. It downloads several hundred megabytes and can take many minutes; progress is also written to <data folder>/factory/wsl-setup.log. Run it again to repair a distro that is half done. Windows only. Exit codes: 0 done, 1 a step failed (the reply says which), 7 the factory is off or this is not Windows. Never from an agent turn.
${FACTORY_OFF_NOTE}`

export const FACTORY_RUNNER_COMMANDS: CommandSpec[] = [
  {
    path: ['factory', 'runner'],
    group: 'work',
    summary: 'Show or set where an app’s factory work runs: docker (sealed), wsl or host',
    usage: 'foreman factory runner [<app> [docker|wsl|host]] [--default docker|wsl|host] [--i-accept-no-sandbox]',
    args: [
      { name: 'app', required: false, help: 'An app’s id, name or folder (all apps and the default when left out)' },
      { name: 'runner', required: false, help: 'docker, wsl or host (the app’s current runner is shown when left out)', choices: FACTORY_RUNNERS }
    ],
    options: {
      default: { type: 'string', value: '<runner>', choices: FACTORY_RUNNERS, help: 'Set the factory-wide default runner, for apps without a setting of their own' },
      'i-accept-no-sandbox': { type: 'boolean', help: 'Needed for host: you accept that the work is not sealed and runs on this computer as you' }
    },
    examples: ['foreman factory runner', 'foreman factory runner acme', 'foreman factory runner acme wsl', 'foreman factory runner acme host --i-accept-no-sandbox', 'foreman factory runner --default docker'],
    exitCodes: { 2: 'A missing or unusable option, or host without --i-accept-no-sandbox', 7: 'The factory is off, or the runner can’t be used here (wsl before wsl-setup, or off Windows)', 8: 'No such app' },
    details: RUNNER_DETAILS,
    tier: 'admin',
    noAssistant: 'where an app’s work runs is yours to choose: an agent must not move its own app out of the box'
  },
  {
    path: ['factory', 'runner', 'wsl-setup'],
    group: 'work',
    summary: 'Create and set up the foreman-factory WSL distro the wsl runner uses (Windows)',
    usage: 'foreman factory runner wsl-setup',
    args: [],
    options: {},
    examples: ['foreman factory runner wsl-setup'],
    exitCodes: { 1: 'A step failed', 7: 'The factory is off, or this is not Windows' },
    details: SETUP_DETAILS,
    tier: 'admin',
    noAssistant: 'it installs a Linux distribution on your computer'
  }
]
