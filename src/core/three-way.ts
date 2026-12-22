import {isBlank, isTabAt, readIndentLvl} from './parse.ts'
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
 * blank line. the kind is kept, since `Work:` alone may be a tab or a heading,
 * and the blank line that opens an unnamed group is its heading.
 */
export type Unit = {kind: 'Tab' | 'Heading' | 'Blank'; lines: string[]}

/**
 * a run of base units replaced by one side: [lo, hi) becomes units. span is
 * how far it reaches for conflicts: a deleted group heading reaches over its
 * group, since a tab edited or added there needs the group.
 */
type Hunk = {
  lo: number
  hi: number
  units: Unit[]
  span: number
  /** where added tabs go instead of lo: right after this unit. */
  after?: Unit
}

/** a merged unit, and whether a side added or moved it there. */
type Item = {unit: Unit; side: 'File' | 'Browser'; added: boolean}

/**
 * merges each side's changes since base, line lists in the same indent:
 * a tab and its comments are one unit, as are a group heading and a blank
 * line, so edits to neighboring units never conflict. when both sides change
 * the same unit, or one edits inside a group the other deleted, the file
 * wins. a tab neither side deleted always stays, and one the browser opened
 * goes where the tab above it went.
 */
export function mergeThreeWay(
  base: readonly string[],
  file: readonly string[],
  browser: readonly string[]
): Merged {
  const bases = readUnits(base)
  const files = readUnits(file)
  const browsers = readUnits(browser)
  const fileHunks = readHunks(bases, files)
  const browserHunks = readHunks(bases, browsers)
  const lost: Lost[] = []
  const kept: Hunk[] = []
  /** where a dropped change reaches to: a group the file kept. */
  let droppedTo = -1
  for (const hunk of browserHunks) {
    // both sides made the same change, eg closed the same tab.
    const same = fileHunks.some(fileHunk => sameHunk(fileHunk, hunk))
    if (
      !same &&
      (hunk.lo === hunk.hi
        ? placeAdded(bases, fileHunks, browserHunks, kept, hunk)
        : // inside a group whose ungrouping the file overrode, eg a tab
          // outdented.
          hunk.lo >= droppedTo &&
          !fileHunks.some(fileHunk => clashes(fileHunk, hunk)))
    ) {
      kept.push(hunk)
      continue
    }
    if (same) continue
    droppedTo = Math.max(droppedTo, hunk.span)
    if (!titlesOnly(bases.slice(hunk.lo, hunk.hi), hunk.units))
      lost.push({
        base: linesOf(bases.slice(hunk.lo, hunk.hi)),
        browser: linesOf(hunk.units)
      })
  }
  balance(bases, files, browsers, kept, lost)
  const items = settle(readItems(bases, fileHunks, kept), lost)
  return {lines: linesOf(items.map(item => item.unit)), lost}
}

