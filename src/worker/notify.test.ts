import {expect, test} from 'bun:test'
import {badgeText} from './notify.ts'

test('notify: the badge counts problems, and is blank with none', () => {
  const failure = {type: 'Failure', msg: 'blocked'} as const
  const stat = {filename: 'linear.tabs', lastSyncAt: 1}
  expect(badgeText({...stat, problems: [failure, failure]})).toBe('2')
  expect(badgeText({...stat, problems: []})).toBe('')
})

test("notify: the badge says when an error couldn't be stored", () => {
  expect(badgeText(undefined)).toBe('!')
})
