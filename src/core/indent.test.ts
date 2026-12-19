import {expect, test} from 'bun:test'
import {readIndentLvl} from './parse.ts'

for (const [text, want] of [
  ['x', 0],
  ['\tx', 1],
  ['  x', 1],
  [' x', 0.5],
  ['   x', 1.5],
  ['\t x', 1.5],
  [' \tx', 1.5],
  ['\t\tx', 2],
  ['  \tx', 2]
] as const)
  test(`indent: ${JSON.stringify(text)} is level ${want}`, () => {
    expect(readIndentLvl(text)).toBe(want)
  })
