import {isTabAt, readIndentLvl} from './parse.ts'
import {commonLines} from './text-diff.ts'

/** the file and the browser merged, as lines without endings. */
export type Merged = {
  lines: string[]
  /**
   * the browser's changes the file's overrode, past title changes, which
   * never count: what a conflict backup keeps.
   */
  lost: Lost[]
}

/** a browser change dropped for the file's: base lines, then the browser's. */
export type Lost = {base: string[]; browser: string[]}

/**
 * lines that change together: a tab and its comments, a group heading, or a
 * blank line. the kind is kept, since `Work:` alone may be a tab or a heading.
 */
export type Unit = {kind: 'Tab' | 'Heading' | 'Blank'; lines: string[]}

/**
 * a run of base units replaced by one side: [lo, hi) becomes units. span is
 * how far it reaches for conflicts: a deleted group heading reaches over its
 * group, since a tab edited or added there needs the group.
 */
type Hunk = {lo: number; hi: number; units: Unit[]; span: number}

/**
 * merges each side's changes since base, line lists in the same indent:
 * a tab and its comments are one unit, as are a group heading and a blank
 * line, so edits to neighboring units never conflict. when both sides change
 * the same unit, or one edits inside a group the other deleted, the file
 * wins.
 */
export function mergeThreeWay(
  base: readonly string[],
  file: readonly string[],
  browser: readonly string[]
): Merged {
  const bases = readUnits(base)
  const fileHunks = readHunks(bases, readUnits(file))
  const lost: Lost[] = []
  /** the moved tabs a lost change left in place, by line. */
  const stayed: string[] = []
  const kept: Hunk[] = []
  /** where a dropped change reaches to: a group the file kept. */
  let droppedTo = -1
  for (const hunk of readHunks(bases, readUnits(browser))) {
    // both sides made the same change, eg closed the same tab.
    const same = fileHunks.some(fileHunk => sameHunk(fileHunk, hunk))
    if (
      !same &&
      // inside a group whose ungrouping the file overrode, eg a tab outdented.
      !(hunk.lo < droppedTo && hunk.hi > hunk.lo) &&
      !fileHunks.some(fileHunk => clashes(fileHunk, hunk))
    ) {
      kept.push(hunk)
      continue
    }
    if (!same) droppedTo = Math.max(droppedTo, hunk.span)
    for (let i = hunk.lo; i < hunk.hi; i++) stayed.push(tabKeyOf(bases[i]!))
    if (same) continue
    if (!titlesOnly(bases.slice(hunk.lo, hunk.hi), hunk.units))
      lost.push({
        base: linesOf(bases.slice(hunk.lo, hunk.hi)),
        browser: linesOf(hunk.units)
      })
  }
  // a tab the browser moved, out of a unit the file won, stays where the
  // file has it rather than showing up twice.
  for (const hunk of kept)
    hunk.units = hunk.units.filter(unit => {
      const at = stayed.indexOf(tabKeyOf(unit))
      if (at < 0 || unit.kind !== 'Tab') return true
      stayed.splice(at, 1)
      lost.push({base: [], browser: unit.lines})
      return false
    })
  const hunks = [
    ...fileHunks.map(hunk => ({hunk, side: 0})),
    ...kept.map(hunk => ({hunk, side: 1}))
  ].sort(
    (l, r) =>
      l.hunk.lo - r.hunk.lo ||
      // an insertion goes before a change at the same place, and the file's
      // before the browser's.
      Number(l.hunk.hi > l.hunk.lo) - Number(r.hunk.hi > r.hunk.lo) ||
      l.side - r.side
  )
  const lines: string[] = []
  let at = 0
  for (const {hunk} of hunks) {
    lines.push(...linesOf(bases.slice(at, hunk.lo)), ...linesOf(hunk.units))
    at = Math.max(at, hunk.hi)
  }
  lines.push(...linesOf(bases.slice(at)))
  return {lines, lost}
}

export function readUnits(lines: readonly string[]): Unit[] {
  const units: Unit[] = []
  for (let i = 0; i < lines.length; i++) {
    const kind = isBlank(lines[i]!)
      ? 'Blank'
      : isTabAt(lines, i)
        ? 'Tab'
        : 'Heading'
    const unit: Unit = {kind, lines: [lines[i]!]}
    if (kind === 'Tab') {
      const lvl = readIndentLvl(lines[i]!)
      while (
        i + 1 < lines.length &&
        !isBlank(lines[i + 1]!) &&
        readIndentLvl(lines[i + 1]!) > lvl
      )
        unit.lines.push(lines[++i]!)
    }
    units.push(unit)
  }
  return units
}

/** each side's changes from base, a unit at a time where they line up. */
function readHunks(bases: readonly Unit[], news: readonly Unit[]): Hunk[] {
  const hunks: Hunk[] = []
  let i = 0
  let j = 0
  for (const [baseAt, newAt] of [
    ...commonLines(
      bases.map(unit => keyOf(unit)),
      news.map(unit => keyOf(unit))
    ),
    [bases.length, news.length] as const
  ]) {
    pushRun(hunks, bases, i, baseAt, news.slice(j, newAt))
    i = baseAt + 1
    j = newAt + 1
  }
  return hunks
}

