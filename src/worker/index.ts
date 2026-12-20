// the worker's entrypoint: every listener is registered here, synchronously,
// so Chrome can wake the worker for them.
import {ChromeStrip} from './browser-state.ts'
import {
  hasAccess,
  readFileChanged,
  readFileText,
  writeFileText
} from './file.ts'
import {fire} from './fire.ts'
import {isMsg, sendMsg} from './msgs.ts'
import {badgeText, notification} from './notify.ts'
import {startKind} from './start.ts'
import {Store} from './store.ts'
import type {Status} from './store.ts'
import type {SyncFile} from './sync.ts'
import {Sync} from './sync.ts'
import {findPage, hasPage, winTypes, WinWatch} from './windows.ts'

/**
 * a worker woken for anything but browser start finishes earlier work after
 * this.
 */
const resumeDelayMillis: number = 500

const store: Store = Store.open()
const sync: Sync = new Sync(
  store,
  new ChromeStrip(),
  {
    showStatus,
    askConfirm: async (_confirmation, kind) => {
      if (kind !== 'Ask' && !openingPrompt && !(await promptPageOpen()))
        return 'Closed'
      if (kind === 'Check') return 'Shown'
      await openPrompt()
      await refreshPages()
      return 'Shown'
    }
  },
  openFile
)

// tab IDs are valid for one browser session, so the session store is too.
browser.runtime.onStartup.addListener(
  fire(async () => await sync.start('Startup', store.clearSession()))
)
// a reload, by Update in chrome://extensions or Chrome updating the
// extension, is an onInstalled 'update'; a browser update reports at startup.
browser.runtime.onInstalled.addListener(
  fire(
    async (details: {reason: string}) =>
      await sync.start(startKind(details.reason), store.clearSession())
  )
)

browser.action.onClicked.addListener(
  () => void browser.runtime.openOptionsPage()
)
browser.notifications.onClicked.addListener(
  () => void browser.runtime.openOptionsPage()
)

browser.runtime.onMessage.addListener(async (msg: unknown) => {
  if (!isMsg(msg)) return
  switch (msg.type) {
    case 'Picked':
      return await sync.switchFile()
    case 'Regranted':
      return await sync.regranted()
    case 'Read':
      return await sync.read()
    case 'Write':
      return await sync.write()
    case 'EndManualSync':
      await sync.endManualSync()
      return await refreshPages()
    case 'Restore':
      return await sync.restore(msg.backupID)
    case 'ClearBackups':
      return await sync.clearBackups()
    case 'ConfirmAnswer':
      await sync.answerConfirm(msg.hash, msg.ok)
      return await refreshPages()
    case 'Status':
      return
  }
})

const winWatch: WinWatch = new WinWatch({
  getAll: async () => await browser.windows.getAll({windowTypes: winTypes}),
  promptPageOpen,
  confirmPending: async () =>
    (await store.getSession('pendingConfirm')) != null,
  onBrowserEvent: async kind => await sync.onBrowserEvent(kind),
  onPromptClosed: async () => await sync.onPromptClosed()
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
  fire(async () => {
    if (await winWatch.isIgnored(tab.windowId)) return
    sync.onTabCreated()
    await sync.onBrowserEvent('Structure')
  })()
)
// fire() runs each handler at once; the inner function keeps Chrome's argument
// types.
browser.tabs.onUpdated.addListener((_tabID, change, tab) =>
  fire(async () => {
    if (await winWatch.isIgnored(tab.windowId)) return
    if (change.url != null || change.pinned != null || change.groupId != null)
      await sync.onBrowserEvent('Structure')
    else if (change.title != null) await sync.onBrowserEvent('Title')
  })()
)
browser.tabs.onRemoved.addListener((_tabID, info) =>
  fire(async () => {
    if (await winWatch.isIgnored(info.windowId)) return
    await sync.onBrowserEvent('Structure')
  })()
)
browser.tabs.onMoved.addListener((_tabID, info) =>
  fire(async () => await winWatch.onWinEvent(info.windowId, 'Structure'))()
)
browser.tabs.onAttached.addListener((_tabID, info) =>
  fire(async () => await winWatch.onWinEvent(info.newWindowId, 'Structure'))()
)
browser.tabs.onDetached.addListener((_tabID, info) =>
  fire(async () => await winWatch.onWinEvent(info.oldWindowId, 'Structure'))()
)
browser.tabs.onReplaced.addListener(addedTabID =>
  fire(async () => {
    const tab = await browser.tabs.get(addedTabID)
    await winWatch.onWinEvent(tab.windowId, 'Structure')
  })()
)
for (const ev of [
  browser.tabGroups.onCreated,
  browser.tabGroups.onRemoved,
  browser.tabGroups.onMoved
])
  ev.addListener(group =>
    fire(async () => await winWatch.onWinEvent(group.windowId, 'Structure'))()
  )
// also a collapse or color change, which the file doesn't hold, so like a
// title it's written but never wins (readme: Which Side Wins).
browser.tabGroups.onUpdated.addListener(group =>
  fire(async () => await winWatch.onWinEvent(group.windowId, 'Title'))()
)
browser.windows.onFocusChanged.addListener(
  winID => void sync.onFocusChanged(winID)
)

setTimeout(() => void sync.resume(undefined), resumeDelayMillis)

async function openFile(): Promise<SyncFile | undefined> {
  const handle = await store.getLocal('handle')
  if (!handle) return
  return {
    name: handle.name,
    hasAccess: async () => await hasAccess(handle),
    readChanged: async stamp => await readFileChanged(handle, stamp),
    readText: async () => await readFileText(handle),
    writeText: async text => await writeFileText(handle, text)
  }
}

/** one notification, replaced or cleared as the status changes. */
const statusNotificationID: string = 'status'

async function showStatus(
  stat: Readonly<Status>,
  changed: boolean
): Promise<void> {
  await browser.action.setBadgeText({text: badgeText(stat)})
  await browser.action.setBadgeBackgroundColor({color: '#c5221f'})
  await sendMsg({type: 'Status', status: stat})
  const next = notification(stat, changed)
  if (next.type === 'Clear')
    await browser.notifications.clear(statusNotificationID)
  else if (next.type === 'Show')
    await browser.notifications.create(statusNotificationID, {
      type: 'basic',
      iconUrl: browser.runtime.getURL('icon-128.png'),
      title: next.title,
      message: next.msg
    })
}

/**
 * has open options pages render again, eg when a confirmation opens or closes.
 */
async function refreshPages(): Promise<void> {
  const stat = await store.getLocal('status')
  if (stat) await sendMsg({type: 'Status', status: stat})
}

let openingPrompt: Promise<void> | undefined

/**
 * every read of an unanswered file version asks again, so this focuses the
 * open question rather than stacking windows.
 */
async function promptPageOpen(): Promise<boolean> {
  return hasPage(
    await browser.tabs.query({}),
    browser.runtime.getURL('prompt.html')
  )
}

async function openPrompt(): Promise<void> {
  openingPrompt ??= (async () => {
    const url = browser.runtime.getURL('prompt.html')
    // found as askConfirm() found it open, a just-opened one included, so a
    // re-ask racing its load focuses it instead of opening a second.
    const tab = findPage(await browser.tabs.query({}), url)
    if (tab) await browser.windows.update(tab.windowId, {focused: true})
    else
      await browser.windows.create({
        url,
        type: 'popup',
        width: 520,
        height: 560
      })
  })().finally(() => {
    openingPrompt = undefined
  })
  await openingPrompt
}
