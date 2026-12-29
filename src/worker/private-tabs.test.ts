// drives a private window, popup, app, and DevTools through every event the
// worker listens to, and checks that nothing of theirs is ever kept or shown
// (readme: Incognito). a new listener is covered as is, unless it's for a new
// event: then WorkerEnv fails until the event is added there and to
// `fireAll()`.
import {expect, test} from 'bun:test'
import {tabs} from '../test/examples.ts'
import {WorkerEnv, workerMillis} from '../test/worker-env.ts'
import {confirmScope} from './confirm-scope.ts'
import type {Confirmation} from './store.ts'

const text: string = tabs`
  https://a.test/ A
  Work
    https://b.test/ B
  `
const ignoredText: string = tabs`
  https://secret.test/ Secret title
  Secret group
    https://secret.test/grouped Secret grouped
  `
/** in every URL, title, group name, and ID (WorkerEnv) of an ignored window. */
const marker: RegExp = /secret|777000\d{3}/i

/** events that say nothing of a window or tab. */
const plainEvents: ReadonlySet<string> = new Set([
  'runtime.onInstalled',
  'runtime.onMessage',
  'runtime.onStartup'
])

for (const kind of ['private', 'popup', 'app', 'devtools'] as const)
  test(`private: nothing of ${kind === 'app' ? 'an' : 'a'} ${kind} window is stored, written, backed up, shown, or logged, whatever its event`, async () => {
    await using env = await WorkerEnv.new(text, kind, ignoredText)
    // one open before the worker started, then one opened since.
    await fireAll(env, env.browser.wins.at(-1)!.id)
    await fireAll(env, env.openIgnored(kind, ignoredText).id)
    await env.syncTab('https://c.test/')
    // a question lists tabs, and Apply opens and closes them.
    const [backupID] = env.db.stores.get('backups')!.keys()
    await env.fire('runtime.onMessage', {type: 'Restore', backupID})
    const question = env.stored('pendingConfirm') as Confirmation
    expect(question.origin.type).toBe('Restore')
    await env.fire('runtime.onMessage', {
      type: 'ConfirmAnswer',
      key: confirmScope(question),
      ok: true
    })
    await env.waitFor(() => env.file.text === text, 'the backup')
    // an error, on the badge and the options page.
    const createTab = env.browser.createTab.bind(env.browser)
    env.browser.createTab = async () => await Promise.reject(Error('refused'))
    env.file.edit(`${text}https://refused.test/\n`)
    await env.waitFor(() => env.trace().includes('"Failure"'), 'the error')
    env.browser.createTab = createTab
    env.file.edit(text)
    await env.syncTab('https://d.test/')
    await env.fire('runtime.onStartup')
    await env.syncTab('https://e.test/')
    // closing last, since it holds back writes.
    const ignored = env.browser.wins.filter(win => win.id > 777_000_000)
    expect(ignored).toHaveLength(2)
    for (const win of ignored) await fireClosing(env, win.id)
    await env.syncTab('https://f.test/')

    expect(env.unfired()).toStrictEqual([])
    const trace = env.trace()
    // the trace does hold a normal tab's.
    expect(trace).toContain('https://f.test/')
    expect(trace.split('\n').filter(line => marker.test(line))).toStrictEqual(
      []
    )
  })

// so the test above can't pass by firing an event with nothing to leak.
test('private: a listener added to any event with no check is caught', async () => {
  await using probe = await WorkerEnv.new(text, 'private', ignoredText)
  const names = probe.unfired().filter(name => !plainEvents.has(name))
  expect(names).toContain('tabs.onUpdated')
  for (const name of names) {
    await using env = await WorkerEnv.new(
      text,
      'private',
      ignoredText,
      `browser.${name}.addListener((...args) => browser.action.setBadgeText({text: JSON.stringify(args)}))`
    )
    expect(env.trace()).not.toMatch(marker)
    const {id} = env.browser.wins.at(-1)!
    await fireAll(env, id)
    await fireClosing(env, id)
    expect([name, marker.test(env.trace())]).toStrictEqual([name, true])
  }
})

