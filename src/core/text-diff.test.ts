import {expect, test} from 'bun:test'
import {collapseDiff, commonLines, diffLines} from './text-diff.ts'

/** a diff as text, one `<mark><text>` line each. */
function diff(oldText: string, newText: string, ctxLines?: number): string {
  const lines = diffLines(oldText, newText)
  return (ctxLines == null ? lines : collapseDiff(lines, ctxLines))
    .map(line => `${line.mark}${line.text}`)
    .join('\n')
}

test(
  'text diff: a CR LF line matches its LF twin, and a final newline is no ' +
    'line',
  () => {
    expect(diff('a\nb\n', 'a\r\nb\r\n')).toBe(' a\n b')
    expect(diff('a', 'a\n')).toBe(' a')
  }
)

test('text diff: an added line', () => {
  expect(diff('a\nc\n', 'a\nb\nc\n')).toBe(' a\n+b\n c')
})

test('text diff: a removed line', () => {
  expect(diff('a\nb\nc\n', 'a\nc\n')).toBe(' a\n-b\n c')
})

test('text diff: a changed line removes, then adds', () => {
  expect(diff('a\nb\nc\n', 'a\nB\nc\n')).toBe(' a\n-b\n+B\n c')
})

test('text diff: a changed run lists its removals before its additions', () => {
  expect(diff('a\nb\nc\nd\n', 'a\nB\nC\nd\n')).toBe(' a\n-b\n-c\n+B\n+C\n d')
})

test('text diff: identical texts have no change', () => {
  expect(diffLines('a\nb\n', 'a\nb\n').every(line => line.mark === ' ')).toBe(
    true
  )
  expect(diff('a\nb\n', 'a\nb\n', 1)).toBe(' …')
})

test('text diff: from and to an empty text', () => {
  expect(diff('', 'a\nb\n')).toBe('+a\n+b')
  expect(diff('a\n', '')).toBe('-a')
  expect(diff('', '')).toBe('')
})

test('text diff: a moved line is a removal and an addition', () => {
  expect(diff('a\nb\nc\n', 'b\nc\na\n')).toBe('-a\n b\n c\n+a')
})

test(
  'text diff: collapsing keeps context around each change, and a … for ' +
    'longer runs',
  () => {
    const old = 'a\nb\nc\nd\ne\nf\ng\n'
    expect(diff(old, 'a\nb\nc\nD\ne\nf\ng\n', 1)).toBe(' …\n c\n-d\n+D\n e\n …')
    // a run of one shows the line itself.
    expect(diff(old, 'a\nB\nc\nd\nE\nf\ng\n', 1)).toBe(
      ' a\n-b\n+B\n c\n d\n-e\n+E\n f\n g'
    )
  }
)

test('text diff: a reordered 5,000-line file diffs in linear memory, and each side rebuilds', () => {
  const olds = Array.from({length: 5_000}, (_, i) => `line ${i}`)
  // every odd line moved to the end: the even ones stay, and the last line
  // ends both.
  const news = [
    ...olds.filter((_, i) => i % 2 === 0),
    ...olds.filter((_, i) => i % 2 === 1)
  ]
  const lines = diffLines(olds.join('\n'), news.join('\n'))
  expect(lines.filter(ln => ln.mark === ' ').length).toBe(2_501)
  expect(lines.filter(ln => ln.mark !== '+').map(ln => ln.text)).toStrictEqual(
    olds
  )
  expect(lines.filter(ln => ln.mark !== '-').map(ln => ln.text)).toStrictEqual(
    news
  )
})

test('commonLines(): index pairs of a longest common subsequence', () => {
  expect(commonLines(['a', 'b', 'c', 'd'], ['a', 'c', 'x', 'd'])).toStrictEqual(
    [
      [0, 0],
      [2, 1],
      [3, 3]
    ]
  )
  expect(commonLines([], ['a'])).toStrictEqual([])
})
