import {expect, test} from 'bun:test'
import {isNewTab, isURL, parseURL} from './url.ts'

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

// URL.canParse() accepts all of these, so isURL() checks for whitespace itself.
test.each([
  'https://a/ b',
  'https://a/\tb',
  'https://a/\u00a0b',
  'https://a/\rb',
  ' https://a/'
])('url: %p is not a URL word', text => {
  expect(URL.canParse(text)).toBe(true)
  expect(isURL(text)).toBe(false)
})
