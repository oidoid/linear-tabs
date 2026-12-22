import {expect, test} from 'bun:test'
import {isNewTab, isScheme, isURL, parseURL, readTitle} from './url.ts'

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
  ['Work:', true],
  ['data:', true],
  ['File:', true],
  ['data:,', false],
  ['about:blank', false],
  ['Todo:later', false],
  ['localhost:3000', false],
  // not URLs at all.
  ['https:', false],
  ['Q3 notes:', false]
] as const)
  test(`url: ${text} is${want ? '' : ' not'} only a scheme`, () => {
    expect(isScheme(text)).toBe(want)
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

// each as Chromium titled it with no title of the page's own.
for (const [url, title] of [
  ['https://a.test/', 'a.test'],
  ['https://www.a.test/path?q', 'a.test/path?q'],
  ['http://127.0.0.1:80/a//b/', '127.0.0.1/a//b/'],
  ['http://user:pw@a.test:81/', 'a.test:81'],
  ['http://xn--e1afmkfd.test/', 'пример.test'],
  ['https://a.test/%C3%BF%E6%97%A5%20x', 'a.test/ÿ日 x'],
  ['https://a.test/?a=%20+%3D%26%23', 'a.test/?a= +%3D%26%23'],
  ['https://a.test/#%20A%C3%A9%20%22%3C%60', 'a.test/# Aé "<%60'],
  ['https://a.test/%7Ea%27b%2Fc%25d%ZZ%FF', 'a.test/%7Ea%27b%2Fc%25d%ZZ%FF'],
  ['chrome://settings/', 'chrome://settings'],
  ['data:text/html,a%20b%3Cp%3E%C3%A9', 'data:text/html,a b<p>é'],
  ['about:blank', 'about:blank'],
  ['file:///a/no%20title%20%C3%A9.html', 'no title é.html'],
  // pages that failed to load.
  ['https://www.a.test/path?q', 'www.a.test'],
  ['https://a.test:8443/path', 'a.test'],
  // a page may title itself its whole address.
  ['https://a.test/x', 'https://a.test/x']
] as const)
  test(`url: ${title} is no title for ${url}`, () => {
    expect(readTitle(parseURL(url)!, title)).toBe('')
  })

for (const [url, title] of [
  ['https://a.test/', 'A'],
  ['https://a.test/x', 'a.test/y'],
  ['https://a.test/x', 'b.test'],
  ['https://a.test/x', '100% x'],
  ['http://wiki/', 'Wiki'],
  ['chrome://settings/', 'Settings'],
  ['file:///a/b.html', 'b']
] as const)
  test(`url: ${title} is a title for ${url}`, () => {
    expect(readTitle(url, title)).toBe(title)
  })
