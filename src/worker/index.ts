// the worker's entrypoint: every listener is registered here, synchronously,
// so Chromium can wake the worker for them.
import {ChromeStrip} from './browser-state.ts'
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
/** the question last asked, to tell when a re-read changed it. */
let lastAsked: string | undefined
const sync: Sync = new Sync(
  store,
  new ChromeStrip(),
  {
    showStatus,
    askConfirm: async (confirmation, kind) => {
      if (kind !== 'Ask' && !openingPrompt && !(await promptPageOpen()))
        return 'Closed'
      const asked = JSON.stringify(confirmation)
      const changed = asked !== lastAsked
      lastAsked = asked
      if (kind === 'Check') {
        // a poll rebuilds the question, eg with a retitled tab's title, so
        // the prompt page shows it live.
        if (changed) await refreshPages()
        return 'Shown'
      }
      await openPrompt()
      await refreshPages()
      return 'Shown'
    }
  },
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
  promptPageOpen,
  confirmPending: async () =>
    (await store.getSession('pendingConfirm')) != null,
  onBrowserEvent: async () => await sync.onBrowserEvent(),
  onTabCreated: () => sync.onTabCreated(),
  onPromptClosed: async closed => await sync.onPromptClosed(closed)
})

// tab IDs are valid for one browser session, so the session store is too.
browser.runtime.onStartup.addListener(
  fire(async () => await sync.start('Startup', store.clearSession()))
)
// a reload, by Update in chrome://extensions or Chromium updating the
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
browser.tabs.onUpdated.addListener((tabID, change) =>
  fire(async () => {
    if (change.url != null) await sync.onTabURL(tabID, change.url)
  })()
)
browser.tabs.onRemoved.addListener((_tabID, info) =>
  fire(async () => await winWatch.onWinEvent(info.windowId, 'Change'))()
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

async function onMsg(msg: Readonly<Msg>): Promise<void> {
  switch (msg.type) {
    case 'Picked':
      return await sync.switchFile()
    case 'Regranted':
      return await sync.regranted()
    case 'Unlink':
      await sync.unlinkFile()
      return await refreshPages()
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
      await sync.answerConfirm(msg.hash, msg.ok, msg.scope)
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
    writeText: async text => await writeFileText(handle, text)
  }
}

async function showStatus(stat: Readonly<Status>): Promise<void> {
  await browser.action.setBadgeText({text: badgeText(stat)})
  await browser.action.setBadgeBackgroundColor({color: '#c5221f'})
  await sendMsg({type: 'Status', status: stat})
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
    try {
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
    } finally {
      openingPrompt = undefined
    }
  })()
  await openingPrompt
}
