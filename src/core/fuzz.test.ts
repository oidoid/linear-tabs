import {expect, test} from 'bun:test'
import {FakeBrowser} from '../test/fake-browser.ts'
import {readClosing, readOpening} from './diff.ts'
import {listChanges} from './listing.ts'
import {match} from './match.ts'
import {escapeGroupName} from './merge.ts'
import type {Snap, TabSnap} from './model.ts'
import {noGroupID} from './model.ts'
import {parse} from './parse.ts'
import {serialize} from './serialize.ts'
import {mergeThreeWay} from './three-way.ts'

type Rnd = (max: number) => number

/** a heading of '' is an unnamed group, and undefined ungrouped tabs. */
type FakeGroup = {heading: string | undefined; tabs: string[]}

const headings: readonly (string | undefined)[] = [
  'G',
  'H',
  'Work:',
  '\\pin',
  '',
  undefined,
  undefined
]

test('fuzz: writing a document and reading it back changes nothing', () =>
  fuzz(5_000, newDoc, ([text]) => {
    const doc = parse(text!)
    if (doc.type === 'Failed') return
    const written = serialize(doc)
    if (written !== text) return `wrote ${JSON.stringify(written)}`
    if (!Bun.deepEquals(parse(written), doc, true)) return 'read differently'
    return
  }))

test('fuzz: a merge where only one side changed is that side', () =>
  fuzz(5_000, newEdits, ([base, file]) => {
    for (const [side, merged] of [
      ['file', merge(base!, file!, base!)],
      ['browser', merge(base!, base!, file!)],
      ['same', merge(base!, file!, file!)]
    ] as const) {
      if (merged.text !== file) return `${side}: ${JSON.stringify(merged.text)}`
      if (merged.lost) return `${side} lost ${JSON.stringify(merged.lost)}`
    }
    return
  }))

test('fuzz: a merge loses no tab, nor reads one as a comment', () =>
  fuzz(5_000, newEdits, texts => {
    const [base, file, browser] = texts as [string, string, string]
    const merged = merge(base, file, browser)
    const result = JSON.stringify(merged.text)
    const got = countTabs(merged.text)
    if (!got) return `doesn't parse: ${result}`
    const [olds, files, browsers] = texts.map(text => countTabs(text)!) as [
      Map<string, number>,
      Map<string, number>,
      Map<string, number>
    ]
    for (const url of new Set([
      ...olds.keys(),
      ...files.keys(),
      ...browsers.keys()
    ])) {
      const old = olds.get(url) ?? 0
      const inFile = files.get(url) ?? 0
      const inBrowser = browsers.get(url) ?? 0
      const num = got.get(url) ?? 0
      const opened = Math.max(0, inBrowser - old)
      const closed = Math.max(0, old - inBrowser)
      if (num < Math.min(inFile, inBrowser))
        return `lost ${url}, on both sides: ${result}`
      if (num < inFile - closed) return `lost the file's ${url}: ${result}`
      if (num > inFile + opened) return `added ${url}: ${result}`
      // the file overrides a tab only by closing its group or the one it
      // replaced, or by opening the same.
      if (
        opened &&
        inFile <= old &&
        num < inFile + opened &&
        !merged.lost.includes(url)
      )
        return `lost the browser's ${url}: ${result}`
    }
    // when the browser only opens tabs, the file is otherwise as it was.
    if (
      dropOpened(browser) === base &&
      dropOpened(merged.text) !== dropOpened(file)
    )
      return `changed the file: ${result}`
    return
  }))

test('fuzz: a merge keeps a window together, and apart from the others', () =>
  fuzz(5_000, newEdits, texts => {
    const [base, file, browser] = texts as [string, string, string]
    const {text} = merge(base, file, browser)
    const sides = texts.map(readWinsByURL)
    const got = readWinsByURL(text)
    const urls = [...got.keys()].filter(url =>
      sides.every(wins => wins.has(url))
    )
    for (const l of urls)
      for (const r of urls) {
        const together = sides.map(wins => wins.get(l) === wins.get(r))
        if (new Set(together).size > 1) continue
        if (together[0] !== (got.get(l) === got.get(r)))
          return `${together[0] ? 'split' : 'joined'} ${l} and ${r}: ${JSON.stringify(text)}`
      }
    return
  }))

