// The phone app's Markdown reader (mobile/src/store/markdown.ts): agents' messages are set as Markdown, not shown raw.
import { describe, expect, it } from 'vitest'
import { parseInline, parseMarkdown, plainText } from '../mobile/src/store/markdown'

describe('phone Markdown: blocks', () => {
  it('reads headings, paragraphs, rules and quotes', () => {
    const blocks = parseMarkdown('## Done\n\nAll **14** checks\npass.\n\n---\n\n> a note')
    expect(blocks.map((b) => b.type)).toEqual(['heading', 'paragraph', 'rule', 'quote'])
    expect(blocks[0]).toMatchObject({ level: 2, content: [{ type: 'text', text: 'Done' }] })
    // A single line break inside a paragraph is a space, as on the desktop.
    const para = blocks[1]
    if (para.type !== 'paragraph') throw new Error('expected a paragraph')
    expect(plainText(para.content)).toBe('All 14 checks pass.')
  })

  it('reads bulleted, numbered, nested and task lists', () => {
    const [bullets, numbers] = parseMarkdown('- one\n- two\n  - inner\n- [x] done\n- [ ] not yet\n\n3. c\n4. d')
    expect(bullets).toMatchObject({ type: 'list', ordered: false })
    if (bullets.type !== 'list' || numbers.type !== 'list') throw new Error('expected lists')
    expect(bullets.items).toHaveLength(4)
    expect(bullets.items[1].blocks.map((b) => b.type)).toEqual(['paragraph', 'list'])
    expect(bullets.items.map((i) => i.checked)).toEqual([null, null, true, false])
    expect(numbers).toMatchObject({ ordered: true, start: 3 })
    expect(numbers.items).toHaveLength(2)
  })

  it('keeps a code block as written, even before its closing fence arrives', () => {
    expect(parseMarkdown('```ts\nconst a = **1**\n```\nafter')).toEqual([
      { type: 'code', lang: 'ts', text: 'const a = **1**' },
      { type: 'paragraph', content: [{ type: 'text', text: 'after' }] }
    ])
    expect(parseMarkdown('```\nstill streaming')).toEqual([{ type: 'code', lang: '', text: 'still streaming' }])
  })

  it('reads a table with its alignment, padding short rows', () => {
    const [table] = parseMarkdown('| File | Lines |\n|---|---:|\n| `a|b.ts` | 3 |\n| c.ts |')
    expect(table).toMatchObject({ type: 'table', align: ['left', 'right'] })
    if (table.type !== 'table') throw new Error('expected a table')
    expect(table.rows[0][0]).toEqual([{ type: 'code', text: 'a|b.ts' }])
    expect(table.rows[1][1]).toEqual([])
  })
})

describe('phone Markdown: inline', () => {
  it('reads bold, italic, struck, code and links', () => {
    expect(parseInline('**b** *i* ~~s~~ `c` [PR](https://x.dev/1)')).toEqual([
      { type: 'strong', children: [{ type: 'text', text: 'b' }] },
      { type: 'text', text: ' ' },
      { type: 'em', children: [{ type: 'text', text: 'i' }] },
      { type: 'text', text: ' ' },
      { type: 'strike', children: [{ type: 'text', text: 's' }] },
      { type: 'text', text: ' ' },
      { type: 'code', text: 'c' },
      { type: 'text', text: ' ' },
      { type: 'link', url: 'https://x.dev/1', children: [{ type: 'text', text: 'PR' }] }
    ])
  })

  it('leaves marks that are not emphasis as text', () => {
    expect(parseInline('snake_case_name, 2 * 3 * 4, \\*literal\\* and **unclosed')).toEqual([
      { type: 'text', text: 'snake_case_name, 2 * 3 * 4, *literal* and **unclosed' }
    ])
  })

  it('links a bare address without the sentence punctuation after it', () => {
    expect(parseInline('See www.example.com.')).toEqual([
      { type: 'text', text: 'See ' },
      { type: 'link', url: 'https://www.example.com', children: [{ type: 'text', text: 'www.example.com' }] },
      { type: 'text', text: '.' }
    ])
  })
})
