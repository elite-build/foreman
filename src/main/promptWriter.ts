// Write a full prompt (docs/prompt-writer.md): the New workspace dialog's first message, turned into a better prompt by
// the model the workspace will start on, for that model, in one request, and a second after the person answers its
// questions. What can go wrong comes back as a reason, not an error, so the dialog says it in the person's language and
// leaves their text as it was.
import { existsSync } from 'node:fs'
import path from 'node:path'
import { missingPaths, parsePromptBriefAnswer, promptBriefMessage, promptBriefSystemPrompt, PROMPT_BRIEF_ANSWER_SCHEMA, PROMPT_SCOUT_TIMEOUT_MS } from '../shared/promptBrief'
import { parsePromptWriterAnswer, promptTargetFor, promptWriterInputProblem, promptWriterMessage, promptWriterSystemPrompt, PROMPT_WRITER_ANSWER_SCHEMA, PROMPT_WRITER_TIMEOUT_MS, type WritePromptInput, type WritePromptResult } from '../shared/promptWriter'

export interface PromptWriterRequest {
  system: string
  prompt: string
  schema: Record<string, unknown>
  agent: string
  model: string
  instance?: string
  // Read this repository folder, read only, before answering (the "repo" kind's first call); absent: no tools, an empty folder.
  repo?: { root: string }
  // How long the request may run before the agent's process is ended; the writer stops waiting sooner.
  killAfterMs?: number
}

export interface PromptWriterHost {
  privacyMode(): boolean
  locale(): string
  // One answer from that agent, model and account with no tools: null when it can't answer one here, or in privacy mode.
  draft(request: PromptWriterRequest): Promise<{ text: string } | null>
  // The folder of a repository on this computer, or null (unknown id, or no folder there any more).
  repoRoot(repoId: string): string | null
}

export async function writePrompt(host: PromptWriterHost, input: WritePromptInput, timeoutMs = PROMPT_WRITER_TIMEOUT_MS): Promise<WritePromptResult> {
  // Checked before anything about the request is built, and again by the host's draft.
  if (host.privacyMode()) return { status: 'failed', reason: 'privacy' }
  const problem = promptWriterInputProblem(input)
  if (problem === 'too-long') return { status: 'failed', reason: 'too-long' }
  if (problem === 'no-agent') return { status: 'failed', reason: 'no-agent' }
  const target = promptTargetFor(input.agent, input.model)
  if (problem || !target) return { status: 'failed', reason: 'invalid' }
  const clean: WritePromptInput = { request: input.request, agent: input.agent, model: input.model, ...(input.instance ? { instance: input.instance } : {}), ...(input.answers ? { answers: input.answers.map((a) => ({ question: a.question, answer: a.answer })) } : {}) }
  if (input.kind) return writeBrief(host, { ...clean, kind: input.kind, ...(input.repoId ? { repoId: input.repoId } : {}), ...(input.notes ? { notes: input.notes } : {}) }, target, timeoutMs)
  let timer: ReturnType<typeof setTimeout> | undefined
  // Promise.race doesn't cancel the request; the dialog drops an answer that comes after it stopped waiting.
  const timeout = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), timeoutMs)
  })
  try {
    const request: PromptWriterRequest = {
      system: promptWriterSystemPrompt(target),
      prompt: promptWriterMessage(clean, target, host.locale()),
      schema: PROMPT_WRITER_ANSWER_SCHEMA,
      agent: clean.agent,
      model: clean.model,
      ...(clean.instance ? { instance: clean.instance } : {})
    }
    const answer = await Promise.race([host.draft(request), timeout])
    if (answer === 'timeout') return { status: 'failed', reason: 'timeout' }
    if (!answer) return { status: 'failed', reason: host.privacyMode() ? 'privacy' : 'no-agent' }
    const parsed = parsePromptWriterAnswer(answer.text, clean)
    if (!parsed.ok) {
      console.warn(`Write prompt: the answer didn’t pass the check (${parsed.problem}).`)
      return { status: 'failed', reason: 'invalid' }
    }
    return parsed.result
  } catch (err) {
    console.warn('Write prompt:', err instanceof Error ? err.message : err)
    return { status: 'failed', reason: 'error' }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * The two kinds the dialog offers (promptBrief.ts). A repository read happens on the first call only, in the repository's
 * folder with read-only tools; the second call, after the person's answers, writes from the first call's notes with no
 * tools, so skipping or answering costs seconds, not another read. A repository the folder of which can't be found is
 * written as a plain rewrite.
 */
async function writeBrief(host: PromptWriterHost, input: WritePromptInput, target: NonNullable<ReturnType<typeof promptTargetFor>>, timeoutMs: number): Promise<WritePromptResult> {
  const root = input.kind === 'repo' && input.repoId ? host.repoRoot(input.repoId) : null
  const second = input.answers !== undefined
  // A second call without notes follows a first call that wasn't a repository read.
  const kind = input.kind === 'repo' && (second ? Boolean(input.notes) : Boolean(root)) ? 'repo' : 'rewrite'
  const clean: WritePromptInput = { ...input, kind }
  const reading = kind === 'repo' && !second
  const wait = reading ? Math.max(timeoutMs, PROMPT_SCOUT_TIMEOUT_MS) : timeoutMs
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), wait)
  })
  try {
    const request: PromptWriterRequest = {
      system: promptBriefSystemPrompt(target, kind, second),
      prompt: promptBriefMessage(clean, target, host.locale()),
      schema: PROMPT_BRIEF_ANSWER_SCHEMA,
      agent: clean.agent,
      model: clean.model,
      ...(clean.instance ? { instance: clean.instance } : {}),
      ...(reading && root ? { repo: { root }, killAfterMs: wait + 30_000 } : {})
    }
    const answer = await Promise.race([host.draft(request), timeout])
    if (answer === 'timeout') return { status: 'failed', reason: 'timeout' }
    if (!answer) return { status: 'failed', reason: host.privacyMode() ? 'privacy' : 'no-agent' }
    const parsed = parsePromptBriefAnswer(answer.text, clean)
    if (!parsed.ok) {
      console.warn(`Write prompt: the answer didn’t pass the check (${parsed.problem}).`)
      return { status: 'failed', reason: 'invalid' }
    }
    // A path the brief names that isn't in the repository was made up: the person never sees it.
    if (parsed.result.status === 'draft' && kind === 'repo' && root) {
      const missing = missingPaths(parsed.result.prompt, clean.request, (p) => existsSync(path.join(root, p)))
      if (missing.length) {
        console.warn(`Write prompt: the brief names files the repository doesn’t have (${missing.slice(0, 3).join(', ')}).`)
        return { status: 'failed', reason: 'invalid' }
      }
    }
    return parsed.result
  } catch (err) {
    console.warn('Write prompt:', err instanceof Error ? err.message : err)
    return { status: 'failed', reason: 'error' }
  } finally {
    clearTimeout(timer)
  }
}
