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

for (const [text, want] of [
  ['Work:', undefined],
  ['data:', undefined],
  // `URL` reads these as file:/// and work:.
  ['File:', undefined],
  ['Work:\u0001', undefined],
  ['data:,', 'data:,'],
  ['about:blank', 'about:blank'],
  ['Todo:later', 'todo:later'],
  ['localhost:3000', 'localhost:3000']
] as const)
  test(`url: ${JSON.stringify(text)} is${want ? '' : ' not'} a URL`, () => {
    expect(URL.canParse(text)).toBe(true)
    expect(parseURL(text)).toBe(want)
    expect(isURL(text)).toBe(want != null)
  })

for (const [text, want] of [
  ['chrome://settings', 'chrome://settings/'],
  ['chrome://settings?a=1', 'chrome://settings/?a=1'],
  ['edge://settings', 'edge://settings/'],
  ['chrome://settings/a', 'chrome://settings/a'],
  ['custom://a', 'custom://a']
] as const)
  test(`url: ${text} reads as Chromium reports it`, () => {
    expect(parseURL(text)).toBe(want)
  })