/**
 * base [lo, hi) replaced by units, split finest first so fewer changes
 * conflict: units of the same kind pair one to one, eg a navigated tab or a
 * renamed group, and each unit removed is its own change, eg closing two
 * tabs, so editing one still closes the other.
 */
function pushRun(
  hunks: Hunk[],
  bases: readonly Unit[],
  lo: number,
  hi: number,
  units: Unit[]
): void {
  let i = lo
  let j = 0
  for (const [baseAt, newAt] of [
    ...commonLines(
      bases.slice(lo, hi).map(unit => unit.kind),
      units.map(unit => unit.kind)
    ).map(([baseAt, newAt]) => [lo + baseAt, newAt] as const),
    [hi, units.length] as const
  ]) {
    for (; i < baseAt; i++) hunks.push(readHunk(bases, i, i + 1, []))
    if (j < newAt) hunks.push(readHunk(bases, i, i, units.slice(j, newAt)))
    if (baseAt < hi) hunks.push(readHunk(bases, i, i + 1, [units[newAt]!]))
    i = baseAt + 1
    j = newAt + 1
  }
}

function readHunk(
  bases: readonly Unit[],
  lo: number,
  hi: number,
  units: Unit[]
): Hunk {
  let span = hi
  // a heading renamed in place keeps its group.
  const renamed = hi - lo === 1 && units.length === 1
  if (!renamed)
    for (let k = lo; k < hi; k++)
      if (isHeading(bases, k)) span = Math.max(span, groupEnd(bases, k))
  return {lo, hi, units, span}
}

/** whether a file and a browser hunk touch the same unit or group. */
function clashes(fileHunk: Readonly<Hunk>, hunk: Readonly<Hunk>): boolean {
  if (continues(fileHunk, hunk) || continues(hunk, fileHunk)) return true
  const fileInserts = fileHunk.lo === fileHunk.hi
  const inserts = hunk.lo === hunk.hi
  if (fileInserts && inserts) return false
  if (fileInserts) return hunk.lo < fileHunk.lo && fileHunk.lo < hunk.span
  if (inserts) return fileHunk.lo < hunk.lo && hunk.lo < fileHunk.span
  return fileHunk.lo < hunk.span && hunk.lo < fileHunk.span
}

/**
 * whether a hunk starts, indented, right where the other's deletion ends, so
 * it continues what's gone: a tab for a deleted group, or a comment for a
 * deleted tab.
 */
function continues(hunk: Readonly<Hunk>, other: Readonly<Hunk>): boolean {
  const deletes = !other.units.length || other.span > other.hi
  const first = hunk.units[0]?.lines[0]
  return (
    deletes &&
    other.hi > other.lo &&
    hunk.lo === other.span &&
    first != null &&
    readIndentLvl(first) >= 1
  )
}

function sameHunk(l: Readonly<Hunk>, r: Readonly<Hunk>): boolean {
  return (
    l.lo === r.lo &&
    l.hi === r.hi &&
    l.units.length === r.units.length &&
    l.units.every((unit, i) => keyOf(unit) === keyOf(r.units[i]!))
  )
}

/** whether units changed only their tabs' titles, which never win. */
function titlesOnly(olds: readonly Unit[], news: readonly Unit[]): boolean {
  return (
    olds.length === news.length &&
    olds.every((unit, i) => keyOf(unit, true) === keyOf(news[i]!, true))
  )
}

/** a unit as one string, optionally with its tab's title left out. */
function keyOf(unit: Readonly<Unit>, untitled: boolean = false): string {
  const [first, ...rest] = unit.lines
  const head =
    untitled && unit.kind === 'Tab' ? /^\s*\S+/.exec(first!)![0] : first!
  return [head, ...rest].join('\n')
}

/** a tab's line without its indent, which a move may change. */
function tabKeyOf(unit: Readonly<Unit>): string {
  return unit.lines[0]!.trimStart()
}

/** a group's name line, or the blank line opening an unnamed group. */
function isHeading(units: readonly Unit[], k: number): boolean {
  const {kind, lines} = units[k]!
  if (kind === 'Blank') {
    const next = units[k + 1]
    return (
      next != null &&
      next.kind !== 'Blank' &&
      readIndentLvl(next.lines[0]!) >= 1
    )
  }
  return kind === 'Heading' && readIndentLvl(lines[0]!) === 0
}

/** the end of the group headed at k: past its indented units. */
function groupEnd(units: readonly Unit[], k: number): number {
  let end = k + 1
  while (
    end < units.length &&
    units[end]!.kind !== 'Blank' &&
    readIndentLvl(units[end]!.lines[0]!) >= 1
  )
    end++
  return end
}

function isBlank(ln: string): boolean {
  return !ln.trim()
}

function linesOf(units: readonly Unit[]): string[] {
  return units.flatMap(unit => unit.lines)
}
