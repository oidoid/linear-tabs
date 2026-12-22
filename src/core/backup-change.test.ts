import {expect, test} from 'bun:test'
import {tabs} from '../test/examples.ts'
import {readBackupChange} from './backup-change.ts'

/** older then newer, compact: "+1w +2t -1t", or the type. */
function change(older: string | undefined, newer: string): string {
  const read = readBackupChange(older, newer)
  if (read.type !== 'Counts') return read.type
  const parts = (sign: string, count: {wins: number; tabs: number}): string[] =>
    [
      count.wins && `${sign}${count.wins}w`,
      count.tabs && `${sign}${count.tabs}t`
    ].filter((part): part is string => Boolean(part))
  return [...parts('+', read.opened), ...parts('-', read.closed)].join(' ')
}

test('backup change: tabs added and removed', () => {
  expect(
    change(
      tabs`
        https://a/ A
        https://b/ B
        `,
      tabs`
        https://a/ A
        https://c/ C
        https://d/ D
        `
    )
  ).toBe('+2t -1t')
})

test('backup change: a window opens or closes, with its tabs', () => {
  expect(
    change(
      'https://a/ A\n',
      tabs`
        https://a/ A

        https://b/ B
        https://c/ C
        `
    )
  ).toBe('+1w +2t')
  expect(
    change(
      tabs`
        https://a/ A

        https://b/ B
        `,
      'https://a/ A\n'
    )
  ).toBe('-1w -1t')
})

test(
  'backup change: moved, pinned, or regrouped tabs are rearranged, not ' +
    'changed',
  () => {
    expect(
      change(
        tabs`
          https://a/ A
          https://b/ B
          `,
        tabs`
          https://b/ B
          https://a/ A
          `
      )
    ).toBe('Rearranged')
    expect(
      change(
        tabs`
          https://a/ A
          https://b/ B
          `,
        tabs`
          work
            https://a/ A
          https://b/ B
          `
      )
    ).toBe('Rearranged')
  }
)

test('backup change: titles or comments only', () => {
  expect(change('https://a/ A\n', 'https://a/ Another title\n')).toBe(
    'TextOnly'
  )
  expect(
    change(
      'https://a/ A\n',
      tabs`
        https://a/ A
          a note
        `
    )
  ).toBe('TextOnly')
})

test('backup change: the same text, an unparsable one, and the oldest', () => {
  expect(change('https://a/ A\n', 'https://a/ A\n')).toBe('None')
  expect(
    change(
      'https://a/ A\n',
      tabs`
        https://a/ A
        later
        `
    )
  ).toBe('Errors')
  expect(change(undefined, 'https://a/ A\n')).toBe('Oldest')
})

test(
  'backup change: a window of only a ' + 'new tab opens and closes as a window',
  () => {
    const two = tabs`
      https://a/ A
      https://b/ B

      https://c/ C
      `
    const three = `${two}\nchrome://newtab/ New Tab\n`
    expect(change(two, three)).toBe('+1w +1t')
    expect(change(three, two)).toBe('-1w -1t')
  }
)

test(
  'backup change: a window whose tabs all change but stays is no window ' +
    'change',
  () => {
    expect(
      change(
        tabs`
          https://a/ A

          https://b/ B
          `,
        tabs`
          https://a/ A

          https://c/ C
          https://d/ D
          `
      )
    ).toBe('+2t -1t')
  }
)
