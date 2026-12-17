// Write a full prompt, the two kinds the dialog offers (docs/prompt-writer.md, "The kinds"): a simple rewrite and a brief
// written after reading the repository. The system prompts name no roles or models, the examples pass the strict check,
// the check reads an answer that follows the agent's note about what it read, a brief that names a file the repository
// doesn't have is refused, and the second call writes from the first call's notes without reading again.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { writePrompt, type PromptWriterHost } from '../src/main/promptWriter'
import {
  missingPaths,
  parsePromptBriefAnswer,
  pathsNamed,
  promptBriefAnswer,
  promptBriefMessage,
  promptBriefSystemPrompt,
  PROMPT_BRIEF_EXAMPLES,
  PROMPT_KINDS,
  PROMPT_SCOUT_TIMEOUT_MS
} from '../src/shared/promptBrief'
import { promptTargetFor, promptWriterInputProblem, PROMPT_WRITER_LIMITS, type PromptProfile, type WritePromptInput } from '../src/shared/promptWriter'

const PROFILES: PromptProfile[] = ['haiku', 'sonnet', 'opus', 'fable', 'luna', 'terra', 'sol', 'astra']
const sonnet = promptTargetFor('claude', 'claude-sonnet-5-5')!
const sol = promptTargetFor('codex', 'gpt-6.2-sol')!
const input = (extra: Partial<WritePromptInput> = {}): WritePromptInput => ({ request: 'the csv export is slow', agent: 'claude', model: 'claude-sonnet-5-5', kind: 'repo', repoId: 'r1', ...extra })

describe('the system prompts', () => {
  it('ask for no roles, models or subagents, for every model and both kinds, and fit the command line', () => {
    for (const profile of PROFILES) {
      const family = ['luna', 'terra', 'sol', 'astra'].includes(profile) ? 'codex' : 'claude'
      for (const kind of PROMPT_KINDS) {
        const prompt = promptBriefSystemPrompt({ family, profile }, kind)
        // They tell the writer to name none; nothing in them tells it how to start a subagent or on which model.
        expect(prompt, `${profile} ${kind}`).not.toMatch(/spawn|subagent with|with model|\bRoles?:/i)
        expect(JSON.stringify(prompt).length).toBeLessThan(26_000)
      }
    }
  })

  it('give the rewrite no repository and the repository kind read-only tools, and the second call none', () => {
    expect(promptBriefSystemPrompt(sonnet, 'rewrite')).toContain("you can't see the repository")
    expect(promptBriefSystemPrompt(sonnet, 'rewrite')).not.toContain('read-only tools')
    const first = promptBriefSystemPrompt(sonnet, 'repo')
    expect(first).toContain('read-only tools')
    expect(first).toContain('"notes"')
    const final = promptBriefSystemPrompt(sonnet, 'repo', true)
    expect(final).toContain('You have no tools now')
    expect(final).toContain('"final" is true')
    expect(final).not.toContain('Spend about a minute')
  })

  it('show each model the examples of its own family and kind, as the message and the answer it would send', () => {
    const prompt = promptBriefSystemPrompt(sol, 'repo')
    for (const e of PROMPT_BRIEF_EXAMPLES.filter((x) => x.kind === 'repo' && x.target.family === 'codex')) {
      expect(prompt).toContain(`${promptBriefMessage(e.input, e.target, 'en')}\n${promptBriefAnswer(e.answer)}`)
    }
    // Claude's examples are not shown to Codex.
    expect(prompt).not.toContain(promptBriefMessage(PROMPT_BRIEF_EXAMPLES[0].input, PROMPT_BRIEF_EXAMPLES[0].target, 'en'))
  })
})

describe('the worked examples', () => {
  it('pass the check they teach, on the input they answer', () => {
    for (const e of PROMPT_BRIEF_EXAMPLES) {
      expect(parsePromptBriefAnswer(promptBriefAnswer(e.answer), e.input), JSON.stringify(e.input)).toMatchObject({ ok: true })
    }
  })

  it('keep a repository read’s notes, and only for that kind', () => {
    const ask = PROMPT_BRIEF_EXAMPLES.find((e) => e.kind === 'repo' && e.answer.status === 'ask')!
    expect(parsePromptBriefAnswer(promptBriefAnswer(ask.answer), ask.input)).toMatchObject({ ok: true, result: { status: 'ask', notes: expect.stringContaining('exportReport()') } })
    const rewrite = parsePromptBriefAnswer(promptBriefAnswer(ask.answer), { ...ask.input, kind: 'rewrite' }) as { ok: true; result: { notes?: string } }
    expect(rewrite.ok).toBe(true)
    expect(rewrite.result.notes).toBeUndefined()
  })
})

