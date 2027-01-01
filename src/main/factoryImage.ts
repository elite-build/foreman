// The factory's one image, foreman-factory-node:<hash> (docs/research/software-factory-impl-2.md D23 and §3.5). It is built from
// resources/factory/node.Dockerfile on stdin with no build context, so a remote daemon would get only the file; the tag is the
// file's hash, so editing the file builds a new image the next time the doctor runs. The doctor tests the image and pins its ID.
import { createHash } from 'node:crypto'
import type { DockerCli } from './cloud/dockerProvider'
import dockerfileText from '../../resources/factory/node.Dockerfile?raw'

// Normalized, so a checkout with CRLF line endings hashes (and builds) the same.
export const FACTORY_DOCKERFILE = dockerfileText.replace(/\r\n/g, '\n')

export const FACTORY_IMAGE_REPO = 'foreman-factory-node'

/** The image tag for a Dockerfile: changing the file makes a new tag. */
export function factoryImageTag(text: string = FACTORY_DOCKERFILE): string {
  return `${FACTORY_IMAGE_REPO}:${createHash('sha256').update(text).digest('hex').slice(0, 12)}`
}

/** The `ARG NAME=value` defaults of a Dockerfile: the versions the image is built with. */
export function dockerfileArgs(text: string = FACTORY_DOCKERFILE): Record<string, string> {
  const out: Record<string, string> = {}
  for (const m of text.matchAll(/^ARG\s+([A-Z][A-Z0-9_]*)=(\S*)\s*$/gm)) out[m[1]] = m[2]
  return out
}

/** The Claude Code version the image installs (the one Foreman's pinned Agent SDK bundles; a test checks it). */
export const FACTORY_CLAUDE_CODE_VERSION = dockerfileArgs().CLAUDE_CODE_VERSION

// One build per daemon at a time, shared by every caller.
const builds = new Map<string, Promise<string>>()

function lastLines(text: string, n = 12): string {
  return text.trim().split(/\r?\n/).slice(-n).join('\n')
}

/**
 * The factory image on this daemon, built from the Dockerfile the first time (minutes: it downloads Chromium and Electron;
 * its output goes to onOutput). Resolves to the tag. `daemon` keys the in-flight build: pass something that tells daemons apart.
 */
export function ensureFactoryImage(cli: DockerCli, onOutput?: (chunk: string) => void, daemon = 'default', text: string = FACTORY_DOCKERFILE): Promise<string> {
  const tag = factoryImageTag(text)
  const key = `${daemon}|${tag}`
  let build = builds.get(key)
  if (!build) {
    build = buildImage(cli, tag, text, onOutput).finally(() => builds.delete(key))
    builds.set(key, build)
  }
  return build
}

async function buildImage(cli: DockerCli, tag: string, text: string, onOutput?: (chunk: string) => void): Promise<string> {
  const have = await cli.run(['image', 'inspect', '--format', '{{.Id}}', tag])
  if (have.code === 0) return tag
  onOutput?.(`Building the factory’s image ${tag} on this Docker daemon (the first time takes several minutes).\n`)
  // From stdin with no build context.
  const r = await cli.run(['build', '--progress=plain', '-t', tag, '-'], { input: text, onOutput })
  if (r.code !== 0) throw new Error(`Couldn’t build the factory image ${tag}:\n${lastLines(r.stderr)}`)
  return tag
}
