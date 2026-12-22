// one change to the browser or the file at every moment of a sync: just before
// each call the sync makes to the browser, the file, or the store. however it
// lands, both sides end up the same, and nothing opened, closed, or saved is
// lost, but for the moments an edit lists as lost.
import {expect, test} from 'bun:test'
import {tabs} from '../test/examples.ts'
import {Env} from '../test/sync-env.ts'
import {noWinID} from './sync.ts'

type Edit = {
  name: string
  /** makes the change at once, and returns Chromium's event for it, if any. */
  make: (env: Env) => (() => Promise<unknown>) | undefined
  /** the URLs once settled, given what they'd be without the change. */
  want: (urls: readonly string[]) => string[]
  /** whether a change just before calls[i] is known to be lost. */
  isLost?: (calls: readonly string[], i: number) => boolean
}

/** when Chromium's event for a change arrives. */
type Report = 'AtOnce' | 'AfterSync'

type Work = {
  name: string
  /** makes what there is to sync. */
  setUp: (env: Env) => Promise<void>
  sync: (env: Env) => Promise<void>
  want: readonly string[]
}

const text: string = tabs`
  https://a/ A
    note
  https://b/ B
  https://d/ D
  `

const fileEdit: string = tabs`
  https://a/ A
    note
  https://b/ B
  https://c/ C
  `

const works: readonly Work[] = [
  {
    name: 'reading a file that opens one tab and closes another',
    setUp: async env => await Promise.resolve(save(env, fileEdit)),
    sync: async env => await env.sync.onFocusChanged(winID(env)),
    want: ['https://a/', 'https://b/', 'https://c/']
  },
  {
    name: 'writing an opened tab',
    setUp: async env => {
      await env.browser.createTab(winID(env), 'https://x/')
      await env.sync.onBrowserEvent()
    },
    sync: async env => await env.sync.flush(),
    want: ['https://a/', 'https://b/', 'https://d/', 'https://x/']
  },
  {
    name: 'merging a file edit and an opened tab',
    setUp: async env => {
      await env.browser.createTab(winID(env), 'https://x/')
      await env.sync.onBrowserEvent()
      save(env, fileEdit)
    },
    sync: async env => await env.sync.onFocusChanged(winID(env)),
    want: ['https://a/', 'https://b/', 'https://c/', 'https://x/']
  }
]

const edits: readonly Edit[] = [
  {
    name: 'opening a tab',
    make: env => {
      void env.browser.createTab(winID(env), 'https://new/')
      return async () => await env.sync.onBrowserEvent()
    },
    want: urls => [...urls, 'https://new/']
  },
  {
    name: 'closing a tab',
    make: env => {
      void env.browser.closeTabs([tabB(env).id])
      return async () => await env.sync.onBrowserEvent()
    },
    want: urls => urls.filter(url => url !== 'https://b/'),
    // while a file is being applied, a tab you close looks like one that didn't
    // open, so the next pass opens it again.
    isLost: (calls, i) => {
      const start = calls.indexOf('browser.createTab()')
      return (
        start >= 0 &&
        i >= start &&
        i <= calls.indexOf('browser.querySnap()', start)
      )
    }
  },
  {
    name: 'a tab going to another page',
    make: env => {
      const tab = tabB(env)
      tab.url = 'https://b/2'
      tab.title = 'B2'
      return async () =>
        await Promise.all([
          env.sync.onTabURL(tab.id, tab.url),
          env.sync.onBrowserEvent()
        ])
    },
    want: urls => urls.map(url => (url === 'https://b/' ? 'https://b/2' : url))
  },
  {
    name: 'saving the file',
    make: env => {
      save(env, `${env.file.text}https://saved/ Saved\n`)
      return undefined
    },
    want: urls => [...urls, 'https://saved/'],
    // nothing can lock the file, so a save between the last check and the write
    // is overwritten.
    isLost: (calls, i) => calls[i] === 'file.writeText()'
  }
]

