// Antigravity full adapter: drives `agy acp` (Antigravity's built-in ACP server since 1.5.0)
// through the shared ACP transport, with Antigravity's own sign-in, update, version check,
// Gemini API-key selection and standing-instruction formatting.
import { methods as acpMethods } from '@agentclientprotocol/sdk/unstable'
import { existsSync } from 'node:fs'
import { binariesFor, catalogAgent } from '../../../shared/agentCatalog'
import { olderThan, parseVersion, updateArgs } from '../../../shared/agentVersions'
import { shellQuote } from '../../platform'
import { createAcpDriver, type AcpAgentConfig, type AcpCommand, type AcpConnector } from '../acp'
import { recordAcpReported, type LaunchEnv } from '../acp/catalogDrivers'
import { findBinary, launchFor } from '../catalogDetect'
import type { AgentDriver } from '../types'

const EXPECTED_SERVER = 'Antigravity ACP Server'
const MIN_SERVER_VERSION = '1.5.0'
const AGY_AUTH_TIMEOUT_MS = 20_000

/**
 * Whether to select Antigravity's Gemini API key method: only in API-key mode (Foreman leaves GEMINI_API_KEY in the
 * environment then, and strips it for Login) and when `agy acp` offers it. Without this agy keeps its saved Google sign-in
 * even with a key set; selecting it lasts for that process only and changes nothing in agy's own settings.
 */
export function agyUsesApiKey(init: { authMethods?: unknown[] | null }, env: Record<string, string | undefined>): boolean {
  if (!env.GEMINI_API_KEY?.trim()) return false
  return (init.authMethods ?? []).some((m) => (m as { id?: unknown } | null)?.id === 'gemini-api-key')
}

export function checkAgyServer(info: { name: string; version: string } | undefined | null): string | undefined {
  if (!info) return undefined
  if (info.name !== EXPECTED_SERVER) {
    return `Antigravity: Foreman expected the ${EXPECTED_SERVER} program here, but this one says it is ${info.name || 'unnamed'}. It may not behave as expected.`
  }
  if (!parseVersion(info.version) || olderThan(info.version, MIN_SERVER_VERSION)) {
    return `Antigravity: ${EXPECTED_SERVER} ${info.version} is older than ${MIN_SERVER_VERSION}, the configured minimum version. If something fails, update it.`
  }
  return undefined
}

export function agyCommand(executablePath?: string, launchEnv?: LaunchEnv): AcpCommand {
  const agent = catalogAgent('antigravity')
  const env: LaunchEnv = launchEnv ?? { path: process.env.PATH ?? process.env.Path ?? '', platform: process.platform, pathExt: process.env.PATHEXT, exists: existsSync }
  const names = agent ? binariesFor(agent, env.platform) : ['agy']
  const file = executablePath?.trim() || findBinary(names, env) || names[0]
  return launchFor(file, ['acp'], env.platform)
}

export function antigravityAcpConfig(options: { connect?: AcpConnector; launchEnv?: LaunchEnv } = {}): AcpAgentConfig {
  return {
    kind: 'antigravity',
    label: 'Antigravity',
    command: (executablePath) => agyCommand(executablePath, options.launchEnv),
    connect: options.connect,
    reported: (info) => recordAcpReported('antigravity', info),
    checkAgent: (init) => checkAgyServer(init.agentInfo),
    afterInitialize: async (agent, init, env) => {
      if (!agyUsesApiKey(init, env)) return
      let timer: NodeJS.Timeout | undefined
      const timeout = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error('Antigravity didn’t accept your Gemini API key in time.')), AGY_AUTH_TIMEOUT_MS)))
      try {
        await Promise.race([agent.request(acpMethods.agent.authenticate, { methodId: 'gemini-api-key' }), timeout])
      } finally {
        clearTimeout(timer)
      }
    },
    // It follows plain text and treats an embedded resource as something to look up, so the instructions go as text.
    instructions: (text) => [
      { type: 'text', text: `Standing instructions from Foreman. Follow them for this whole session:\n<foreman_standing_instructions>\n${text.trim()}\n</foreman_standing_instructions>` }
    ]
  }
}

const baseDriver = createAcpDriver(antigravityAcpConfig())

export const antigravityDriver: AgentDriver = {
  ...baseDriver,
  signInCommand: (executablePath) => `${shellQuote(executablePath || 'agy')} login`,
  updateCommand: (executablePath) => `${shellQuote(executablePath || 'agy')} ${(updateArgs('antigravity') ?? ['update']).join(' ')}`
}
