/**
 * a line of a unified diff: removed, added, or unchanged, or a … for a run left
 * out.
 */
export type DiffLine = {
  mark: '-' | '+' | ' '
  kind: 'Line' | 'Gap'
  text: string
}

/**
 * newText's lines against oldText's, by longest common subsequence: each
 * changed run lists its removed lines, then its added ones.
 */
export function diffLines(oldText: string, newText: string): DiffLine[] {
  const olds = splitLines(oldText)
  const news = splitLines(newText)
  return toDiff(olds, news, commonLines(olds, news))
}

/**
 * a longest common subsequence of two lists of strings, as index pairs in
 * order, eg each a line or a whole tab with its comments.
 */
export function commonLines(
  olds: readonly string[],
  news: readonly string[]
): [number, number][] {
  // a shared start and end needs no table, and most edits are small.
  let start = 0
  while (
    start < olds.length &&
    start < news.length &&
    olds[start] === news[start]
  )
    start++
  let end = 0
  while (
    end < olds.length - start &&
    end < news.length - start &&
    olds[olds.length - 1 - end] === news[news.length - 1 - end]
  )
    end++
  const pairs: [number, number][] = []
  for (let i = 0; i < start; i++) pairs.push([i, i])
  matchLines(
    olds,
    news,
    start,
    olds.length - end,
    start,
    news.length - end,
    pairs
  )
  for (let i = end; i > 0; i--) pairs.push([olds.length - i, news.length - i])
  return pairs
}

/**
 * keeps each change and context lines around it; each run left out becomes
 * one … line, unless it's a single line, which a … wouldn't save.
 */
export function collapseDiff(
  lines: readonly DiffLine[],
  ctxLines: number
): DiffLine[] {
  const keep = new Set<number>()
  for (const [i, line] of lines.entries()) {
    if (line.mark === ' ') continue
    for (let near = i - ctxLines; near <= i + ctxLines; near++) keep.add(near)
  }
  const result: DiffLine[] = []
  for (let i = 0; i < lines.length;) {
    if (keep.has(i)) {
      result.push(lines[i]!)
      i++
      continue
    }
    let next = i
    while (next < lines.length && !keep.has(next)) next++
    if (next - i === 1) result.push(lines[i]!)
    else result.push({mark: ' ', kind: 'Gap', text: '…'})
    i = next
  }
  return result
}

/**
 * the one line shown for texts that differ only in line endings, CR LF or a
 * final newline, which no line can show: Text Only, the backups' Diff
 * column's label for any change to text alone.
 */
export const lineEndingsNote: Readonly<DiffLine> = {
  mark: ' ',
  kind: 'Gap',
  text: 'Text Only'
}

/**
 * each line's text, its ending dropped, so endings never mark a line changed.
 */
function splitLines(text: string): string[] {
  if (!text) return []
  const lines = text.split(/\r?\n/)
  // a final newline ends the last line rather than starting another.
  if (lines.at(-1) === '') lines.pop()
  return lines
}

function toDiff(
  olds: readonly string[],
  news: readonly string[],
  matches: readonly (readonly [number, number])[]
): DiffLine[] {
  const lines: DiffLine[] = []
  let i = 0
  let j = 0
  for (const [oldAt, newAt] of [
    ...matches,
    [olds.length, news.length] as const
  ]) {
    // between matches, every removal comes before every addition.
    while (i < oldAt) lines.push({mark: '-', kind: 'Line', text: olds[i++]!})
    while (j < newAt) lines.push({mark: '+', kind: 'Line', text: news[j++]!})
    if (i < olds.length && j < news.length) {
      lines.push({mark: ' ', kind: 'Line', text: olds[i]!})
      i++
      j++
    }
  }
  return lines
}

/**
 * a longest common subsequence of olds[oldLo, oldHi) and news[newLo, newHi),
 * as index pairs in order, by Hirschberg's divide and conquer: memory grows
 * with the line count, not its square, eg a reordered 10,000-line file.
 */
function matchLines(
  olds: readonly string[],
  news: readonly string[],
  oldLo: number,
  oldHi: number,
  newLo: number,
  newHi: number,
  out: [number, number][]
): void {
  if (oldLo === oldHi || newLo === newHi) return
  if (oldHi - oldLo === 1) {
    for (let j = newLo; j < newHi; j++)
      if (olds[oldLo] === news[j]) return void out.push([oldLo, j])
    return
  }
  const mid = (oldLo + oldHi) >> 1
  const fore = lcsLengths(olds, news, oldLo, mid, newLo, newHi, 1)
  const back = lcsLengths(olds, news, mid, oldHi, newLo, newHi, -1)
  // the split of news where the halves' common lengths sum highest.
  let split = newLo
  let best = -1
  for (let k = 0; k <= newHi - newLo; k++) {
    const sum = fore[k]! + back[newHi - newLo - k]!
    if (sum > best) {
      best = sum
      split = newLo + k
    }
  }
  matchLines(olds, news, oldLo, mid, newLo, split, out)
  matchLines(olds, news, mid, oldHi, split, newHi, out)
}

/**
 * lengths[k]: the longest common run of the olds range and the first k news,
 * or with step -1, of both ranges read from their ends.
 */
function lcsLengths(
  olds: readonly string[],
  news: readonly string[],
  oldLo: number,
  oldHi: number,
  newLo: number,
  newHi: number,
  step: 1 | -1
): Uint32Array {
  const width = newHi - newLo
  let prev = new Uint32Array(width + 1)
  let next = new Uint32Array(width + 1)
  for (let n = 0; n < oldHi - oldLo; n++) {
    const old = olds[step === 1 ? oldLo + n : oldHi - 1 - n]
    for (let k = 1; k <= width; k++)
      next[k] =
        old === news[step === 1 ? newLo + k - 1 : newHi - k]
          ? prev[k - 1]! + 1
          : Math.max(prev[k]!, next[k - 1]!)
    ;[prev, next] = [next, prev]
  }
  return prev
}
