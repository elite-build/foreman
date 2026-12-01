// The GitHub, Linear, Notion, Slack, Langfuse and sandbox services' marks on their brand tiles (lucide has no brand icons), and
// a hosted MCP server's: its initials, as Langfuse's is, until there are icons for each.
import { Server } from 'lucide-react'
import type { IntegrationService } from '../../../../../shared/integrations'
import { GithubMark } from '../../GitlabMark'

const LINEAR_PATH =
  'M1.2 9.6l5.2 5.2A7 7 0 0 1 1.2 9.6zM1 7.5l7.5 7.5c.6 0 1.2-.1 1.8-.3L1.3 5.7c-.2.6-.3 1.2-.3 1.8zm.9-3.1l9.7 9.7c.5-.3.9-.6 1.3-1L2.9 3.1c-.4.4-.7.8-1 1.3zM4 2.2A7 7 0 0 1 13.8 12L4 2.2z'

function LinearGlyph({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden focusable="false">
      <path fill="currentColor" d={LINEAR_PATH} />
    </svg>
  )
}

// Notion's mark: an N on a page.
function NotionGlyph({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden focusable="false">
      <path fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" d="M2.4 3.1l8.4-.7 2.8 2v9.2l-8.7.6-2.5-2.4z" />
      <path fill="currentColor" d="M5.3 5.7h1.3l2.9 4.2V5.7h1.2v5.6H9.5L6.5 7v4.3H5.3z" />
    </svg>
  )
}

function SlackGlyph({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden focusable="false">
      <g fill="currentColor">
        <rect x="6" y="1" width="2.6" height="6.2" rx="1.3" />
        <rect x="7.4" y="8.8" width="2.6" height="6.2" rx="1.3" />
        <rect x="1" y="7.4" width="6.2" height="2.6" rx="1.3" />
        <rect x="8.8" y="6" width="6.2" height="2.6" rx="1.3" />
      </g>
    </svg>
  )
}

// Vercel's mark: a triangle.
function VercelGlyph({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden focusable="false">
      <path fill="currentColor" d="M8 2l7 12H1z" />
    </svg>
  )
}

export const SERVICE_NAMES: Record<IntegrationService, string> = { github: 'GitHub', linear: 'Linear', notion: 'Notion', slack: 'Slack', langfuse: 'Langfuse', vercel: 'Vercel', docker: 'Docker', e2b: 'E2B', daytona: 'Daytona' }

// Docker: a stack of containers. E2B, Daytona and Langfuse: their initials (their marks aren't simple shapes).
function DockerGlyph({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden focusable="false">
      <g fill="currentColor">
        <rect x="2" y="7" width="3" height="3" rx="0.5" />
        <rect x="5.5" y="7" width="3" height="3" rx="0.5" />
        <rect x="9" y="7" width="3" height="3" rx="0.5" />
        <rect x="5.5" y="3.5" width="3" height="3" rx="0.5" />
        <path d="M1 11h13.5c-.6 2-2.6 3-5.5 3H5c-2 0-3.4-1.1-4-3z" />
      </g>
    </svg>
  )
}

function InitialsGlyph({ size, text }: { size: number; text: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden focusable="false">
      <text x="8" y="11.5" textAnchor="middle" fontSize={text.length > 2 ? 6.5 : 9} fontWeight="700" fontFamily="system-ui, sans-serif" fill="currentColor">
        {text}
      </text>
    </svg>
  )
}

function glyphFor(service: IntegrationService, glyph: number) {
  switch (service) {
    case 'github':
      return <GithubMark size={glyph} />
    case 'linear':
      return <LinearGlyph size={glyph} />
    case 'notion':
      return <NotionGlyph size={glyph} />
    case 'vercel':
      return <VercelGlyph size={glyph} />
    case 'docker':
      return <DockerGlyph size={glyph} />
    case 'e2b':
      return <InitialsGlyph size={glyph} text="E2B" />
    case 'daytona':
      return <InitialsGlyph size={glyph} text="D" />
    case 'langfuse':
      return <InitialsGlyph size={glyph} text="LF" />
    default:
      return <SlackGlyph size={glyph} />
  }
}

export function ServiceMark({ service, size = 18 }: { service: IntegrationService; size?: number }) {
  const glyph = Math.round(size * 0.64)
  return (
    <span className={`int-mark ${service}`} style={{ width: size, height: size }} aria-hidden>
      {glyphFor(service, glyph)}
    </span>
  )
}

/** "Notion" → "No", "Acme Docs" → "AD": the letters a hosted MCP server's tile shows. */
export function mcpInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean)
  if (words.length > 1) return words.slice(0, 2).map((w) => Array.from(w)[0].toUpperCase()).join('')
  const letters = Array.from(words[0] ?? '?')
  return `${letters[0].toUpperCase()}${(letters[1] ?? '').toLowerCase()}`
}

/** A hosted MCP server's tile: its initials. */
export function McpMark({ name, size = 18 }: { name: string; size?: number }) {
  return (
    <span className="int-mark" style={{ width: size, height: size }} aria-hidden>
      <InitialsGlyph size={Math.round(size * 0.64)} text={mcpInitials(name)} />
    </span>
  )
}

/** The MCP servers section's tile: a server. */
export function McpServersMark({ size = 18 }: { size?: number }) {
  return (
    <span className="int-mark" style={{ width: size, height: size }} aria-hidden>
      <Server size={Math.round(size * 0.64)} aria-hidden />
    </span>
  )
}