for (const work of works)
  for (const edit of edits)
    test(`sync: ${edit.name} at any moment of ${work.name} is kept`, async () => {
      const {calls} = await run(work, edit, undefined, 'AtOnce')
      const want = edit.want(work.want).toSorted()
      const wrong = []
      for (const [i, call] of calls.entries()) {
        if (edit.isLost?.(calls, i)) continue
        for (const report of ['AtOnce', 'AfterSync'] as const) {
          const {env} = await run(work, edit, i, report)
          const urls = env.urls()
          const got = {
            urls: urls.toSorted(),
            fileURLs: env.file.text.match(/^\S+/gm),
            note: env.file.text.includes('https://a/ A\n  note\n'),
            problems: env.problems()
          }
          if (
            !Bun.deepEquals(got, {
              urls: want,
              fileURLs: urls,
              note: true,
              problems: []
            })
          )
            wrong.push({moment: `${i}: ${call}`, report, ...got})
        }
      }
      expect(wrong).toStrictEqual([])
    })

/**
 * syncs once, making the edit just before the call at index `at`, or never when
 * undefined, then lets both sides settle. returns every call the sync made.
 */
async function run(
  work: Readonly<Work>,
  edit: Readonly<Edit>,
  at: number | undefined,
  report: Report
): Promise<{env: Env; calls: string[]}> {
  const env = new Env(text, text)
  await env.sync.readFromFile('Force')
  await work.setUp(env)
  const calls: string[] = []
  let syncing = true
  let onEvent: (() => Promise<unknown>) | undefined
  let handled: Promise<unknown> | undefined
  onCalls(env, call => {
    if (!syncing) return
    calls.push(call)
    if (calls.length - 1 !== at) return
    // the edit's own calls aren't the sync's.
    syncing = false
    onEvent = edit.make(env)
    if (report === 'AtOnce') handled = onEvent?.()
  })
  await work.sync(env)
  syncing = false
  await (report === 'AtOnce' ? handled : onEvent?.())
  // leaving Chromium writes what's pending, and returning reads a save.
  for (let i = 0; i < 2; i++) {
    await env.sync.onFocusChanged(noWinID)
    await env.sync.onFocusChanged(winID(env))
  }
  return {env, calls}
}

/**
 * runs before() ahead of each call a sync makes. store calls then run one at a
 * time in the order made, as IndexedDB's do.
 */
function onCalls(env: Env, before: (call: string) => void): void {
  let last: Promise<unknown> = Promise.resolve()
  const wrap = (
    obj: object,
    objName: 'browser' | 'file' | 'store',
    keys: readonly string[]
  ): void => {
    const fns = obj as {[key: string]: (...args: unknown[]) => Promise<unknown>}
    for (const key of keys) {
      const fn = fns[key]!.bind(obj)
      fns[key] = async (...args) => {
        before(`${objName}.${key}()`)
        if (objName !== 'store') return await fn(...args)
        const prev = last
        const ret = (async () => {
          await prev
          return await fn(...args)
        })()
        last = ret
        return await ret
      }
    }
  }
  wrap(env.store, 'store', [
    'getLocal',
    'setLocal',
    'getSession',
    'setSession',
    'newestBackup',
    'addBackup'
  ])
  wrap(env.file, 'file', ['hasAccess', 'readChanged', 'readText', 'writeText'])
  wrap(env.browser, 'browser', [
    'querySnap',
    'queryTab',
    'queryGroup',
    'createTab',
    'moveTab',
    'closeTabs'
  ])
}

function save(env: Env, saved: string): void {
  env.file.edit(saved, Math.max(Date.now(), env.file.lastModified) + 1_000)
}

function winID(env: Readonly<Env>): number {
  return env.browser.wins[0]!.id
}

function tabB(env: Readonly<Env>): Env['browser']['wins'][0]['tabs'][0] {
  return env.browser.wins[0]!.tabs.find(tab => tab.url === 'https://b/')!
}
