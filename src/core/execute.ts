import type {Anchor, GroupRef, NewRef, Op, TabRef, WinRef} from './diff.ts'
import {diff} from './diff.ts'
import type {Doc, Snap} from './model.ts'
import {isNewTab} from './url.ts'

/**
 * the browser calls ops need; over `browser.*` at runtime, in memory in tests.
 */
export type TabStrip = {
  querySnap(): Promise<Snap>
  queryTab(tabID: number): Promise<{windowID: number; index: number}>
  /** the window and the indexes of the group's first and last tabs. */
  queryGroup(groupID: number): Promise<{
    windowID: number
    first: number
    last: number
  }>
  createWindow(
    seed: {tabID: number} | {url: string | undefined}
  ): Promise<{windowID: number; tabID: number}>
  /** opens the browser's own new tab page when url is undefined. */
  createTab(windowID: number, url: string | undefined): Promise<number>
  setPinned(tabID: number, pinned: boolean): Promise<void>
  ungroup(tabIDs: number[]): Promise<void>
  moveGroup(groupID: number, windowID: number, index: number): Promise<void>
  moveTab(tabID: number, windowID: number, index: number): Promise<void>
  /** adds tabs to a group, or to a new one when groupID is undefined. */
  group(
    tabIDs: number[],
    groupID: number | undefined,
    windowID: number
  ): Promise<number>
  setGroupTitle(groupID: number, title: string): Promise<void>
  closeTabs(tabIDs: number[]): Promise<void>
}

export type OpFailure = {op: Op; msg: string}

/**
 * most passes of diff and execute before giving up (readme: How Sync Works).
 */
const maxPasses: number = 3
const retryDelayMillis: number = 200

/**
 * diffs and executes until the browser matches the doc, re-reading the
 * browser after each pass, and returns the failures of the last pass; with
 * none, each op still left once the passes are spent, so a browser that
 * never matches is never taken for synced.
 */
export async function apply(
  doc: Readonly<Doc>,
  strip: Readonly<TabStrip>
): Promise<OpFailure[]> {
  let failures: OpFailure[] = []
  for (let pass = 0; pass < maxPasses; pass++) {
    const ops = diff(await strip.querySnap(), doc)
    if (!ops.length) return []
    failures = await execute(ops, strip)
  }
  if (failures.length) return failures
  return diff(await strip.querySnap(), doc).map(op => ({
    op,
    msg: `still doesn't match the file after ${maxPasses} tries`
  }))
}

/**
 * runs ops in order, retrying a failure once; failed ops are skipped. an op
 * needing a tab or window whose create failed is skipped unreported, since
 * that create's failure already names it.
 */
export async function execute(
  ops: readonly Op[],
  strip: Readonly<TabStrip>
): Promise<OpFailure[]> {
  const ids = new Map<NewRef, number>()
  const failures: OpFailure[] = []
  for (const op of ops) {
    try {
      await runOp(op, strip, ids)
    } catch (err) {
      if (err instanceof NeverCreatedError) continue
      await new Promise(resolve => setTimeout(resolve, retryDelayMillis))
      try {
        await runOp(op, strip, ids)
      } catch (err) {
        failures.push({
          op,
          msg: err instanceof Error ? err.message : String(err)
        })
      }
    }
  }
  return failures
}

class NeverCreatedError extends Error {}

async function runOp(
  op: Readonly<Op>,
  strip: Readonly<TabStrip>,
  ids: Map<NewRef, number>
): Promise<void> {
  const id = (ref: TabRef | WinRef | GroupRef): number => {
    if (typeof ref === 'number') return ref
    const resolved = ids.get(ref)
    if (resolved == null)
      throw new NeverCreatedError(`${ref} was never created`)
    return resolved
  }
  switch (op.type) {
    case 'CreateWindow': {
      const seed = op.seed
      const created = await strip.createWindow(
        seed.type === 'Move'
          ? {tabID: seed.tabID}
          : seed.type === 'Open'
            ? {url: openURL(seed.url)}
            : {url: undefined}
      )
      ids.set(op.window, created.windowID)
      if (seed.type !== 'Move') ids.set(seed.tab, created.tabID)
      return
    }
    case 'CreateTab':
      ids.set(op.tab, await strip.createTab(id(op.window), openURL(op.url)))
      return
    case 'SetPinned':
      return await strip.setPinned(id(op.tab), op.pinned)
    case 'Ungroup':
      return await strip.ungroup(op.tabIDs)
    case 'MoveGroup': {
      const windowID = id(op.window)
      const target = await readAnchorIndex(op.after, windowID, strip, id)
      const group = await strip.queryGroup(op.groupID)
      if (group.windowID !== windowID)
        return await strip.moveGroup(op.groupID, windowID, target)
      if (group.first === target) return
      // moving right, the group's own tabs leave first.
      const index =
        group.first < target ? target - (group.last - group.first + 1) : target
      return await strip.moveGroup(op.groupID, windowID, index)
    }
    case 'Move': {
      const windowID = id(op.window)
      const target = await readAnchorIndex(op.after, windowID, strip, id)
      const tab = await strip.queryTab(id(op.tab))
      if (tab.windowID !== windowID)
        return await strip.moveTab(id(op.tab), windowID, target)
      if (tab.index === target) return
      return await strip.moveTab(
        id(op.tab),
        windowID,
        tab.index < target ? target - 1 : target
      )
    }
    case 'Group': {
      const groupID = await strip.group(
        op.tabs.map(id),
        typeof op.group === 'number' ? op.group : undefined,
        id(op.window)
      )
      if (typeof op.group !== 'number') ids.set(op.group, groupID)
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
  windowID: number,
  strip: Readonly<TabStrip>,
  id: (ref: TabRef) => number
): Promise<number> {
  if (anchor.type === 'Start') return 0
  const found =
    anchor.type === 'AfterTab'
      ? await strip
          .queryTab(id(anchor.tab))
          .then(tab => ({windowID: tab.windowID, last: tab.index}))
      : await strip.queryGroup(anchor.groupID)
  if (found.windowID !== windowID)
    throw Error(`anchor for window ${windowID} is in window ${found.windowID}`)
  return found.last + 1
}

/**
 * a new tab opens with no URL, so the browser shows its own new tab page,
 * whichever new tab URL the file has.
 */
function openURL(url: string): string | undefined {
  return isNewTab(url) ? undefined : url
}
