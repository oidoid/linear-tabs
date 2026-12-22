import {expect, test} from 'bun:test'
import {tabs} from '../../test/examples.ts'
import {backupDiffLines} from './backup-diff.ts'

/** newest first, as the options page lists them. */
const backups: readonly {text: string}[] = [
  {
    text: tabs`
      https://a/ A
      https://c/ C
      `
  },
  {
    text: tabs`
      https://a/ A
      https://b/ B
      `
  },
  {
    text: tabs`
      https://a/ A
      https://b/ B
      `
  }
]

test(
  'backup diff: a backup differing only in line endings says Text Only, ' +
    'not No changes',
  () => {
    for (const older of ['https://a/ A\r\n', 'https://a/ A'])
      expect(
        backupDiffLines([{text: 'https://a/ A\n'}, {text: older}], 0)
      ).toStrictEqual([{mark: ' ', kind: 'Gap', text: 'Text Only'}])
  }
)

function diff(i: number): string | undefined {
  return backupDiffLines(backups, i)
    ?.map(line => `${line.mark} ${line.text}`)
    .join('\n')
}

test(
  'backup diff: compares a backup with ' +
    'the one before it, the next row down',
  () => {
    expect(diff(0)).toBe(tabs`
        https://a/ A
      - https://b/ B
      + https://c/ C␄
      `)
  }
)

test('backup diff: the same text as the one before has no lines', () => {
  expect(diff(1)).toBe('')
})

test('backup diff: the oldest has nothing to compare with', () => {
  expect(diff(2)).toBeUndefined()
})
