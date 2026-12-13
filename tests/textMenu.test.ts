// The text right-click menu's formatting (src/renderer/src/textMenu.ts): what Format as code / quote and Quote in reply put in.
import { describe, expect, it } from 'vitest'
import { formatAsCode, formatAsQuote, oneLine, quoteLines } from '../src/renderer/src/textMenu'

describe('formatAsCode', () => {
  it('wraps words on one line in backticks', () => {
    expect(formatAsCode('withRetry(upload)')).toBe('`withRetry(upload)`')
  })

  it('uses longer backticks, padded, when the words hold one', () => {
    expect(formatAsCode('a `b` c')).toBe('`` a `b` c ``')
    expect(formatAsCode('x``y')).toBe('``` x``y ```')
  })

  it('fences several lines, with a fence longer than any run inside', () => {
    expect(formatAsCode('one\ntwo\n')).toBe('```\none\ntwo\n```')
    expect(formatAsCode('```js\nx\n```')).toBe('````\n```js\nx\n```\n````')
  })
})

describe('quoteLines', () => {
  it('puts "> " before each line and a bare ">" on an empty one', () => {
    expect(quoteLines('first\n\nsecond\n')).toBe('> first\n>\n> second')
  })

  it('reads Windows line endings', () => {
    expect(quoteLines('a\r\nb')).toBe('> a\n> b')
  })
})

describe('formatAsQuote', () => {
  it('starts and ends the quote on its own line when text sits beside it', () => {
    expect(formatAsQuote('Wrap ', 'this', ' too')).toBe('\n> this\n')
  })

  it('adds no line breaks at the start, the end or beside existing ones', () => {
    expect(formatAsQuote('', 'this', '')).toBe('> this')
    expect(formatAsQuote('before\n', 'this', '\nafter')).toBe('> this')
  })
})

describe('oneLine', () => {
  it('collapses whitespace and cuts long text with an ellipsis', () => {
    expect(oneLine('  a\n\n b\tc ', 50)).toBe('a b c')
    expect(oneLine('abcdefghij', 6)).toBe('abcde…')
  })
})
