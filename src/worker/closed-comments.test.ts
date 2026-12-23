import {expect, test} from 'bun:test'
import {merge} from '../core/merge.ts'
import type {Doc} from '../core/model.ts'
import {parse} from '../core/parse.ts'
import {serialize} from '../core/serialize.ts'
import {tabs} from '../test/examples.ts'
import {FakeBrowser} from '../test/fake-browser.ts'
import {Env, newManualSyncEnv} from '../test/sync-env.ts'
import {ClosedComments, maxClosedTabs} from './closed-comments.ts'

const text: string = tabs`
  https://a/ A
  https://b/ B
    read this later
  `
const withoutB: string = 'https://a/ A\n'

test('closed comments: a tab closed and reopened gets its comments back, once', async () => {
  const env = await newSyncedEnv(text)
  await close(env, 'https://b/')
  expect(env.file.text).toBe(withoutB)
  await open(env, 'https://b/')
  expect(env.file.text).toBe(tabs`
    https://a/ A
    https://b/
      read this later
    `)
  await open(env, 'https://b/')
  expect(env.file.text).toBe(tabs`
    https://a/ A
    https://b/
      read this later
    https://b/
    `)
})

test('closed comments: another address gets none', async () => {
  const env = await newSyncedEnv(text)
  await close(env, 'https://b/')
  await open(env, 'https://b/2')
  expect(env.file.text).toBe(`${withoutB}https://b/2\n`)
})

test('closed comments: a tab sent to another page keeps its comments, so its old address gets none', async () => {
  const env = await newSyncedEnv(text)
  env.browser.wins[0]!.tabs[1]!.url = 'https://c/'
  await env.sync.onBrowserEvent()
  await env.sync.flush()
  await open(env, 'https://b/')
  expect(env.file.text).toBe(tabs`
    https://a/ A
    https://c/ B
      read this later
    https://b/
    `)
})

test('closed comments: a tab closed by an edit to the file was deleted, so its comments are not kept', async () => {
  const env = await newSyncedEnv(text)
  await edit(env, withoutB)
  await open(env, 'https://b/')
  expect(env.file.text).toBe(`${withoutB}https://b/\n`)
})

test('closed comments: a tab reopened as the file is edited gets its comments back', async () => {
  const env = await newSyncedEnv(text)
  await close(env, 'https://b/')
  await env.browser.createTab(env.browser.wins[0]!.id, 'https://b/')
  await env.sync.onBrowserEvent()
  await edit(env, 'https://c/ C\nhttps://a/ A\n')
  expect(env.file.text).toBe(tabs`
    https://c/ C
    https://a/ A
    https://b/
      read this later
    `)
})

test("closed comments: one typed elsewhere since doesn't come back twice", async () => {
  const env = await newSyncedEnv(tabs`
    https://a/ A
    https://b/ B
      read this later
      by Friday
    `)
  await close(env, 'https://b/')
  await edit(
    env,
    tabs`
      https://a/ A
        read this later
      `
  )
  await open(env, 'https://b/')
  expect(env.file.text).toBe(tabs`
    https://a/ A
      read this later
    https://b/
      by Friday
    `)
})

test('closed comments: one another tab had all along still comes back', async () => {
  const env = await newSyncedEnv(tabs`
    https://a/ A
      todo
    https://b/ B
      todo
    `)
  await close(env, 'https://b/')
  await edit(env, `${env.file.text}https://c/ C\n`)
  await open(env, 'https://b/')
  expect(env.file.text).toBe(tabs`
    https://a/ A
      todo
    https://c/ C
    https://b/
      todo
    `)
})

