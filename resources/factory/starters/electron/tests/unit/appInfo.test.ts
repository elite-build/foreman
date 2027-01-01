import { expect, test } from 'vitest'
import { describeApp } from '../../src/main/appInfo'

test('the title joins the name and the version', () => {
  expect(describeApp('Notes', '1.2.3')).toEqual({ name: 'Notes', version: '1.2.3', title: 'Notes 1.2.3' })
})
