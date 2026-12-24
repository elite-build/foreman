// An employee's questions with recommended answers (shared/asks.ts, docs/ai-employees.md §6.4, §15): options with what
// they mean, the asker's pick and why, several picks, several questions in one ask, and the shapes stored before.
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ForemanDb, SCHEMA_VERSION } from '../src/main/db'
import { answerFrom, askItem, askItemProblems, askOptions, canFillRecommended, fillRecommended } from '../src/shared/asks'
import { askPersonItems, EMPLOYEE_TOOLS } from '../src/shared/employeeTools'
import { continuationMessage, taskAskItems } from '../src/shared/employeeWork'
import { checkQuestions, normalizeAsks, questionState, type Project } from '../src/shared/projects'
import { tempDir } from './helpers'

const opened: ForemanDb[] = []
afterEach(() => {
  for (const db of opened.splice(0)) db.close()
})

describe('asks: options and the recommendation', () => {
  it('takes plain strings and {label, detail}, dropping empty and repeated labels', () => {
    expect(askOptions(['A', '  ', { label: 'B', detail: ' what B means ' }, 'a', { label: '' }, 7])).toEqual([{ label: 'A' }, { label: 'B', detail: 'what B means' }])
  })

  it('keeps a recommendation only when it names one of the options, with its reason', () => {
    expect(askItem({ question: 'Q', options: ['A', 'B'], recommended: 1, why_recommended: 'cheaper' })).toEqual({ question: 'Q', options: [{ label: 'A' }, { label: 'B' }], recommended: 1, whyRecommended: 'cheaper' })
    expect(askItem({ question: 'Q', options: ['A'], recommended: 3, why_recommended: 'x' })).toEqual({ question: 'Q', options: [{ label: 'A' }] })
    // Several picks need at least two options.
    expect(askItem({ question: 'Q', options: ['A'], multi: true }).multi).toBeUndefined()
    expect(askItem({ question: 'Q', options: ['A', 'B'], multi: true }).multi).toBe(true)
  })

  it('tells the model what to fix: a pick outside the options, a pick without why, several picks of one option', () => {
    expect(askItemProblems({ question: 'Q', options: ['A'], recommended: 2, why_recommended: 'x' }, 1)[0]).toMatch(/recommends option 2/)
    expect(askItemProblems({ question: 'Q', options: ['A', 'B'], recommended: 0 }, 2)[0]).toMatch(/Question 2 recommends an option without why_recommended/)
    expect(askItemProblems({ question: 'Q', options: ['A'], multi: true }, 1)[0]).toMatch(/several picks/)
    expect(askItemProblems({ question: 'Q', options: ['A', 'B'], recommended: 0, why_recommended: 'it is' }, 1)).toEqual([])
  })

  it('answers with the labels picked and the person’s words', () => {
    const item = askItem({ question: 'Q', options: ['A', 'B', 'C'], multi: true })
    expect(answerFrom(item, ['0', '2'], '')).toBe('A, C')
    expect(answerFrom(item, ['1', 'own'], 'and D')).toBe('B, and D')
    // Words typed without "own" picked don't go with an answer that has options.
    expect(answerFrom(item, ['1'], 'stray')).toBe('B')
    expect(answerFrom(askItem({ question: 'Q', options: [] }), [], ' mine ')).toBe('mine')
  })

  it('“Use her picks for the rest” fills only the questions still unanswered, and only where she recommends', () => {
    const items = [askItem({ question: 'Q1', options: ['A', 'B'], recommended: 0, why_recommended: 'x' }), askItem({ question: 'Q2', options: ['C', 'D'], recommended: 1, why_recommended: 'y' }), askItem({ question: 'Q3', options: ['E'] })]
    const answered = (i: number) => i === 0
    expect(canFillRecommended(items, answered)).toBe(true)
    // Q1 was answered with B: it stays B, though she recommends A. Q3 has no recommendation and stays empty.
    expect(fillRecommended(items, { 0: ['1'] }, answered)).toEqual({ 0: ['1'], 1: ['1'] })
    expect(canFillRecommended(items, (i) => i < 2)).toBe(false)
  })
})