test('fuzz: a question lists each tab that closes, opens, or moves once', () =>
  fuzz(5_000, newEdits, ([, file, browser]) => {
    const doc = parse(file!)
    if (doc.type === 'Failed' || !browser) return
    const snap = readSnap(browser)
    const {tabs, wins, groups} = match(doc, snap)
    const winIDs = new Map(
      snap.wins.flatMap(win => win.tabs.map(tab => [tab, win.id] as const))
    )
    const moved: TabSnap[] = []
    for (const win of doc.wins)
      for (const node of win.nodes)
        for (const tab of node.type === 'Tab' ? [node] : node.tabs) {
          const tabSnap = tabs.get(tab)
          if (!tabSnap) continue
          const pinned = node.type === 'Group' && node.pinned
          const groupID =
            node.type === 'Group' && !pinned ? groups.get(node)?.id : noGroupID
          if (
            winIDs.get(tabSnap) !== wins.get(win)?.id ||
            tabSnap.pinned !== pinned ||
            tabSnap.groupID !== groupID
          )
            moved.push(tabSnap)
        }
    const lines = listChanges(snap, doc).filter(ln => ln.kind === 'Tab')
    const got = {
      closes: lines.flatMap(ln =>
        ln.mark === '-' && 'tabID' in ln ? [ln.tabID] : []
      ),
      moves: lines.flatMap(ln =>
        ln.mark === '→' || ln.mark === '↔' || ln.mark === '←' ? [ln.tabID] : []
      ),
      opens: lines.filter(ln => ln.mark === '+').length
    }
    const want = {
      closes: readClosing(snap, doc).tabs.map(tab => tab.id),
      moves: moved.map(tab => tab.id),
      opens: readOpening(snap, doc).tabs.length
    }
    const kept = new Set(
      [...groups].flatMap(([group, {id}]) =>
        group.tabs.some(tab => tabs.get(tab)?.groupID === id) ? [id] : []
      )
    )
    const names = listChanges(snap, doc).flatMap(ln =>
      ln.kind === 'Group' && ln.mark === '-' ? [ln.text] : []
    )
    for (const {id, title} of snap.groups)
      if (
        !kept.has(id) &&
        !names.includes(escapeGroupName(title) || '(unnamed group)')
      )
        return `left out group ${title}`
    for (const ids of [got.closes, got.moves, want.closes, want.moves])
      ids.sort((l, r) => l - r)
    if (!Bun.deepEquals(got, want))
      return `listed ${JSON.stringify(got)}, not ${JSON.stringify(want)}`
    return
  }))

/**
 * checks random documents, one seed each. a failure shows its seed, and the
 * documents with every line dropped that it doesn't need.
 */
function fuzz(
  runs: number,
  newTexts: (rnd: Rnd) => string[],
  check: (texts: readonly string[]) => string | undefined
): void {
  for (let seed = 1; seed <= runs; seed++) {
    const texts = newTexts(newRnd(seed))
    if (!check(texts)) continue
    const small = shrink(texts, check)
    expect.unreachable(
      [
        `seed ${seed}: ${check(small)}`,
        ...small.map(text => JSON.stringify(text))
      ].join('\n')
    )
  }
}

function shrink(
  texts: readonly string[],
  check: (texts: readonly string[]) => string | undefined
): readonly string[] {
  for (const line of new Set(texts.flatMap(text => text.split(/(?<=\n)/))))
    // from every document at once, then from each.
    for (const only of [undefined, ...texts.keys()]) {
      const fewer = texts.map((text, i) =>
        only == null || only === i ? dropLine(text, line) : text
      )
      if (
        fewer.some((text, i) => text !== texts[i]) &&
        fewer.every(isWritten) &&
        check(fewer)
      )
        return shrink(fewer, check)
    }
  return texts
}

/** a browser holding a document's tabs, as `querySnap()` reads it. */
function readSnap(text: string): Snap {
  const {wins, groups} = FakeBrowser.of(text)
  return {
    wins: wins.map(({id, tabs}) => ({id, tabs, activeTabID: undefined})),
    groups: [...groups].map(([id, group]) => ({id, ...group}))
  }
}

/** whether text is a document as Linear Tabs writes it. */
function isWritten(text: string): boolean {
  const result = parse(text)
  return result.type === 'Doc' && serialize(result) === text
}

function dropLine(text: string, line: string): string {
  const lines = text.split(/(?<=\n)/)
  const at = lines.indexOf(line)
  return at < 0 ? text : lines.toSpliced(at, 1).join('')
}

function merge(
  base: string,
  file: string,
  browser: string
): {text: string; lost: string} {
  const {lines, lost} = mergeThreeWay(
    ...([base, file, browser].map(text => text.split('\n').slice(0, -1)) as [
      string[],
      string[],
      string[]
    ])
  )
  return {
    text: lines.map(ln => `${ln}\n`).join(''),
    lost: lost.flatMap(change => [...change.base, ...change.browser]).join('\n')
  }
}

/** a document in any line ending, indent, and final newline. */
function newDoc(rnd: Rnd): string[] {
  let text = formatWins(newWins(rnd))
  if (rnd(2)) text = text.replaceAll('  ', '\t')
  if (rnd(2)) text = text.replaceAll('\n', '\r\n')
  // a lone line without an ending can't show which kind it is.
  return [rnd(4) ? text : text.replace(/\r?\n$/, '')]
}