describe('the message', () => {
  it('is one JSON object; answers mark the call final and notes ride along', () => {
    expect(JSON.parse(promptBriefMessage(input(), sonnet, 'de'))).toEqual({ request: 'the csv export is slow', target: 'sonnet', locale: 'de', kind: 'repo' })
    expect(JSON.parse(promptBriefMessage(input({ answers: [], notes: 'It is in src/a.ts.' }), sonnet, 'de'))).toEqual({
      request: 'the csv export is slow',
      target: 'sonnet',
      locale: 'de',
      kind: 'repo',
      answers: [],
      final: true,
      notes: 'It is in src/a.ts.'
    })
  })
})

describe('the check', () => {
  const draft = (prompt: string) => promptBriefAnswer({ status: 'draft', prompt })
  const first = input({ kind: 'rewrite' })
  const second = input({ kind: 'rewrite', answers: [] })

  it('reads an answer that follows the agent’s note about what it read', () => {
    const text = `I've read the export code.\n\n${draft('the csv export is slow\n\nIt finishes in under 5 seconds.')}`
    expect(parsePromptBriefAnswer(text, first)).toMatchObject({ ok: true, result: { status: 'draft' } })
    // And one with a word after it, or a space inside the brace.
    expect(parsePromptBriefAnswer(`${text}\n\nDone.`, first)).toMatchObject({ ok: true })
    expect(parsePromptBriefAnswer(text.replace('{"version"', '{ "version"'), first)).toMatchObject({ ok: true })
  })

  it('refuses a question on the second call, an unknown status, a lost request and a blank to fill', () => {
    const ask = promptBriefAnswer({ status: 'ask', questions: [{ question: 'Which?', options: ['A', 'B'], multi: null }] })
    expect(parsePromptBriefAnswer(ask, first)).toMatchObject({ ok: true })
    expect(parsePromptBriefAnswer(ask, second)).toMatchObject({ ok: false, problem: 'asked again' })
    expect(parsePromptBriefAnswer(promptBriefAnswer({ status: 'unchanged' }), first)).toMatchObject({ ok: false })
    expect(parsePromptBriefAnswer(draft('something else entirely'), first)).toMatchObject({ ok: false, problem: 'draft lost the request' })
    expect(parsePromptBriefAnswer(draft('the csv export is slow\n\nIt is in [paste the file name here]'), first)).toMatchObject({ ok: false, problem: 'draft leaves a blank' })
    expect(parsePromptBriefAnswer('not json at all', first)).toMatchObject({ ok: false, problem: 'not JSON' })
    expect(parsePromptBriefAnswer(JSON.stringify({ version: 3, status: 'draft' }), first)).toMatchObject({ ok: false, problem: 'unknown version' })
  })

  it('takes a bare draft only after the person answered, when its first line carries the request', () => {
    const bare = 'the csv export is slow\n\nIt finishes in under 5 seconds.'
    expect(parsePromptBriefAnswer(bare, first)).toMatchObject({ ok: false })
    expect(parsePromptBriefAnswer(bare, second)).toMatchObject({ ok: true, result: { status: 'draft', prompt: bare } })
  })

  it('cuts notes to the limit rather than losing the answer', () => {
    const ask = promptBriefAnswer({ status: 'ask', questions: [{ question: 'Which?', options: ['A', 'B'], multi: null }], notes: 'x'.repeat(PROMPT_WRITER_LIMITS.notes + 400) })
    const result = parsePromptBriefAnswer(ask, input()) as { ok: true; result: { notes: string } }
    expect(result.result.notes).toHaveLength(PROMPT_WRITER_LIMITS.notes)
  })
})

describe('the paths a brief names', () => {
  it('finds repository paths with directories and an extension, and not URLs, versions or bare names', () => {
    const text = 'See src/main/index.ts:233 and `mobile/app/changes/[computerId]/[workspaceId].tsx`, (docs/ai-employees.md). Not https://example.com/a/b.html, 1.5/2.0, and/or, or employees.css. Also ./tests/a.test.ts.'
    expect(pathsNamed(text).sort()).toEqual(['docs/ai-employees.md', 'mobile/app/changes/[computerId]/[workspaceId].tsx', 'src/main/index.ts', 'tests/a.test.ts'])
  })

  it('reports those the repository lacks, leaving out the ones the person’s own words name', () => {
    const exists = (p: string) => p === 'src/a.ts'
    expect(missingPaths('Start in src/a.ts and src/b.ts, and src/c.ts.', 'fix src/c.ts', exists)).toEqual(['src/b.ts'])
  })
})

