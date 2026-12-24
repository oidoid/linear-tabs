import {expect, test} from 'bun:test'
import {tabs} from './examples.ts'
import {strip} from './strip.ts'

test('strip: tabs, groups, pins, and windows read as the file writes them', () => {
  expect(strip`a G:b G:c :d | pin:e f | :g`).toBe(tabs`
    https://a/ A
    G
      https://b/ B
      https://c/ C

      https://d/ D

    pin
      https://e/ E
    https://f/ F


      https://g/ G
    `)
})

test('strip: an unnamed group that starts the file has no blank line above it', () => {
  expect(strip`:a b`).toBe(tabs`
      https://a/ A
    https://b/ B
    `)
})

test('strip: a + is a tab with no title yet', () => {
  expect(strip`a +b G:+c`).toBe(tabs`
    https://a/ A
    https://b/
    G
      https://c/
    `)
})
