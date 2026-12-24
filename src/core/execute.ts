import type {Anchor, GroupRef, NewRef, Op, TabRef, WinRef} from './diff.ts'
import {diff} from './diff.ts'
import {match, tabsOf, withURLs} from './match.ts'
import type {Doc, Snap, Tab, TabStrip} from './model.ts'
import {isNewTab, sameTabURL} from './url.ts'

export type OpFailure = {op: Op; msg: string}

export type Applied = {
  /** the doc, less any tab closed by hand meanwhile, which stays closed. */
  doc: Doc
  /** the browser after the last pass, which failures and doc are judged by. */
  snap: Snap
  failures: OpFailure[]
  /**
   * the URL each tab stands for, by tab ID: the file's for one this opened,
   * else the one it showed at the start. a redirected tab shows another.
   */
  urlsByTabID: ReadonlyMap<number, string>
}

/**
 * most passes of diff and execute before giving up. each pass plans again
 * from a fresh snapshot, so it retries a failed op, eg after Chromium's brief
 * "Tabs cannot be edited right now (user may be dragging a tab).", drops one
 * on a tab closed meanwhile, and catches a tab moved by hand during the pass
 * (readme: .tabs ↔ Browser Sync).
 */
const maxPasses: number = 3
/** wait before a pass that follows failures, so a brief refusal can end. */
const retryDelayMillis: number = 200

/**
 * diffs and executes until the browser matches the doc, re-reading the
 * browser after each pass, and returns the failures of the last pass; with
 * none, each op still left once the passes are spent, so a browser that
 * never matches is never taken for synced. a tab whose URL changes meanwhile,
 * eg by a redirect, still counts as the one it was, so it isn't opened again.
 * start is the browser the doc was made for: a tab opened, closed, or sent to
 * another page by hand since stays so, and the next write tells the file.
 */
export async function apply(
  doc: Readonly<Doc>,
  strip: Readonly<TabStrip>,
  start: Readonly<Snap>
): Promise<Applied> {
  const urlsByTabID = new Map(readURLs(start))
  let ops = diff(start, doc)
  // the tabs the first pass means to close: only those were asked about.
  const closable = new Set(
    ops.flatMap(op =>
      op.type === 'CloseTabs'
        ? op.tabs.filter(tab => typeof tab === 'number')
        : []
    )
  )
  let kept: Doc = doc
  let snap: Snap = start
  let failures: OpFailure[] = []
  for (let pass = 1; ops.length; pass++) {
    if (pass > maxPasses) {
      if (failures.length) break
      const msg = `still doesn't match the file after ${maxPasses} tries`
      failures = ops.map(op => ({op, msg}))
      break
    }
    failures = await execute(ops, strip, urlsByTabID)
    if (failures.length && pass < maxPasses)
      await new Promise(resolve => setTimeout(resolve, retryDelayMillis))
    snap = await strip.querySnap()
    const urls = new Map(readURLs(snap))
    for (const tabID of closable) {
      const url = urls.get(tabID)
      if (url != null && !sameTabURL(url, urlsByTabID.get(tabID)!))
        closable.delete(tabID)
    }
    const others = [
      // you may have meant the one the edit closes, so only one goes.
      ...[...closable].map(tabID => urlsByTabID.get(tabID)!),
      // or the same tab, as Chromium gives one another ID to free its memory.
      ...[...urls]
        .filter(([tabID]) => !urlsByTabID.has(tabID))
        .map(([, url]) => url)
    ]
    const closed = [...urlsByTabID]
      .filter(([tabID]) => !urls.has(tabID) && !closable.has(tabID))
      .filter(([, url]) => !take(others, url))
      .map(([tabID]) => tabID)
    kept = withoutTabs(doc, start, urlsByTabID, new Set(closed))
    ops = diff(withURLs(snap, urlsByTabID), kept).flatMap((op): Op[] => {
      if (op.type !== 'CloseTabs') return [op]
      const tabs = op.tabs.filter(
        tab => typeof tab !== 'number' || closable.has(tab)
      )
      return tabs.length ? [{...op, tabs}] : []
    })
  }
  return {
    doc: kept,
    snap,
    failures: ops.length ? failures : [],
    urlsByTabID
  }
}

/**
 * runs ops in order, each once; a failed op is skipped, left for `apply()`'s
 * next pass. an op needing a tab or window whose create failed is skipped
 * unreported, since that create's failure already names it. adds each tab it
 * opens to urlsByTabID, with the URL it asked for.
 */
export async function execute(
  ops: readonly Op[],
  strip: Readonly<TabStrip>,
  urlsByTabID: Map<number, string>
): Promise<OpFailure[]> {
  const ids: {[ref: NewRef]: number} = {}
  const failures: OpFailure[] = []
  for (const op of ops) {
    try {
      await runOp(op, strip, ids, urlsByTabID)
    } catch (err) {
      if (err instanceof NeverCreatedError) continue
      failures.push({op, msg: err instanceof Error ? err.message : String(err)})
    }
  }
  return failures
}

/** a ref whose create failed. `execute()` skips it, so it's never logged. */
class NeverCreatedError extends Error {}

