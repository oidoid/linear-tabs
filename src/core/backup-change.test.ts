import {expect, test} from 'bun:test'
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
      'https://a/ A\nhttps://b/ B\n',
      'https://a/ A\nhttps://c/ C\nhttps://d/ D\n'
    )
  ).toBe('+2t -1t')
})

test('backup change: a window opens or closes, with its tabs', () => {
  expect(
    change('https://a/ A\n', 'https://a/ A\n\nhttps://b/ B\nhttps://c/ C\n')
  ).toBe('+1w +2t')
  expect(change('https://a/ A\n\nhttps://b/ B\n', 'https://a/ A\n')).toBe(
    '-1w -1t'
  )
})

test(
  'backup change: moved, pinned, or regrouped tabs are rearranged, not ' +
    'changed',
  () => {
    expect(
      change('https://a/ A\nhttps://b/ B\n', 'https://b/ B\nhttps://a/ A\n')
    ).toBe('Rearranged')
    expect(
      change(
        'https://a/ A\nhttps://b/ B\n',
        'work\n  https://a/ A\nhttps://b/ B\n'
      )
    ).toBe('Rearranged')
  }
)

test('backup change: titles or comments only', () => {
  expect(change('https://a/ A\n', 'https://a/ Another title\n')).toBe(
    'TextOnly'
  )
  expect(change('https://a/ A\n', 'https://a/ A\n  a note\n')).toBe('TextOnly')
})

test('backup change: the same text, an unparsable one, and the oldest', () => {
  expect(change('https://a/ A\n', 'https://a/ A\n')).toBe('None')
  expect(change('https://a/ A\n', 'https://a/ A\nlater\n')).toBe('Errors')
  expect(change(undefined, 'https://a/ A\n')).toBe('Oldest')
})

test(
  'backup change: a window of only a ' + 'new tab opens and closes as a window',
  () => {
    const two = 'https://a/ A\nhttps://b/ B\n\nhttps://c/ C\n'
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
        'https://a/ A\n\nhttps://b/ B\n',
        'https://a/ A\n\nhttps://c/ C\nhttps://d/ D\n'
      )
    ).toBe('+2t -1t')
  }
)
