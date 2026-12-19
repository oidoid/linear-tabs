import {expect, test} from 'bun:test'
import {isNewTab, isURL, parseURL} from './url.ts'

for (const [text, want] of [
  ['chrome://newtab/', true],
  ['chrome://newtab', true],
  ['chrome://new-tab-page', true],
  ['edge://newtab', true],
  ['about:blank', true],
  ['about:blank/', false],
  ['chrome://newtab/x', false],
  ['https://newtab/', false]
] as const)
  test(`url: ${text} is${want ? '' : ' not'} a new tab`, () => {
    expect(isNewTab(parseURL(text)!)).toBe(want)
  })

// URL.canParse() accepts all of these, so isURL() checks for whitespace itself.
for (const text of [
  'https://a/ b',
  'https://a/\tb',
  'https://a/\u00a0b',
  'https://a/\rb',
  ' https://a/'
])
  test(`url: ${JSON.stringify(text)} is not a URL word`, () => {
    expect(URL.canParse(text)).toBe(true)
    expect(isURL(text)).toBe(false)
  })