async function runOp(
  op: Readonly<Op>,
  strip: Readonly<TabStrip>,
  ids: {[ref: NewRef]: number},
  urlsByTabID: Map<number, string>
): Promise<void> {
  const id = (ref: TabRef | WinRef | GroupRef): number => {
    if (typeof ref === 'number') return ref
    const resolved = ids[ref]
    if (resolved == null)
      throw new NeverCreatedError(`${ref} was never created`)
    return resolved
  }
  switch (op.type) {
    case 'CreateWin': {
      const seed = op.seed
      const created = await strip.createWin(
        seed.type === 'Move'
          ? {tabID: seed.tabID}
          : seed.type === 'Open'
            ? {url: openURL(seed.url)}
            : {url: undefined}
      )
      ids[op.win] = created.winID
      if (seed.type !== 'Move') ids[seed.tab] = created.tabID
      if (seed.type === 'Open') urlsByTabID.set(created.tabID, seed.url)
      return
    }
    case 'CreateTab': {
      const tabID = await strip.createTab(id(op.win), openURL(op.url))
      ids[op.tab] = tabID
      urlsByTabID.set(tabID, op.url)
      return
    }
    case 'SetPinned':
      return await strip.setPinned(id(op.tab), op.pinned)
    case 'Ungroup':
      return await strip.ungroup(op.tabIDs)
    case 'MoveGroup': {
      const winID = id(op.win)
      const target = await readAnchorIndex(op.after, winID, strip, id)
      const group = await strip.queryGroup(op.groupID)
      if (group.winID !== winID)
        return await strip.moveGroup(op.groupID, winID, target)
      if (group.first === target) return
      // moving right, the group's own tabs leave first.
      const index =
        group.first < target ? target - (group.last - group.first + 1) : target
      return await strip.moveGroup(op.groupID, winID, index)
    }
    case 'Move': {
      const winID = id(op.win)
      const target = await readAnchorIndex(op.after, winID, strip, id)
      const tab = await strip.queryTab(id(op.tab))
      if (tab.winID !== winID)
        return await strip.moveTab(id(op.tab), winID, target)
      if (tab.index === target) return
      return await strip.moveTab(
        id(op.tab),
        winID,
        tab.index < target ? target - 1 : target
      )
    }
    case 'Group': {
      const groupID = await strip.group(
        op.tabs.map(id),
        typeof op.group === 'number' ? op.group : undefined,
        id(op.win)
      )
      if (typeof op.group !== 'number') ids[op.group] = groupID
      return
    }
    case 'SetGroupTitle':
      return await strip.setGroupTitle(id(op.group), op.title)
    case 'CloseTabs': {
      // a tab sent to another page since is new, so it stays.
      const {wins} = await strip.querySnap()
      const tabs = wins.flatMap(win => win.tabs)
      return await strip.closeTabs(
        op.tabs.map(id).filter(tabID => {
          const url = tabs.find(tab => tab.id === tabID)?.url
          return url != null && sameTabURL(url, urlsByTabID.get(tabID) ?? url)
        })
      )
    }
  }
}

/** the index just after the anchor, in the live browser. */
async function readAnchorIndex(
  anchor: Readonly<Anchor>,
  winID: number,
  strip: Readonly<TabStrip>,
  id: (ref: TabRef) => number
): Promise<number> {
  if (anchor.type === 'Start') return 0
  let found: {winID: number; last: number}
  if (anchor.type === 'AfterTab') {
    const tab = await strip.queryTab(id(anchor.tab))
    found = {winID: tab.winID, last: tab.index}
  } else found = await strip.queryGroup(anchor.groupID)
  if (found.winID !== winID)
    throw Error(`anchor for window ${winID} is in window ${found.winID}`)
  return found.last + 1
}

/**
 * a new tab opens with no URL, so the browser shows its own new tab page,
 * whichever new tab URL the file has.
 */
function openURL(url: string): string | undefined {
  return isNewTab(url) ? undefined : url
}

function readURLs(snap: Readonly<Snap>): [tabID: number, url: string][] {
  return snap.wins.flatMap(win => win.tabs.map(tab => [tab.id, tab.url]))
}

/** removes a value once, and returns whether it was there. */
function take<T>(vals: T[], val: T): boolean {
  const at = vals.indexOf(val)
  if (at >= 0) vals.splice(at, 1)
  return at >= 0
}

/**
 * drops each closed tab's own line, the one it matched at the start or was
 * opened for, since a tab you kept may have the same URL.
 */
function withoutTabs(
  doc: Readonly<Doc>,
  start: Readonly<Snap>,
  urlsByTabID: ReadonlyMap<number, string>,
  closed: ReadonlySet<number>
): Doc {
  const {tabs} = match(doc, start)
  const matched = new Map([...tabs].map(([tab, {id}]) => [id, tab]))
  const opened = Map.groupBy(
    doc.wins.flatMap(tabsOf).filter(tab => !tabs.has(tab)),
    tab => tab.url
  )
  const gone = new Set<Tab | undefined>()
  for (const [tabID, url] of urlsByTabID) {
    const tab = matched.get(tabID) ?? opened.get(url)?.shift()
    if (closed.has(tabID)) gone.add(tab)
  }
  return {
    ...doc,
    wins: doc.wins
      .map(win => ({
        ...win,
        nodes: win.nodes
          .map(node =>
            node.type === 'Tab'
              ? node
              : {...node, tabs: node.tabs.filter(tab => !gone.has(tab))}
          )
          .filter(node =>
            node.type === 'Tab' ? !gone.has(node) : node.tabs.length
          )
      }))
      .filter(win => win.nodes.length)
  }
}
