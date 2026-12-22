import type {Anchor, GroupRef, NewRef, Op, TabRef, WinRef} from './diff.ts'
import {diff} from './diff.ts'
import {withURLs} from './match.ts'
import type {Doc, Snap, TabStrip} from './model.ts'
import {isNewTab} from './url.ts'

export type OpFailure = {op: Op; msg: string}

export type Applied = {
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
 * start is the browser the doc was made for, so a tab opened since is spared.
 */
export async function apply(
  doc: Readonly<Doc>,
  strip: Readonly<TabStrip>,
  start: Readonly<Snap>
): Promise<Applied> {
  const urlsByTabID = new Map(
    start.wins.flatMap(win => win.tabs.map(tab => [tab.id, tab.url] as const))
  )
  let ops = diff(start, doc)
  // later passes close only tabs the first meant to: a tab the user opens
  // meanwhile, eg by Ctrl+T, was never asked about, so it stays, and the
  // next write adds it to the file.
  const closable = new Set(
    ops.flatMap(op =>
      op.type === 'CloseTabs'
        ? op.tabs.filter(tab => typeof tab === 'number')
        : []
    )
  )
  const plan = async (): Promise<Op[]> => {
    const snap = withURLs(await strip.querySnap(), urlsByTabID)
    return diff(snap, doc).flatMap((op): Op[] => {
      if (op.type !== 'CloseTabs') return [op]
      const tabs = op.tabs.filter(
        tab => typeof tab !== 'number' || closable.has(tab)
      )
      return tabs.length ? [{...op, tabs}] : []
    })
  }
  let failures: OpFailure[] = []
  for (let pass = 0; pass < maxPasses; pass++) {
    if (pass) {
      if (failures.length)
        await new Promise(resolve => setTimeout(resolve, retryDelayMillis))
      ops = await plan()
    }
    if (!ops.length) return {failures: [], urlsByTabID}
    failures = await execute(ops, strip, urlsByTabID)
  }
  if (!failures.length)
    failures = (await plan()).map(op => ({
      op,
      msg: `still doesn't match the file after ${maxPasses} tries`
    }))
  return {failures, urlsByTabID}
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
    case 'CloseTabs':
      return await strip.closeTabs(op.tabs.map(id))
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
