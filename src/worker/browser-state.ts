import type {Snap, TabStrip} from '../core/model.ts'
import {parseURL, readTitle} from '../core/url.ts'

/** the tab strip over `browser.*`; ignores incognito and non-normal windows. */
export class ChromeStrip implements TabStrip {
  async opensFileURLs(): Promise<boolean> {
    return await browser.extension.isAllowedFileSchemeAccess()
  }

  async querySnap(): Promise<Snap> {
    const wins = await browser.windows.getAll({
      populate: true,
      windowTypes: ['normal']
    })
    const normal = wins.filter(win => !win.incognito)
    // with only an incognito window left, `tabGroups.query()` throws "No current
    // window".
    if (!normal.length) return {wins: [], groups: []}
    const groups = await browser.tabGroups.query({})
    const winIDs = new Set(normal.map(win => win.id))
    return {
      wins: normal.map(win => ({
        id: win.id!,
        activeTabID: win.tabs?.find(tab => tab.active)?.id,
        tabs: (win.tabs ?? []).flatMap(tab => {
          // a tab that's still loading has only a pending URL.
          const url = parseURL(tab.url || tab.pendingUrl || '')
          if (url == null || tab.id == null) return []
          return [
            {
              id: tab.id,
              url,
              title: readTitle(url, tab.title ?? ''),
              pinned: tab.pinned,
              groupID: tab.groupId
            }
          ]
        })
      })),
      groups: groups
        .filter(group => winIDs.has(group.windowId))
        .map(group => ({
          id: group.id,
          winID: group.windowId,
          title: group.title ?? ''
        }))
    }
  }

  async queryTab(tabID: number): Promise<{winID: number; index: number}> {
    const tab = await browser.tabs.get(tabID)
    return {winID: tab.windowId, index: tab.index}
  }

  async queryGroup(
    groupID: number
  ): Promise<{winID: number; first: number; last: number}> {
    const tabs = await browser.tabs.query({groupId: groupID})
    if (!tabs.length) throw Error(`group ${groupID} has no tabs`)
    const indexes = tabs.map(tab => tab.index)
    return {
      winID: tabs[0]!.windowId,
      first: Math.min(...indexes),
      last: Math.max(...indexes)
    }
  }

  async createWin(
    seed: {readonly tabID: number} | {readonly url: string | undefined}
  ): Promise<{winID: number; tabID: number}> {
    const win = await browser.windows.create(
      'tabID' in seed
        ? {tabId: seed.tabID}
        : seed.url == null
          ? {}
          : {url: seed.url}
    )
    const tabID = win?.tabs?.[0]?.id
    if (win?.id == null || tabID == null)
      throw Error('windows.create returned no window or tab')
    return {winID: win.id, tabID}
  }

  async createTab(winID: number, url: string | undefined): Promise<number> {
    const tab = await browser.tabs.create(
      url == null
        ? {windowId: winID, active: false}
        : {windowId: winID, url, active: false}
    )
    if (tab.id == null) throw Error(`tabs.create returned no ID for ${url}`)
    return tab.id
  }

  async setPinned(tabID: number, pinned: boolean): Promise<void> {
    await browser.tabs.update(tabID, {pinned})
  }

  async ungroup(tabIDs: readonly number[]): Promise<void> {
    await browser.tabs.ungroup([...tabIDs] as [number, ...number[]])
  }

  async moveGroup(
    groupID: number,
    winID: number,
    index: number
  ): Promise<void> {
    await browser.tabGroups.move(groupID, {windowId: winID, index})
  }

  async moveTab(tabID: number, winID: number, index: number): Promise<void> {
    await browser.tabs.move(tabID, {windowId: winID, index})
  }

  async group(
    tabIDs: readonly number[],
    groupID: number | undefined,
    winID: number
  ): Promise<number> {
    const tabIds = [...tabIDs] as [number, ...number[]]
    return await browser.tabs.group(
      groupID == null
        ? {tabIds, createProperties: {windowId: winID}}
        : {tabIds, groupId: groupID}
    )
  }

  async setGroupTitle(groupID: number, title: string): Promise<void> {
    await browser.tabGroups.update(groupID, {title})
  }

  async closeTabs(tabIDs: readonly number[]): Promise<void> {
    await browser.tabs.remove([...tabIDs])
  }
}