for (const row of [
  {name: 'a value', in: JSON.stringify({tabID: 777_000_001})},
  {name: 'a list', in: JSON.stringify([1, 777_000_001, 2])},
  {name: 'a key', in: JSON.stringify({777_000_001: 'a'})},
  {name: 'text', in: 'no tab 777000001.'},
  {name: 'a longer name', in: 'tab-1777000001'}
])
  test(`private: an ID leaked in ${row.name} is caught`, () =>
    expect(row.in).toMatch(marker))

for (const row of [
  {name: 'an ID', key: 777_000_001},
  {name: 'a URL', key: 'https://secret.test/'}
])
  for (const op of ['get', 'put', 'delete'] as const)
    test(`private: ${row.name} leaked as the key of a ${op} is caught`, async () => {
      await using env = await WorkerEnv.new(text, 'private', ignoredText)
      expect(env.trace()).not.toMatch(marker)
      const store = env.db.api
        .transaction('session', 'readwrite')
        .objectStore('session')
      if (op === 'put') store.put(true, row.key)
      else store[op](row.key)
      expect(env.trace()).toMatch(marker)
    })

test("private: a backup's timestamp isn't taken for a leaked ID", () => {
  const millis = 3534.049554
  // what failed once, by chance.
  expect(String(millis * 50)).toBe('176702.47770000002')
  expect(String(workerMillis(millis))).not.toMatch(marker)
})

test("private: a private tab's URL that 0.1.6 stored is gone once updated", async () => {
  await using env = await WorkerEnv.new(text, 'private', ignoredText)
  const session = env.db.stores.get('session')!
  session.set('urlsByTabID', new Map([[777_000_001, 'https://secret.test/']]))
  await env.fire('runtime.onInstalled', {reason: 'update'})
  expect(JSON.stringify([...session.values()])).not.toMatch(marker)
  await env.syncTab('https://c.test/')
  expect([
    ...(env.stored('urlsByTabID') as Map<number, string>).values()
  ]).toStrictEqual(['https://a.test/', 'https://b.test/', 'https://c.test/'])
})

/** every event a window can cause while it's open. */
async function fireAll(env: WorkerEnv, winID: number): Promise<void> {
  const {win, tabs, groups} = await env.query(winID)
  await env.fire('windows.onCreated', win)
  await env.fire('windows.onFocusChanged', winID)
  for (const tab of tabs) {
    await env.fire('tabs.onCreated', tab)
    await env.fire(
      'tabs.onUpdated',
      tab.id,
      {
        url: tab.url,
        title: tab.title,
        status: 'complete',
        pinned: tab.pinned,
        groupId: tab.groupId
      },
      tab
    )
    await env.fire('tabs.onMoved', tab.id, {
      windowId: winID,
      fromIndex: 1,
      toIndex: 0
    })
    await env.fire('tabs.onDetached', tab.id, {
      oldWindowId: winID,
      oldPosition: 0
    })
    await env.fire('tabs.onAttached', tab.id, {
      newWindowId: winID,
      newPosition: 0
    })
    await env.fire('tabs.onReplaced', tab.id, tab.id)
    await env.fire('action.onClicked', tab)
  }
  for (const group of groups)
    for (const name of ['onCreated', 'onUpdated', 'onMoved', 'onRemoved'])
      await env.fire(`tabGroups.${name}`, group)
}

/** a window closing, and its tabs with it. */
async function fireClosing(env: WorkerEnv, winID: number): Promise<void> {
  const {win, tabs} = await env.query(winID)
  env.browser.wins = env.browser.wins.filter(({id}) => id !== win.id)
  for (const tab of tabs)
    await env.fire('tabs.onRemoved', tab.id, {
      windowId: winID,
      isWindowClosing: true
    })
  await env.fire('windows.onRemoved', winID)
}
