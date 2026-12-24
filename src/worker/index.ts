// the worker's entrypoint: every listener is registered here, synchronously,
// so Chromium can wake the worker for them.
import {ChromeStrip} from './browser-state.ts'
import type {Reask} from './decide.ts'
import {
  hasAccess,
  readFileChanged,
  readFileText,
  writeFileText
} from './file.ts'
import {fire} from './fire.ts'
import {FocusPoll, readFocusedWinID} from './focus-poll.ts'
import type {Msg} from './msgs.ts'
import {isMsg, sendMsg} from './msgs.ts'
import {badgeText} from './notify.ts'
import type {StartKind} from './start.ts'
import {startKind} from './start.ts'
import {Store} from './store.ts'
import type {Status} from './store.ts'
import type {SyncFile} from './sync.ts'
import {Sync} from './sync.ts'
import {findLostTab, winTypes, WinWatch} from './windows.ts'

/**
 * a worker woken for anything but browser start finishes earlier work after
 * this.
 */
const resumeDelayMillis: number = 500

const store: Store = Store.open()
const sync: Sync = new Sync(
  store,
  new ChromeStrip(),
  {showStatus, openPrompt, showPrompt, refreshPages},
  openFile
)

const focusPoll: FocusPoll = new FocusPoll({
  focusedWinID: async () =>
    await readFocusedWinID(async () => await browser.windows.getLastFocused()),
  autoSyncFile: async () => await sync.autoSyncFile(),
  onFocusChanged: async winID => await sync.onFocusChanged(winID),
  checkFile: async file => await sync.checkFile(file),
  sleep: async millis =>
    await new Promise(resolve => setTimeout(resolve, millis)),
  reportError
})

const winWatch: WinWatch = new WinWatch({
  getAll: async () => await browser.windows.getAll({windowTypes: winTypes}),
  onBrowserEvent: async () => await sync.onBrowserEvent(),
  onTabCreated: () => sync.onTabCreated(),
  onTabURL: async (tabID, url) => await sync.onTabURL(tabID, url),
  onWinClosing: () => sync.onWinClosing(),
  onWinRemoved: async winID => await sync.onWinRemoved(winID)
})

browser.runtime.onStartup.addListener(fire(async () => await start('Startup')))
// a reload, by Update in chrome://extensions or Chromium updating the
// extension, is an onInstalled 'update'; a browser update reports at startup.
browser.runtime.onInstalled.addListener(
  fire(
    async (details: {reason: string}) => await start(startKind(details.reason))
  )
)

browser.action.onClicked.addListener(
  () => void browser.runtime.openOptionsPage()
)

browser.runtime.onMessage.addListener(async (msg: unknown) => {
  if (!isMsg(msg)) return
  try {
    await onMsg(msg)
  } finally {
    // a message can start sync on its own, eg Open File… allowing the file
    // again, or manual sync ending, and with it polling.
    void focusPoll.run()
  }
})

browser.windows.onCreated.addListener(
  fire(async (win: browser.windows.Window) => await winWatch.onCreated(win)),
  {windowTypes: winTypes}
)
browser.windows.onRemoved.addListener(
  fire(async (winID: number) => await winWatch.onRemoved(winID)),
  {windowTypes: winTypes}
)
browser.tabs.onCreated.addListener(tab =>
  fire(async () => await winWatch.onWinEvent(tab.windowId, 'TabCreated'))()
)
// fire() runs each handler at once; the inner function keeps Chromium's argument
// types.
browser.tabs.onUpdated.addListener((_tabID, change, tab) =>
  fire(async () => {
    if (
      change.url != null ||
      change.pinned != null ||
      change.groupId != null ||
      change.title != null
    )
      await winWatch.onWinEvent(tab.windowId, 'Change')
  })()
)
// saved at once, so a later worker's resume() knows the tab navigated.
browser.tabs.onUpdated.addListener((tabID, change, tab) =>
  fire(async () => {
    if (change.url != null) await winWatch.onTabURL(tabID, change.url, tab)
  })()
)
browser.tabs.onRemoved.addListener((_tabID, info) =>
  fire(
    async () =>
      await winWatch.onWinEvent(
        info.windowId,
        info.isWindowClosing ? 'WinClosing' : 'Change'
      )
  )()
)
browser.tabs.onMoved.addListener((_tabID, info) =>
  fire(async () => await winWatch.onWinEvent(info.windowId, 'Change'))()
)
browser.tabs.onAttached.addListener((_tabID, info) =>
  fire(async () => await winWatch.onWinEvent(info.newWindowId, 'Change'))()
)
browser.tabs.onDetached.addListener((_tabID, info) =>
  fire(async () => await winWatch.onWinEvent(info.oldWindowId, 'Change'))()
)
browser.tabs.onReplaced.addListener(addedTabID =>
  fire(async () => {
    const tab = await browser.tabs.get(addedTabID)
    await winWatch.onWinEvent(tab.windowId, 'Change')
  })()
)
for (const ev of [
  browser.tabGroups.onCreated,
  browser.tabGroups.onRemoved,
  browser.tabGroups.onMoved
])
  ev.addListener(group =>
    fire(async () => await winWatch.onWinEvent(group.windowId, 'Change'))()
  )