describe('the input', () => {
  it('refuses a kind that is neither, a repository id that isn’t text and notes past the limit', () => {
    expect(promptWriterInputProblem(input())).toBeNull()
    expect(promptWriterInputProblem(input({ kind: 'full' as never }))).toBe('invalid')
    expect(promptWriterInputProblem(input({ repoId: '' }))).toBe('invalid')
    expect(promptWriterInputProblem(input({ answers: [], notes: 'x'.repeat(PROMPT_WRITER_LIMITS.notes + 1) }))).toBe('invalid')
  })
})

describe('writePrompt, the two kinds', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })
  // A repository with one file, src/export.ts.
  const repo = () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'brief-repo-'))
    dirs.push(root)
    mkdirSync(path.join(root, 'src'))
    writeFileSync(path.join(root, 'src', 'export.ts'), '')
    return root
  }
  const host = (draft: PromptWriterHost['draft'], root: string | null): PromptWriterHost => ({ privacyMode: () => false, locale: () => 'en', draft, repoRoot: () => root })
  const draftOf = (prompt: string) => ({ text: promptBriefAnswer({ status: 'draft', prompt }) })

  it('reads the repository on the first call: its folder, the kind’s prompt, the schema, and a wait for the read', async () => {
    const root = repo()
    const send = vi.fn<PromptWriterHost['draft']>(async () => draftOf('the csv export is slow\n\nIt is exportReport() in src/export.ts.'))
    expect(await writePrompt(host(send, root), input(), 1000)).toMatchObject({ status: 'draft' })
    expect(send.mock.calls[0][0]).toMatchObject({ repo: { root }, agent: 'claude', model: 'claude-sonnet-5-5', killAfterMs: PROMPT_SCOUT_TIMEOUT_MS + 30_000 })
    expect(send.mock.calls[0][0].system).toBe(promptBriefSystemPrompt(sonnet, 'repo'))
  })

  it('refuses a brief that names a file the repository doesn’t have, and says nothing of one it does', async () => {
    const root = repo()
    const made = vi.fn<PromptWriterHost['draft']>(async () => draftOf('the csv export is slow\n\nIt is exportReport() in src/exporter.ts.'))
    expect(await writePrompt(host(made, root), input(), 1000)).toMatchObject({ status: 'failed', reason: 'invalid' })
  })

  it('asks with notes, then writes from them with no repository read and no tools', async () => {
    const root = repo()
    const questions = [{ question: 'Which?', options: ['A', 'B'], multi: null }]
    const send = vi
      .fn<PromptWriterHost['draft']>()
      .mockResolvedValueOnce({ text: promptBriefAnswer({ status: 'ask', questions, notes: 'It is in src/export.ts:40.' }) })
      .mockResolvedValueOnce(draftOf('the csv export is slow\n\nIt is in src/export.ts.'))
    const h = host(send, root)
    expect(await writePrompt(h, input(), 1000)).toMatchObject({ status: 'ask', notes: 'It is in src/export.ts:40.' })
    expect(await writePrompt(h, input({ answers: [], notes: 'It is in src/export.ts:40.' }), 1000)).toMatchObject({ status: 'draft' })
    expect(send.mock.calls[1][0].repo).toBeUndefined()
    expect(send.mock.calls[1][0].system).toBe(promptBriefSystemPrompt(sonnet, 'repo', true))
    expect(JSON.parse(send.mock.calls[1][0].prompt)).toMatchObject({ final: true, notes: 'It is in src/export.ts:40.' })
  })

  it('writes a rewrite with no repository, and a repository kind with no folder as a rewrite', async () => {
    const send = vi.fn<PromptWriterHost['draft']>(async () => draftOf('the csv export is slow\n\nIt finishes under 5 seconds.'))
    expect(await writePrompt(host(send, repo()), input({ kind: 'rewrite' }), 1000)).toMatchObject({ status: 'draft' })
    expect(send.mock.calls[0][0].repo).toBeUndefined()
    expect(send.mock.calls[0][0].system).toBe(promptBriefSystemPrompt(sonnet, 'rewrite'))
    expect(await writePrompt(host(send, null), input(), 1000)).toMatchObject({ status: 'draft' })
    expect(send.mock.calls[1][0].repo).toBeUndefined()
    expect(send.mock.calls[1][0].system).toBe(promptBriefSystemPrompt(sonnet, 'rewrite'))
  })

  it('says why when it fails, as the older kind does', async () => {
    const rewrite = input({ kind: 'rewrite' })
    expect(await writePrompt(host(async () => null, null), rewrite, 1000)).toMatchObject({ status: 'failed', reason: 'no-agent' })
    expect(await writePrompt(host(async () => ({ text: 'nope' }), null), rewrite, 1000)).toMatchObject({ status: 'failed', reason: 'invalid' })
    expect(
      await writePrompt(
        host(async () => {
          throw new Error('boom')
        }, null),
        rewrite,
        1000
      )
    ).toMatchObject({ status: 'failed', reason: 'error' })
  })
})
