// `foreman factory …`, the adopted-repository group (docs/research/software-factory-adopt.md §2): the software factory working
// on an existing repository. `cliCommandsFactory.ts` includes it; the table test is tests/cliFactoryAdopt.test.ts.
import type { CommandSpec } from './cliCommands'
import { FACTORY_OFF_NOTE } from './cliCommandsFactoryKit'

const ADOPT_DETAILS = `Copies one branch of an existing repository into Foreman's data folder and starts its line: Copy, Profile, your confirmation of the profile, Baseline, your request, Shape and your approval. Only that branch's commits come across, never the working tree: not uncommitted or untracked files, not .env or other ignored files, not other branches, stashes, hooks or git config. Nothing is written to the source.
Give a GitHub repository with --repo (and --account for a private one, naming the gh account) or a repository on this computer with --from. It is refused when the branch holds links, submodules, more than 50,000 files or 2 GB, or what looks like a secret: the repository's own .gitleaks.toml is used when gitleaks is installed, else Foreman's own patterns. The refusal names files and never what matched; --not-secret names the ones that are test fixtures.
Where the work runs is \`foreman factory runner\`'s to choose. Exit codes: 0 adopted, 2 a missing or unusable option, 7 refused, or the factory is off. Never from an agent turn.
${FACTORY_OFF_NOTE}`

export const FACTORY_ADOPT_COMMANDS: CommandSpec[] = [
  {
    path: ['factory', 'adopt'],
    group: 'work',
    summary: 'Start the software factory on an existing repository',
    usage: 'foreman factory adopt <name> (--repo <owner/name> | --from <folder>) [--base <branch>] [--account <gh account>] [--not-secret <paths>] [--limit <usd>] [--turns <n>]',
    args: [{ name: 'name', required: true, help: 'What to call the app' }],
    options: {
      repo: { type: 'string', value: '<owner/name>', help: 'A GitHub repository' },
      from: { type: 'string', value: '<folder>', help: 'A repository on this computer' },
      base: { type: 'string', value: '<branch>', help: 'The branch work starts from and pull requests target', default: 'main' },
      account: { type: 'string', value: '<account>', help: 'The gh account a private GitHub repository is read with' },
      'not-secret': { type: 'string', value: '<paths>', help: 'Comma-separated files the secret scan flagged that hold no secret' },
      limit: { type: 'string', value: '<usd>', help: 'Spending limit for the whole app, in US dollars (API-key mode)', default: '25' },
      turns: { type: 'string', value: '<n>', help: 'Limit for the whole app, in model calls (subscription mode; the default is 1500)' }
    },
    examples: ['foreman factory adopt foreman --repo elite-build/foreman --account me', 'foreman factory adopt shop --from ~/code/shop --base main'],
    exitCodes: { 2: 'A missing or unusable option', 7: 'Refused (the reason is printed), or the factory is off' },
    details: ADOPT_DETAILS,
    tier: 'admin',
    noAssistant: 'it copies a repository of yours into the factory, which is yours to decide'
  }
]