// a rename, or a collapse or color change, which the file doesn't hold but
// costs only a write that changes nothing.
browser.tabGroups.onUpdated.addListener(group =>
  fire(async () => await winWatch.onWinEvent(group.windowId, 'Change'))()
)
// the fast path; FocusPoll covers what it misses.
browser.windows.onFocusChanged.addListener(
  fire(async (winID: number) => await focusPoll.onFocusEvent(winID))
)

setTimeout(
  fire(async () => {
    try {
      await sync.resume()
    } finally {
      // after resume(), so a stopped worker's unfinished sync is redone
      // before any focus read.
      void focusPoll.run()
    }
  }),
  resumeDelayMillis
)

/** tab IDs are valid for one browser session, so the session store is too. */
async function start(kind: StartKind): Promise<void> {
  await sync.start(kind, store.clearSession(kind))
}

async function onMsg(msg: Readonly<Msg>): Promise<void> {
  switch (msg.type) {
    case 'Picked':
      return await sync.switchFile()
    case 'Regranted':
      return await sync.regranted()
    case 'Unlink':
      return await sync.unlinkFile()
    case 'Read':
      return await sync.read()
    case 'Write':
      return await sync.write()
    case 'EndManualSync':
      return await sync.endManualSync()
    case 'Restore':
      return await sync.restore(msg.backupID)
    case 'ClearBackups':
      return await sync.clearBackups()
    case 'ShowQuestion':
      return await sync.showQuestion()
    case 'ConfirmAnswer':
      await sync.answer(msg.key, msg.ok)
      // one ignored stores nothing, so its page wouldn't hear otherwise.
      return await refreshPages()
    case 'Status':
      return
  }
}

async function openFile(): Promise<SyncFile | undefined> {
  const handle = await store.getLocal('handle')
  if (!handle) return
  return {
    name: handle.name,
    hasAccess: async () => await hasAccess(handle),
    readChanged: async stamp => await readFileChanged(handle, stamp),
    readText: async () => await readFileText(handle),
    writeText: async (text, over) => await writeFileText(handle, text, over)
  }
}

async function showStatus(stat: Readonly<Status> | undefined): Promise<void> {
  await browser.action.setBadgeText({text: badgeText(stat)})
  await browser.action.setBadgeBackgroundColor({color: '#c5221f'})
}

/**
 * has open pages render again, eg when a confirmation opens or closes: the
 * prompt page closes on one once answered. with no file linked, no status is
 * stored, as at install.
 */
async function refreshPages(): Promise<void> {
  await sendMsg({
    type: 'Status',
    status: (await store.getLocal('status')) ?? {
      filename: undefined,
      lastSyncAt: undefined,
      problems: []
    }
  })
}

async function openPrompt(): Promise<number | undefined> {
  const win = await browser.windows.create({
    url: browser.runtime.getURL('prompt.html'),
    type: 'popup',
    width: 520,
    height: 560
  })
  return win?.id
}

async function showPrompt(winID: number, reask: Reask): Promise<boolean> {
  try {
    const url = browser.runtime.getURL('prompt.html')
    const win = await browser.windows.get(winID, {populate: true})
    const lostTabID = findLostTab(win.tabs ?? [], url)
    if (lostTabID != null) await browser.tabs.update(lostTabID, {url})
    if (reask === 'Focus') await browser.windows.update(winID, {focused: true})
  } catch {
    // no window with this ID: closed.
    return false
  }
  return true
}
