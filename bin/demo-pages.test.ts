import {expect, test} from 'bun:test'
import {parse} from '../src/core/parse.ts'
import {
  findTitle,
  keptURLs,
  pageHTML,
  startPages,
  tripPages,
  tripText
} from './demo-pages.ts'

const pages = [...startPages, ...tripPages]

test('pages: every one is at example.com with its own URL and title', () => {
  for (const page of pages)
    expect(new URL(page.url).hostname).toEndWith('.example.com')
  expect(new Set(pages.map(page => page.url)).size).toBe(pages.length)
  expect(new Set(pages.map(page => page.title)).size).toBe(pages.length)
})

test('pages: every one draws, loading nothing', () => {
  for (const page of pages) {
    const html = pageHTML(findTitle(page.url)!)
    expect(html).toContain('<h1>')
    expect(html).not.toMatch(/(?:src|href)="(?!data:)/)
  }
})

test('pages: only the cleanup is big enough to ask first', () => {
  expect(startPages.length - keptURLs.length).toBeGreaterThan(10)
  expect(tripPages.length).toBeLessThanOrEqual(10)
})

test('pages: the pasted group parses', () => {
  expect(parse(tripText).type).not.toBe('Failed')
})
