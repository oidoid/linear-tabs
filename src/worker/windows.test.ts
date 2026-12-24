import {expect, test} from 'bun:test'
import type {WinInfo} from './windows.ts'
import {findLostTab, winTypes, WinWatch} from './windows.ts'

/**
 * a worker's window listeners over a recorded browser: open windows, and the
 * prompt window's ID the worker stored, if any.
 */
function newWatch(opts: {open: WinInfo[]; promptWinID: number | undefined}): {
  watch: WinWatch
  calls: string[]
} {
  const calls: string[] = []
  const watch = new WinWatch({
    getAll: async () => await Promise.resolve(opts.open),
    onBrowserEvent: async () => {
      calls.push('Change')
      await Promise.resolve()
    },
    onTabCreated: () => calls.push('TabCreated'),
    onTabURL: async (tabID, url) => {
      calls.push(`TabURL ${tabID} ${url}`)
      await Promise.resolve()
    },
    onWinClosing: () => calls.push('WinClosing'),
    onWinRemoved: async winID => {
      await Promise.resolve()
      if (winID !== opts.promptWinID) return false
      calls.push('PromptClosed')
      return true
    }
  })
  return {watch, calls}
}

const normal = {id: 1, type: 'normal', incognito: false} satisfies WinInfo
const popup = {id: 2, type: 'popup', incognito: false} satisfies WinInfo
const incognito = {id: 3, type: 'normal', incognito: true} satisfies WinInfo

test(
  "windows: a tab moved or a group changed in an incognito window isn't a " +
    'browser change; one in a normal window is',
  async () => {
    const {watch, calls} = newWatch({
      open: [normal, incognito],
      promptWinID: undefined
    })
    await watch.onWinEvent(incognito.id, 'Change')
    await watch.onWinEvent(incognito.id, 'Change')
    expect(calls).toStrictEqual([])
    await watch.onWinEvent(normal.id, 'Change')
    expect(calls).toStrictEqual(['Change'])
  }
)

test(
  'windows: a restarted worker treats the confirm closing by its X as a ' +
    'cancel, though it never saw the popup open',
  async () => {
    // the popup is gone by the time the new worker reads the open windows.
    const {watch, calls} = newWatch({
      open: [normal],
      promptWinID: popup.id
    })
    await watch.onRemoved(popup.id)
    expect(calls).toStrictEqual(['PromptClosed'])
  }
)

test(
  'windows: the same worker treats ' + 'the confirm closing as a cancel',
  async () => {
    const {watch, calls} = newWatch({
      open: [normal],
      promptWinID: popup.id
    })
    await watch.onCreated(popup)
    await watch.onRemoved(popup.id)
    expect(calls).toStrictEqual(['PromptClosed'])
  }
)

test(
  'windows: a restarted worker rebuilds the ignored windows from the open ' +
    'ones',
  async () => {
    const {watch, calls} = newWatch({
      open: [normal, popup, {id: 3, type: 'normal', incognito: true}],
      promptWinID: popup.id
    })
    // the popup and incognito windows' changes are ignored; the normal one's
    // count.
    await watch.onWinEvent(popup.id, 'Change')
    await watch.onWinEvent(3, 'Change')
    expect(calls).toStrictEqual([])
    await watch.onWinEvent(normal.id, 'Change')
    expect(calls).toStrictEqual(['Change'])
    calls.length = 0
    // with the confirm still open, a normal window closing is a browser change.
    await watch.onRemoved(normal.id)
    expect(calls).toStrictEqual(['Change'])
  }
)

test(
  'windows: with no prompt window stored, an ignored window closing ' +
    'changes nothing',
  async () => {
    const {watch, calls} = newWatch({
      open: [normal, popup],
      promptWinID: undefined
    })
    await watch.onRemoved(popup.id)
    await watch.onCreated({id: 4, type: 'devtools', incognito: false})
    expect(calls).toStrictEqual([])
    await watch.onCreated({id: 5, type: 'normal', incognito: false})
    expect(calls).toStrictEqual(['Change'])
  }
)

test(
  'windows: app and DevTools windows are asked for, so their tab changes ' +
    'are ignored, not counted',
  async () => {
    expect(winTypes).toContain('app')
    expect(winTypes).toContain('devtools')
    const app = {id: 4, type: 'app', incognito: false} satisfies WinInfo
    const {watch, calls} = newWatch({
      open: [normal, app],
      promptWinID: undefined
    })
    await watch.onWinEvent(app.id, 'Change')
    expect(calls).toStrictEqual([])
  }
)

test(
  "windows: a tab opening marks when, then counts as a change, unless it's " +
    'in an ignored window',
  async () => {
    const {watch, calls} = newWatch({
      open: [normal, popup],
      promptWinID: undefined
    })
    await watch.onWinEvent(popup.id, 'TabCreated')
    expect(calls).toStrictEqual([])
    await watch.onWinEvent(normal.id, 'TabCreated')
    expect(calls).toStrictEqual(['TabCreated', 'Change'])
  }
)

test("windows: a tab's new URL is stored, unless it's in an ignored window or a private one not known yet", async () => {
  const {watch, calls} = newWatch({
    open: [normal, popup, incognito],
    promptWinID: undefined
  })
  for (const [i, win] of [popup, incognito, {...incognito, id: 9}].entries())
    await watch.onTabURL(i, 'https://secret.test/', {
      windowId: win.id,
      incognito: win.incognito
    })
  expect(calls).toStrictEqual([])
  await watch.onTabURL(4, 'https://a/', {windowId: normal.id, incognito: false})
  expect(calls).toStrictEqual(['TabURL 4 https://a/'])
})

test(
  "windows: a window closing is marked, then counts as a change, unless it's " +
    'ignored',
  async () => {
    const {watch, calls} = newWatch({
      open: [normal, popup],
      promptWinID: undefined
    })
    await watch.onWinEvent(popup.id, 'WinClosing')
    expect(calls).toStrictEqual([])
    await watch.onWinEvent(normal.id, 'WinClosing')
    expect(calls).toStrictEqual(['WinClosing', 'Change'])
  }
)

for (const [name, tab, want] of [
  ['showing the prompt', {id: 3, url: 'x://prompt.html'}, undefined],
  [
    'still loading the prompt',
    {id: 3, url: '', pendingUrl: 'x://prompt.html'},
    undefined
  ],
  [
    'on its way to a new tab page',
    {id: 3, url: 'x://prompt.html', pendingUrl: 'chrome://newtab/'},
    3
  ],
  ['left on a new tab page', {id: 3, url: 'chrome://newtab/'}, 3]
] as const)
  test(`findLostTab(): a prompt window ${name}`, () =>
    expect(findLostTab([tab], 'x://prompt.html')).toBe(want))
