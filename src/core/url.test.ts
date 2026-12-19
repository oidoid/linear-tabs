import {expect, test} from 'bun:test'
import {isNewTab, parseURL} from './url.ts'

test.each([
  ['chrome://newtab/', true],
  ['chrome://newtab', true],
  ['chrome://new-tab-page', true],
  ['edge://newtab', true],
  ['about:blank', true],
  ['about:blank/', false],
  ['chrome://newtab/x', false],
  ['https://newtab/', false]
])('url: %s is a new tab: %p', (text, want) => {
  expect(isNewTab(parseURL(text)!)).toBe(want)
})