test('closed comments: a start with only a new tab page empties the file, and each tab reopened gets its comments back', async () => {
  const env = new Env(text, text)
  env.local.set('disableBackups', true)
  await env.sync.readFromFile('Force')
  env.session.clear()
  env.browser.wins.splice(0)
  await env.browser.createWin({url: 'chrome://newtab/'})
  const worker = env.restartWorker()
  await worker.start('Startup', Promise.resolve())
  expect(env.file.text).toBe('')
  // Ctrl+Shift+T.
  for (const url of ['https://b/', 'https://a/'])
    await env.browser.createTab(env.browser.wins[0]!.id, url)
  await worker.onBrowserEvent()
  await worker.flush()
  expect(env.file.text).toBe(tabs`
    about:blank
    https://b/
      read this later
    https://a/
    `)
})

test('closed comments: Write File… keeps and puts them back in manual sync too', async () => {
  const env = await newManualSyncEnv(text)
  const write = async (): Promise<void> => {
    await env.sync.write()
    await env.answer(-1, true)
  }
  await env.browser.closeTabs([tabID(env, 'https://b/')])
  await write()
  expect(env.file.text).toBe(withoutB)
  await env.browser.createTab(env.browser.wins[0]!.id, 'https://b/')
  await write()
  expect(env.file.text).toBe(tabs`
    https://a/ A
    https://b/
      read this later
    `)
})

test('closed comments: one typed elsewhere, which Write File… drops, still comes back', async () => {
  const env = await newSyncedEnv(text)
  await close(env, 'https://b/')
  env.local.set('manualSyncOnly', true)
  env.file.edit(
    tabs`
      https://a/ A
        read this later
      `,
    Date.now() + 1_000
  )
  await env.browser.createTab(env.browser.wins[0]!.id, 'https://b/')
  await env.sync.write()
  await env.answer(-1, true)
  expect(env.file.text).toBe(tabs`
    https://a/ A
    https://b/
      read this later
    `)
})

for (const row of [
  {
    name: 'Unlink File',
    forget: async (env: Env) => {
      await env.sync.unlinkFile()
      // linked again without Open File…, which would forget them too.
      env.local.set('handle', 'picked')
      await env.sync.readFromFile('Force')
    }
  },
  {
    name: 'a new file',
    forget: async (env: Env) => await env.sync.switchFile()
  },
  {
    name: 'Clear Backups…',
    forget: async (env: Env) => {
      await env.sync.clearBackups()
      if (env.session.has('pendingConfirm')) await env.answer(-1, true)
      expect(env.backups).toStrictEqual([])
    }
  }
])
  test(`closed comments: forgotten on ${row.name}`, async () => {
    const env = await newSyncedEnv(text)
    await close(env, 'https://b/')
    await row.forget(env)
    await open(env, 'https://b/')
    expect(env.file.text).toBe(`${withoutB}https://b/\n`)
  })

test('closed comments: a tab opened in a private window gets none, and its own are never kept', async () => {
  const env = new Env(text, text, 'NoConfirm', 'https://private/ P\n')
  await env.sync.readFromFile('Force')
  await close(env, 'https://b/')
  const priv = env.browser.wins.find(win => win.incognito)!
  await env.browser.createTab(priv.id, 'https://b/')
  await env.sync.onBrowserEvent()
  await env.sync.flush()
  expect(env.file.text).toBe(withoutB)
  await open(env, 'https://b/')
  expect(env.file.text).toContain('read this later')
})

// both of the worker's IndexedDB stores, local and session, are on disk. backups
// are off, since the file's earlier text is what they keep.
test('closed comments: kept only in memory, with nothing in either IndexedDB store', async () => {
  const env = new Env(text, text)
  env.local.set('disableBackups', true)
  await env.sync.readFromFile('Force')
  const local = (): string => Bun.inspect(env.local, {depth: Infinity})
  const session = (): string => Bun.inspect(env.session, {depth: Infinity})
  // an open tab's are in both, so the checks below can fail.
  for (const stored of [local(), session()]) {
    expect(stored).toContain('read this later')
    expect(stored).toContain('https://b/')
  }
  await close(env, 'https://b/')
  for (const stored of [local(), session()]) {
    expect(stored).not.toContain('read this later')
    expect(stored).not.toContain('https://b/')
  }
  expect(env.backups).toStrictEqual([])
  await open(env, 'https://b/')
  expect(env.file.text).toContain('read this later')
})