export function readUnits(lines: readonly string[]): Unit[] {
  const units: Unit[] = []
  for (let i = 0; i < lines.length; i++) {
    const kind = isBlank(lines[i]!)
      ? readIndentLvl(lines[i + 1] ?? '') >= 1 && !isBlank(lines[i + 1]!)
        ? 'Heading'
        : 'Blank'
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
  const common = commonLines(
    bases.map(unit => keyOf(unit)),
    news.map(unit => keyOf(unit))
  )
  const baseAts = new Set(common.map(([baseAt]) => baseAt))
  const newAts = new Set(common.map(([, newAt]) => newAt))
  const added = new Set(news.filter((_, at) => !newAts.has(at)).map(tabURLOf))
  const moved = new Set(
    bases
      .filter((_, at) => !baseAts.has(at))
      .map(tabURLOf)
      .filter(url => added.has(url))
  )
  let i = 0
  let j = 0
  for (const [baseAt, newAt] of [
    ...common,
    [bases.length, news.length] as const
  ]) {
    pushRun(hunks, bases, i, baseAt, news.slice(j, newAt), moved)
    i = baseAt + 1
    j = newAt + 1
  }
  return hunks
}

/**
 * base [lo, hi) replaced by units, split finest first so fewer changes
 * conflict: units of the same kind pair one to one, eg a navigated tab or a
 * renamed group, and each unit removed is its own change, eg closing two
 * tabs, so editing one still closes the other. a moved tab pairs only with
 * itself, since it doesn't replace a tab closed where it lands.
 */
function pushRun(
  hunks: Hunk[],
  bases: readonly Unit[],
  lo: number,
  hi: number,
  units: Unit[],
  moved: ReadonlySet<string | undefined>
): void {
  const pairKeyOf = (unit: Readonly<Unit>): string => {
    const url = tabURLOf(unit)
    return url != null && moved.has(url) ? `Tab ${url}` : unit.kind
  }
  let i = lo
  let j = 0
  for (const [baseAt, newAt] of [
    ...commonLines(
      bases.slice(lo, hi).map(pairKeyOf),
      units.map(pairKeyOf)
    ).map(([baseAt, newAt]) => [lo + baseAt, newAt] as const),
    [hi, units.length] as const
  ]) {
    for (; i < baseAt; i++) hunks.push(readHunk(bases, i, i + 1, []))
    // tabs added to a group or beside a tab, then anything else.
    let end = j
    while (end < newAt && isTabLike(units[end]!, units[j]!)) end++
    for (const [from, to] of [[j, end] as const, [end, newAt] as const])
      if (from < to) hunks.push(readHunk(bases, i, i, units.slice(from, to)))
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
      if (bases[k]!.kind === 'Heading')
        span = Math.max(span, groupEnd(bases, k))
  return {lo, hi, units, span}
}

/** whether a file hunk touches the unit or group a browser hunk changes. */
function clashes(fileHunk: Readonly<Hunk>, hunk: Readonly<Hunk>): boolean {
  if (continues(fileHunk, hunk) || continues(hunk, fileHunk)) return true
  if (fileHunk.lo === fileHunk.hi)
    return hunk.lo < fileHunk.lo && fileHunk.lo < hunk.span
  return fileHunk.lo < hunk.span && hunk.lo < fileHunk.span
}

/**
 * whether a hunk puts a tab, indented, right where the group the other deleted
 * ends, so it joins what's gone.
 */
function continues(hunk: Readonly<Hunk>, other: Readonly<Hunk>): boolean {
  const first = hunk.units[0]
  return (
    other.span > other.hi &&
    hunk.lo === other.span &&
    first != null &&
    lvlOf(first) >= 1
  )
}

/**
 * sends tabs the browser added to where the file has the tab above them.
 * false if the file closed their whole group.
 */
function placeAdded(
  bases: readonly Unit[],
  fileHunks: readonly Hunk[],
  browserHunks: readonly Hunk[],
  kept: readonly Hunk[],
  hunk: Hunk
): boolean {
  const first = hunk.units[0]!
  if (first.kind !== 'Tab') return true
  let k = hunk.lo - 1
  for (; k >= 0; k--) {
    const browserHunk = findChange(browserHunks, k)
    // not above them in the browser.
    if (browserHunk && !browserHunk.units.length) continue
    const above = browserHunk?.units[0] ?? bases[k]!
    if (!isTabLike(above, first)) break
    const landed = findLanded(bases, fileHunks, k)
    if (!landed) continue
    hunk.after = browserHunk && kept.includes(browserHunk) ? above : landed
    return true
  }
  if (lvlOf(first) < 1 || k < 0) return true
  const heading = findChange(fileHunks, k)
  if (!heading || heading.units.length) {
    const browserHunk = findChange(kept, k)
    hunk.after = (browserHunk ?? heading)?.units[0] ?? bases[k]!
    return true
  }
  for (let i = k + 1; i < heading.span; i++)
    if (findLanded(bases, fileHunks, i)) return true
  return false
}

/** the hunk that replaced or removed base unit k. */
function findChange(hunks: readonly Hunk[], k: number): Hunk | undefined {
  return hunks.find(hunk => hunk.lo <= k && k < hunk.hi)
}

/** base tab k as the file has it, wherever it moved, unless deleted. */
function findLanded(
  bases: readonly Unit[],
  fileHunks: readonly Hunk[],
  k: number
): Unit | undefined {
  const change = findChange(fileHunks, k)
  if (!change) return bases[k]!
  if (change.units.length) return change.units[0]
  const url = tabURLOf(bases[k]!)
  return fileHunks
    .filter(hunk => hunk.lo === hunk.hi)
    .flatMap(hunk => hunk.units)
    .find(unit => unit.kind === 'Tab' && tabURLOf(unit) === url)
}

/**
 * a move is a removal and an addition, and the file may override only one. so
 * for each URL, restores removals until only tabs the browser closed are gone,
 * and drops additions until only tabs it opened are new.
 */
function balance(
  bases: readonly Unit[],
  files: readonly Unit[],
  browsers: readonly Unit[],
  kept: Hunk[],
  lost: Lost[]
): void {
  const inBase = countURLs(bases)
  const inFile = countURLs(files)
  const inBrowser = countURLs(browsers)
  const removed = countURLs(kept.flatMap(({lo, hi}) => bases.slice(lo, hi)))
  const added = countURLs(kept.flatMap(hunk => hunk.units))
  for (const url of new Set([...removed.keys(), ...added.keys()])) {
    const olds = inBase.get(url) ?? 0
    const news = inBrowser.get(url) ?? 0
    const closed = Math.max(0, Math.min(olds, inFile.get(url) ?? 0) - news)
    const opened = Math.max(0, news - olds)
    let net = (added.get(url) ?? 0) - (removed.get(url) ?? 0)
    for (; net < -closed; net++) restore(bases, kept, url)
    for (; net > opened; net--) {
      const hunk = kept.find(
        ({lo, hi, units}) => lo === hi && hasURL(units, url)
      )!
      const at = hunk.units.findIndex(unit => tabURLOf(unit) === url)
      lost.push({base: [], browser: hunk.units[at]!.lines})
      hunk.units = hunk.units.toSpliced(at, 1)
    }
  }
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

/**
 * a unit as one string, optionally with its tab's title left out. its kind
 * too, since `Work:` may be a heading on one side and a tab on the other.
 */
function keyOf(unit: Readonly<Unit>, untitled: boolean = false): string {
  const [first, ...rest] = unit.lines
  const head =
    untitled && unit.kind === 'Tab' ? /^\s*\S+/.exec(first!)![0] : first!
  return [unit.kind, head, ...rest].join('\n')
}

/** the end of the group headed at k: past its indented units. */
function groupEnd(units: readonly Unit[], k: number): number {
  let end = k + 1
  while (
    end < units.length &&
    units[end]!.kind === 'Tab' &&
    lvlOf(units[end]!) >= 1
  )
    end++
  return end
}

function linesOf(units: readonly Unit[]): string[] {
  return units.flatMap(unit => unit.lines)
}

function lvlOf(unit: Readonly<Unit>): number {
  return readIndentLvl(unit.lines[0]!)
}

/** whether both are tabs in a group, or both outside one. */
function isTabLike(l: Readonly<Unit>, r: Readonly<Unit>): boolean {
  return l.kind === 'Tab' && r.kind === 'Tab' && lvlOf(l) === lvlOf(r)
}

/** a tab's URL, which survives a move, a new title, and new comments. */
function tabURLOf(unit: Readonly<Unit>): string | undefined {
  return unit.kind === 'Tab' ? /\S+/.exec(unit.lines[0]!)![0] : undefined
}

function hasURL(units: readonly Unit[], url: string): boolean {
  return units.some(unit => tabURLOf(unit) === url)
}

function countURLs(units: readonly Unit[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const unit of units) {
    const url = tabURLOf(unit)
    if (url != null) counts.set(url, (counts.get(url) ?? 0) + 1)
  }
  return counts
}

/** undoes one removal of a tab, and of the heading over it. */
function restore(bases: readonly Unit[], kept: Hunk[], url: string): void {
  const hunk = kept.find(
    ({lo, hi, units}) =>
      lo < hi && tabURLOf(bases[lo]!) === url && !hasURL(units, url)
  )!
  const heading = kept.find(
    ({lo, hi, span}) => hi < span && lo < hunk.lo && hunk.lo < span
  )
  if (heading) kept.splice(kept.indexOf(heading), 1)
  // what replaced the tab goes after it.
  if (hunk.units.length) hunk.lo = hunk.hi
  else kept.splice(kept.indexOf(hunk), 1)
}

/** the file's units with the browser's kept changes. */
function readItems(
  bases: readonly Unit[],
  fileHunks: readonly Hunk[],
  kept: readonly Hunk[]
): Item[] {
  const items: Item[] = []
  for (let i = 0; i <= bases.length; i++) {
    // additions go before a change at the same place, and the file's before
    // the browser's, unless the file's start another window.
    const added = readAdded(fileHunks, i, 'File')
    const ours = readAdded(kept, i, 'Browser')
    const gap =
      i && bases[i - 1]!.kind !== 'Blank' && ours[0]?.unit.kind !== 'Blank'
        ? added.findIndex(({unit}) => unit.kind === 'Blank')
        : -1
    items.push(...added.toSpliced(gap < 0 ? added.length : gap, 0, ...ours))
    if (i === bases.length) break
    const browserHunk = findChange(kept, i)
    const change = browserHunk ?? findChange(fileHunks, i)
    const side = browserHunk ? 'Browser' : 'File'
    for (const unit of change?.units ?? [bases[i]!])
      items.push({unit, side, added: false})
  }
  // last first, so tabs sent to the same place keep their order.
  for (const {units, after} of kept.toReversed()) {
    if (!after || !units.length) continue
    const at = items.findIndex(({unit}) => unit === after)
    const inPlace = !items[at]!.added
    const beside = after.kind === 'Tab' ? after : units[0]!
    let end = at + 1
    // past what the file added there, but no farther than the tab's group.
    while (
      inPlace &&
      items[end]?.added &&
      items[end]!.side === 'File' &&
      items[end]!.unit.kind !== 'Blank' &&
      (lvlOf(beside) < 1 || isTabLike(items[end]!.unit, beside))
    )
      end++
    const indent = indentOf(beside)
    items.splice(
      end,
      0,
      ...units.map(unit => ({
        unit: reindent(unit, indent),
        side: 'Browser' as const,
        added: true
      }))
    )
  }
  return items
}

/** what a side added before base unit i, unless it goes elsewhere. */
function readAdded(
  hunks: readonly Hunk[],
  i: number,
  side: 'File' | 'Browser'
): Item[] {
  return hunks
    .filter(({lo, hi, after}) => lo === i && hi === i && !after)
    .flatMap(hunk => hunk.units.map(unit => ({unit, side, added: true})))
}

/**
 * fits the sides' groups together: an indented tab under an ungrouped one would
 * read as its comment, and one that starts a window would join the window
 * above. a heading with no tabs doesn't parse, or if blank, splits its window.
 */
function settle(items: readonly Item[], lost: Lost[]): Item[] {
  const settled: Item[] = []
  for (const item of items) {
    if (
      item.unit.kind !== 'Tab' ||
      lvlOf(item.unit) < 1 ||
      takesTabs(settled.at(-1)?.unit)
    ) {
      settled.push(item)
      continue
    }
    // the file's tab stays in its group, ahead of tabs the browser ungrouped.
    let at = settled.length
    while (
      at > 0 &&
      settled[at - 1]!.side === 'Browser' &&
      settled[at - 1]!.unit.kind === 'Tab' &&
      lvlOf(settled[at - 1]!.unit) < 1
    )
      at--
    if (item.side === 'File' && takesTabs(settled[at - 1]?.unit))
      settled.splice(at, 0, item)
    else settled.push({...item, unit: reindent(item.unit, '')})
  }
  return settled.filter(({unit, side}, i) => {
    const next = settled[i + 1]?.unit
    if (unit.kind !== 'Heading' || (next?.kind === 'Tab' && lvlOf(next) >= 1))
      return true
    if (side === 'Browser') lost.push({base: [], browser: unit.lines})
    return false
  })
}

/**
 * whether an indented tab under a unit is in its group. at the start of the
 * file, it opens an unnamed one.
 */
function takesTabs(above: Readonly<Unit> | undefined): boolean {
  return (
    !above ||
    above.kind === 'Heading' ||
    (above.kind === 'Tab' && lvlOf(above) >= 1)
  )
}

function indentOf(unit: Readonly<Unit>): string {
  return /^[ \t]*/.exec(unit.lines[0]!)![0]
}

/** a tab moved to another indent, its comments with it. */
function reindent(unit: Readonly<Unit>, indent: string): Unit {
  const {length} = indentOf(unit)
  return {...unit, lines: unit.lines.map(ln => indent + ln.slice(length))}
}
