import {expect, test} from 'bun:test'
import type {WinInfo} from './windows.ts'
import {findPage, hasPage, winTypes, WinWatch} from './windows.ts'

/**
 * a worker's window listeners over a recorded browser: open windows, a prompt
 * page, and a pending answer.
 */
function newWatch(opts: {
  open: WinInfo[]
  promptPage: boolean
  pending: boolean
}): {watch: WinWatch; calls: string[]} {
  const calls: string[] = []
  const watch = new WinWatch({
    getAll: async () => await Promise.resolve(opts.open),
    promptPageOpen: async () => await Promise.resolve(opts.promptPage),
    confirmPending: async () => await Promise.resolve(opts.pending),
    onBrowserEvent: async () => {
      calls.push('Change')
      await Promise.resolve()
    },
    onTabCreated: () => calls.push('TabCreated'),
    onPromptClosed: async closed => {
      if (!(await closed())) return false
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
      promptPage: false,
      pending: false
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
      promptPage: false,
      pending: true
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
      promptPage: false,
      pending: true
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
      promptPage: true,
      pending: true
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
  'windows: with nothing pending, an ' +
    'ignored window closing changes nothing',
  async () => {
    const {watch, calls} = newWatch({
      open: [normal, popup],
      promptPage: false,
      pending: false
    })
    await watch.onRemoved(popup.id)
    await watch.onCreated({id: 4, type: 'devtools', incognito: false})
    expect(calls).toStrictEqual([])
    await watch.onCreated({id: 5, type: 'normal', incognito: false})
    expect(calls).toStrictEqual(['Change'])
  }
)

test(
  'windows: a prompt window still opening counts as open, by its pending ' +
    'URL',
  () => {
    const url = 'chrome-extension://id/prompt.html'
    expect(hasPage([{url: '', pendingUrl: url}], url)).toBe(true)
    expect(hasPage([{url}], url)).toBe(true)
    expect(
      hasPage([{url: 'https://a/'}, {pendingUrl: 'https://b/'}], url)
    ).toBe(false)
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
      promptPage: false,
      pending: false
    })
    await watch.onWinEvent(app.id, 'Change')
    expect(calls).toStrictEqual([])
  }
)

test('windows: findPage() finds a just-opened tab by its pending URL', () => {
  const url = 'chrome-extension://id/prompt.html'
  const tabs = [{url: 'https://a/'}, {url: '', pendingUrl: url, id: 2}]
  expect(findPage(tabs, url)?.id).toBe(2)
  expect(findPage(tabs, 'https://b/')).toBeUndefined()
})

test(
  "windows: a tab opening marks when, then counts as a change, unless it's " +
    'in an ignored window',
  async () => {
    const {watch, calls} = newWatch({
      open: [normal, popup],
      promptPage: false,
      pending: false
    })
    await watch.onWinEvent(popup.id, 'TabCreated')
    expect(calls).toStrictEqual([])
    await watch.onWinEvent(normal.id, 'TabCreated')
    expect(calls).toStrictEqual(['TabCreated', 'Change'])
  }
)