describe('asks: ask_person and project_questions', () => {
  it('ask_person takes one question or several (at most 10), never both', () => {
    expect(askPersonItems({ question: 'Which day?', options: ['Tue', { label: 'Thu', detail: 'like 2.3' }], recommended: 1, why_recommended: 'the checklist says so' })).toEqual([
      { question: 'Which day?', options: [{ label: 'Tue' }, { label: 'Thu', detail: 'like 2.3' }], recommended: 1, whyRecommended: 'the checklist says so' }
    ])
    expect(askPersonItems({ questions: [{ question: 'One?' }, { question: 'Two?', options: ['x', 'y'], multi: true }] })).toHaveLength(2)
    expect(() => askPersonItems({ question: 'One?', questions: [{ question: 'Two?' }] })).toThrow(/not both/)
    expect(() => askPersonItems({})).toThrow(/Give the question/)
    expect(() => askPersonItems({ questions: Array.from({ length: 11 }, (_, i) => ({ question: `Q${i}?` })) })).toThrow(/at most 10/)
    expect(() => askPersonItems({ questions: [{ question: 'Same?' }, { question: 'same?' }] })).toThrow(/the same/)
    expect(() => askPersonItems({ question: 'Q?', options: ['a'], recommended: 0 })).toThrow(/why_recommended/)
  })

  it('the tools’ schemas take the old string options, the new ones, and several questions', () => {
    const ask = EMPLOYEE_TOOLS.ask_person.schema
    expect(ask.safeParse({ question: 'Q', options: ['A', 'B'] }).success).toBe(true)
    expect(ask.safeParse({ questions: [{ question: 'Q', options: [{ label: 'A', detail: 'd' }], recommended: 0, why_recommended: 'w' }] }).success).toBe(true)
    expect(ask.safeParse({ questions: Array.from({ length: 11 }, () => ({ question: 'Q' })) }).success).toBe(false)
    const pq = EMPLOYEE_TOOLS.project_questions.schema
    expect(pq.safeParse({ questions: [{ question: 'Q', options: ['A', { label: 'B', detail: 'd' }], recommended: 1, why_recommended: 'w', multi: true }] }).success).toBe(true)
    // A recommendation is asked for only with a real reason: the description says so.
    expect(EMPLOYEE_TOOLS.ask_person.description).toMatch(/only when you have a real reason/)
    expect(EMPLOYEE_TOOLS.project_questions.description).toMatch(/only when you have a real reason/)
  })

  it('Priya’s round is checked through the same rules and keeps her recommendation', () => {
    const state = questionState([])
    const ok = checkQuestions({ questions: [{ question: 'Follow the computer?', options: [{ label: 'Follow', detail: 'no setting' }, 'A choice'], recommended: 0, why_recommended: 'smallest change' }] }, state)
    expect(ok).toEqual({ ok: true, understood: [], questions: [{ question: 'Follow the computer?', options: [{ label: 'Follow', detail: 'no setting' }, { label: 'A choice' }], recommended: 0, whyRecommended: 'smallest change' }] })
    const bad = checkQuestions({ questions: [{ question: 'Q', options: ['A'], recommended: 4, why_recommended: 'x' }] }, state)
    expect(bad.ok).toBe(false)
  })

  it('the next run reads each question of an ask of several with its answer', () => {
    const items = [askItem({ question: 'Which day?' }), askItem({ question: 'Which post?' })]
    const text = continuationMessage({ title: 'T', body: 'B', from: 'person' }, [{ question: '1. Which day?\n2. Which post?', answer: 'x', items, answers: ['Thursday', 'The blog'] }])
    expect(text).toContain('You asked the person questions, and they answered')
    expect(text).toContain('1. You asked: Which day?\n   The answer: Thursday')
    expect(text).toContain('2. You asked: Which post?\n   The answer: The blog')
  })
})

describe('asks: what was stored before', () => {
  it('a waiting task saved before reads as its one question with label-only options', () => {
    expect(taskAskItems({ question: 'Which?', options: ['A', 'B'] })).toEqual([{ question: 'Which?', options: [{ label: 'A' }, { label: 'B' }] }])
  })

  it('a project round kept with plain string options reads as options with labels', () => {
    const round = { round: 1, taskId: 't', understood: [], questions: [{ question: 'Which?', options: ['A', 'B'] }], at: 'x' }
    const p = normalizeAsks({ asks: [round] } as unknown as Project)
    expect(p.asks![0].questions[0]).toEqual({ question: 'Which?', options: [{ label: 'A' }, { label: 'B' }] })
  })

  it('an employee’s question from before the questions’ json reads back as one question; a project from before, with labels', async () => {
    const file = path.join(await tempDir('foreman-asks-db-'), 'foreman.db')
    const fresh = new ForemanDb(file)
    // The database as it was before the questions' json: the column isn't there (nor the factory's two migrations after
    // it), and a row was written with string options.
    fresh.db.exec('ALTER TABLE employee_questions DROP COLUMN json')
    fresh.db.exec('DROP TRIGGER factory_events_no_update; DROP TRIGGER factory_events_no_delete; DROP TABLE factory_events; DROP TABLE factory_orders; DROP TABLE factory_apps; DROP TABLE factory_settings; DROP TABLE factory_blobs;')
    fresh.db.exec(`PRAGMA user_version = ${SCHEMA_VERSION - 3}`)
    const now = '2026-12-01T10:00:00.000Z'
    fresh.db
      .prepare('INSERT INTO employee_questions (id, org_id, task_id, run_id, employee_id, question, options, state, asked_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run('q-old', 'o1', 't1', 'r1', 'e-1', 'Which day?', JSON.stringify(['Tuesday', 'Thursday']), 'open', now, now)
    const old = { id: 'p-old', orgId: 'o1', slug: 'old', phase: 'planning', asks: [{ round: 1, taskId: 't', understood: [], questions: [{ question: 'Which?', options: ['A', 'B'] }], at: now }], createdAt: now, updatedAt: now }
    fresh.db.prepare('INSERT INTO employee_projects (id, org_id, slug, state, json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(old.id, old.orgId, old.slug, old.phase, JSON.stringify(old), now, now)
    fresh.close()
    const upgraded = new ForemanDb(file)
    opened.push(upgraded)
    const q = upgraded.employeeQuestion('q-old')!
    expect(q.options).toEqual(['Tuesday', 'Thursday'])
    expect(q.items).toEqual([{ question: 'Which day?', options: [{ label: 'Tuesday' }, { label: 'Thursday' }] }])
    // An ask of several, written now, reads back whole, with its answers.
    const items = [askItem({ question: 'One?', options: ['A', 'B'], recommended: 0, why_recommended: 'w' }), askItem({ question: 'Two?' })]
    upgraded.putEmployeeQuestion({ ...q, id: 'q-new', question: '1. One?\n2. Two?', items, state: 'answered', answer: 'both', answers: ['A', 'mine'], answeredAt: now })
    expect(upgraded.employeeQuestion('q-new')).toMatchObject({ items, answers: ['A', 'mine'] })
    expect(upgraded.project('p-old')!.asks![0].questions[0].options).toEqual([{ label: 'A' }, { label: 'B' }])
  })
})