/** a base, then the file and the browser, each edited from it. */
function newEdits(rnd: Rnd): string[] {
  const base = newWins(rnd)
  return [
    formatWins(base),
    formatWins(editWins(rnd, base, 'file', 7)),
    formatWins(editWins(rnd, base, 'browser', rnd(2) ? 1 : 7))
  ]
}

/** a seeded random number generator (mulberry32): ints below max. */
function newRnd(seed: number): Rnd {
  return max => {
    seed = (seed + 0x6d_2b_79_f5) | 0 // wraps, as mulberry32 does.
    let hash = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    hash = (hash + Math.imul(hash ^ (hash >>> 7), 61 | hash)) ^ hash
    return ((hash ^ (hash >>> 14)) >>> 0) % max
  }
}

function newWins(rnd: Rnd): FakeGroup[][] {
  return Array.from({length: 1 + rnd(2)}, () =>
    Array.from({length: 1 + rnd(3)}, (_, i) => ({
      heading: !i && !rnd(4) ? 'pin' : headings[rnd(headings.length)],
      // few URLs, so some are on several lines.
      tabs: Array.from(
        {length: 1 + rnd(3)},
        () => `https://t${rnd(9)}/${rnd(3) ? '' : '\nhttps://comment/'}`
      )
    }))
  )
}

/** with 1 op, only opens tabs; with all 7, changes anything. */
function editWins(
  rnd: Rnd,
  wins: readonly (readonly FakeGroup[])[],
  side: string,
  ops: 1 | 7
): FakeGroup[][] {
  const edited = structuredClone(wins) as FakeGroup[][]
  for (let i = 1 + rnd(3); i > 0; i--) {
    const spots = edited.flatMap(win =>
      win.flatMap(group => (group.tabs.length ? [{win, group}] : []))
    )
    if (!spots.length) break
    const {win, group} = spots[rnd(spots.length)]!
    const at = rnd(group.tabs.length)
    const op = rnd(ops)
    if (op === 0) group.tabs.splice(at + rnd(2), 0, `https://${side}${i}/`)
    else if (op === 1) group.tabs.splice(at, 1)
    else if (op === 2) {
      const {tabs} = spots[rnd(spots.length)]!.group
      tabs.splice(rnd(tabs.length + 1), 0, ...group.tabs.splice(at, 1))
    } else if (op === 3)
      win.splice(win.indexOf(group) + 1, 0, {
        heading: undefined,
        tabs: group.tabs.splice(at)
      })
    else if (op === 4) group.heading = undefined
    else if (op === 5) {
      // a browser keeps its windows in order.
      if (side === 'file') edited.reverse()
    } else group.tabs[at] += `\n${side} comment`
  }
  return edited
}

function formatWins(wins: readonly (readonly FakeGroup[])[]): string {
  let text = ''
  for (const win of wins) {
    const groups = win.filter(group => group.tabs.length)
    if (groups.length && text) text += '\n'
    for (const [i, {heading, tabs}] of groups.entries()) {
      if (heading) text += `${heading}\n`
      else if (heading === '' && (i || text)) text += '\n'
      const indent = heading == null ? '' : '  '
      for (const tab of tabs)
        text += `${indent}${tab.replaceAll('\n', `\n${indent}  `)}\n`
    }
  }
  return text
}

/** how many tabs have each URL, or undefined if text doesn't parse. */
function countTabs(text: string): Map<string, number> | undefined {
  const counts = new Map<string, number>()
  if (!text.trim()) return counts // reads as a lone new tab.
  const result = parse(text)
  if (result.type === 'Failed') return
  for (const node of result.wins.flatMap(win => win.nodes))
    for (const {url} of node.type === 'Tab' ? [node] : node.tabs)
      counts.set(url, (counts.get(url) ?? 0) + 1)
  return counts
}

/** each tab's window by URL, without URLs on several lines. */
function readWinsByURL(text: string): Map<string, number> {
  const result = parse(text)
  if (result.type === 'Failed') throw Error(`${JSON.stringify(text)} fails`)
  const counts = countTabs(text)!
  return new Map(
    result.wins.flatMap((win, i) =>
      win.nodes
        .flatMap(node => (node.type === 'Tab' ? [node] : node.tabs))
        .filter(tab => counts.get(tab.url) === 1)
        .map(tab => [tab.url, i] as const)
    )
  )
}

/** text without the tabs editWins() opened in the browser. */
function dropOpened(text: string): string {
  return text.replace(/^ *https:\/\/browser\d\/\n/gm, '')
}