test("closed comments: only a tab's address and comments are kept, not its title, group, or pin", async () => {
  const env = await newSyncedEnv(tabs`
    pin
      https://b/ B
        read this later
    work
      https://c/ C
        call them back

    https://a/ A
    `)
  await env.browser.closeTabs([
    tabID(env, 'https://b/'),
    tabID(env, 'https://c/')
  ])
  await env.sync.onBrowserEvent()
  await env.sync.flush()
  await open(env, 'https://b/')
  await open(env, 'https://c/')
  expect(env.file.text).toBe(tabs`
    https://a/ A
    https://b/
      read this later
    https://c/
      call them back
    `)
})

test('closed comments: forgotten when Chromium quits, since a new worker starts with none', async () => {
  const env = await newSyncedEnv(text)
  await close(env, 'https://b/')
  const worker = env.restartWorker()
  await env.browser.createTab(env.browser.wins[0]!.id, 'https://b/')
  await worker.onBrowserEvent()
  await worker.flush()
  expect(env.file.text).toBe(`${withoutB}https://b/\n`)
})

test('closed comments: forgotten when Chromium starts, even by a worker that lived on', async () => {
  const env = await newSyncedEnv(text)
  await close(env, 'https://b/')
  env.session.clear()
  await env.sync.start('Startup', Promise.resolve())
  await open(env, 'https://b/')
  expect(env.file.text).toBe(`${withoutB}https://b/\n`)
})

test('closed comments: of two tabs closed at one address, the latest wins', async () => {
  const closed = new ClosedComments()
  closed.onWrite(read('https://b/\n  old\n'), read(''))
  closed.onWrite(read('https://b/\n  new\n'), read(''))
  expect(await reopen(closed, 'https://b/')).toBe('https://b/\n  new\n')
})

test('closed comments: only the newest closed tabs are kept', async () => {
  const closed = new ClosedComments()
  for (let i = 0; i <= maxClosedTabs; i++)
    closed.onWrite(read(`https://t${i}/\n  note\n`), read(''))
  expect(await reopen(closed, 'https://t0/')).toBe('https://t0/\n')
  expect(await reopen(closed, 'https://t1/')).toBe('https://t1/\n  note\n')
})

async function close(env: Env, url: string): Promise<void> {
  await env.browser.closeTabs([tabID(env, url)])
  await env.sync.onBrowserEvent()
  await env.sync.flush()
}

async function edit(env: Env, saved: string): Promise<void> {
  env.file.edit(saved, Math.max(Date.now(), env.file.lastModified) + 1_000)
  await env.sync.readFromFile('IfChanged')
}

async function newSyncedEnv(synced: string): Promise<Env> {
  const env = new Env(synced, synced)
  await env.sync.readFromFile('Force')
  return env
}

async function open(env: Env, url: string): Promise<void> {
  await env.browser.createTab(env.browser.wins[0]!.id, url)
  await env.sync.onBrowserEvent()
  await env.sync.flush()
}

function read(docText: string): Doc {
  const result = parse(docText)
  if (result.type === 'Failed') throw Error(`${docText} doesn't parse`)
  return result
}

/** the file's text once a browser of just this tab is written. */
async function reopen(
  closed: Readonly<ClosedComments>,
  url: string
): Promise<string> {
  const snap = await FakeBrowser.of(`${url}\n`).querySnap()
  const comments = closed.putBack(undefined, snap, new Map())
  return serialize(merge(undefined, snap, comments, new Map()))
}

function tabID(env: Readonly<Env>, url: string): number {
  return env.browser.wins[0]!.tabs.find(tab => tab.url === url)!.id
}
