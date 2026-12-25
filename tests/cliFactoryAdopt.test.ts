// The adopted-repository commands' table and tiers (docs/research/software-factory-adopt.md §2): every one of them that writes is
// admin and never an agent's.
import { describe, expect, it } from 'vitest'
import { factoryAdoptRunners } from '../src/cli/commands/factoryAdopt'
import { FACTORY_ADOPT_METHODS } from '../src/main/cli/factoryAdopt'
import { commandName } from '../src/shared/cliCommands'
import { FACTORY_ADOPT_COMMANDS } from '../src/shared/cliCommandsFactoryAdopt'

describe('factory adopt commands', () => {
  it('each has a runner', () => {
    expect(Object.keys(factoryAdoptRunners).sort()).toEqual(FACTORY_ADOPT_COMMANDS.map(commandName).sort())
  })

  it('adopt is admin and never the assistant’s', () => {
    const [adopt] = FACTORY_ADOPT_COMMANDS
    expect(adopt.tier).toBe('admin')
    expect(adopt.noAssistant).toBeTruthy()
    expect(FACTORY_ADOPT_METHODS['factory-adopt'].tier).toBe('admin')
  })
})
