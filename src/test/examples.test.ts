import {expect, test} from 'bun:test'
import {tabs} from './examples.ts'

test("examples: tabs`` cuts the closing backtick's indent from every line", () => {
  expect(tabs`
      Window - A
    ←   https://a/ A

    work
    `).toBe('  Window - A\n←   https://a/ A\n\nwork\n')
})
