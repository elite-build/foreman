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

  it('request and refresh are open to agents, as order add is', () => {
    expect(FACTORY_ADOPT_METHODS['factory-request'].tier).toBe('act')
    expect(FACTORY_ADOPT_METHODS['factory-refresh'].tier).toBe('act')
  })

  it('the rest are admin and never the assistant’s', () => {
    for (const name of FACTORY_ADOPT_COMMANDS.map(commandName).filter((n) => n !== 'factory request' && n !== 'factory refresh')) {
      const spec = FACTORY_ADOPT_COMMANDS.find((c) => commandName(c) === name)!
      expect(spec.tier, name).toBe('admin')
      expect(spec.noAssistant, name).toBeTruthy()
      expect(FACTORY_ADOPT_METHODS[name.replace(' ', '-')].tier, name).toBe('admin')
    }
  })
})
