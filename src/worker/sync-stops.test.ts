// a worker stopped at every moment of a sync, as Chromium may stop one: just
// before or just after each call the sync makes to the browser, the file, or the
// store. the next worker only looks again, and both sides still end up the same.
import {expect, test} from 'bun:test'
import {tabs} from '../test/examples.ts'
import {Env, newManualSyncEnv, newRestoreEnv} from '../test/sync-env.ts'
import {confirmScope} from './confirm-scope.ts'
import type {Confirmation} from './store.ts'
import {noWinID} from './sync.ts'

type Work = {
  name: string
  /** makes what there is to sync. */
  setUp: () => Promise<Env>
  sync: (env: Env) => Promise<unknown>
  /** both sides' URLs in the end, in any order. */
  want: readonly string[]
  /**
   * the file's, taken whole when an edit is cut short as it applies, so it never
   * opens a tab twice. a backup keeps your own.
   */
  wantWhole?: readonly string[]
  /**
   * Apply on a button's question: stopped before it begins, neither side
   * changes, and the button is there to press again.
   */
  isButton?: true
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
  https://e/ E
  `
const editURLs: readonly string[] = [
  'https://a/',
  'https://b/',
  'https://c/',
  'https://e/'
]

/** enough tabs that an edit closing them asks. */
const many: string = Array.from(
  {length: 14},
  (_, i) => `https://t${i}/ T\n`
).join('')

const works: readonly Work[] = [
  {
    name: 'reading an edit',
    setUp: async () => await newEditedEnv(text, fileEdit),
    sync: returnToChromium,
    want: editURLs
  },
  {
    name: 'asking about a big edit',
    setUp: async () => await newEditedEnv(many, 'https://t0/ T\n'),
    sync: returnToChromium,
    want: ['https://t0/']
  },
  {
    name: 'applying a big edit',
    setUp: async () => {
      const env = await newEditedEnv(many, 'https://t0/ T\n')
      await returnToChromium(env)
      return env
    },
    sync: async env => await env.answer(-1, true),
    want: ['https://t0/']
  },
  {
    name: 'writing an opened and a closed tab',
    setUp: async () => {
      const env = await newEditedEnv(text, text)
      await openX(env)
      await env.browser.closeTabs([env.browser.wins[0]!.tabs[1]!.id])
      return env
    },
    sync: async env => await env.sync.flush(),
    want: ['https://a/', 'https://d/', 'https://x/']
  },
  {
    name: 'merging an edit and an opened tab',
    setUp: async () => {
      const env = await newEditedEnv(text, fileEdit)
      await openX(env)
      return env
    },
    sync: returnToChromium,
    want: [...editURLs, 'https://x/'],
    wantWhole: editURLs
  },
  {
    name: 'linking a file',
    setUp: async () => {
      const env = await newEditedEnv(text, text)
      await env.pick(fileEdit)
      return env
    },
    sync: async env => await env.sync.switchFile(),
    want: editURLs
  },
  {
    name: 'filling a blank file',
    setUp: async () => {
      const env = await newEditedEnv(text, text)
      await env.pick('')
      return env
    },
    sync: async env => await env.sync.switchFile(),
    want: ['https://a/', 'https://b/', 'https://d/']
  },
  {
    name: 'restoring a backup',
    setUp: newRestoreEnv,
    sync: async env => await env.answer(-1, true),
    want: ['https://a/', 'https://c/'],
    isButton: true
  },
  {
    name: 'ending manual sync',
    setUp: async () => {
      const env = await newManualSyncEnv(text)
      save(env, fileEdit)
      await env.sync.endManualSync()
      return env
    },
    sync: async env => await env.answer(-1, true),
    want: editURLs,
    isButton: true
  },
  {
    name: 'a browser start with an edited file',
    setUp: async () => {
      const env = await newEditedEnv(text, fileEdit)
      env.session.clear()
      return env
    },
    sync: async env => await env.sync.start('Startup', Promise.resolve()),
    want: editURLs
  },
  {
    name: 'a browser start with a tab gone',
    setUp: async () => {
      const env = await newEditedEnv(text, text)
      await env.browser.closeTabs([env.browser.wins[0]!.tabs[1]!.id])
      env.session.clear()
      return env
    },
    sync: async env => await env.sync.start('Startup', Promise.resolve()),
    want: ['https://a/', 'https://d/']
  }
]

for (const work of works)
  for (const when of ['before', 'after'] as const)
    test(`sync: stopped just ${when} any call of ${work.name}, the next worker finishes`, async () => {
      const {calls} = await run(work, when, undefined)
      const wants = [work.want, work.wantWhole ?? work.want]
      const wrong = []
      for (const [i, call] of calls.entries()) {
        const {env, isAsBefore} = await run(work, when, i)
        if (work.isButton && isAsBefore) continue
        const urls = env.urls()
        const got = {
          urls,
          fileURLs: env.file.text.match(/^\S+/gm),
          problems: env.problems(),
          isManual: env.local.get('manualSyncOnly') === true
        }
        if (
          !wants.some(want =>
            Bun.deepEquals(urls.toSorted(), want.toSorted())
          ) ||
          !Bun.deepEquals(got.fileURLs, urls) ||
          got.problems.length ||
          got.isManual
        )
          wrong.push({moment: `${i}: ${call}`, ...got})
      }
      expect(wrong).toStrictEqual([])
    })

for (const row of [
  {
    name: 'and closed since, it stays closed',
    act: async (env: Env) => {
      const worker = env.restartWorker()
      await worker.resume()
      await env.browser.closeTabs([env.browser.wins[0]!.tabs.at(-1)!.id])
      await worker.onFocusChanged(env.browser.wins[0]!.id)
      await worker.flush()
    },
    want: ['https://a/', 'https://b/', 'https://d/']
  },
  {
    name: 'a link that starts Chromium stays open',
    act: async (env: Env) => {
      await env.browser.createTab(env.browser.wins[0]!.id, 'https://link/')
      await env.startBrowser()
    },
    want: [
      'https://a/',
      'https://b/',
      'https://d/',
      'https://x/',
      'https://link/'
    ]
  }
])
  for (const when of ['before', 'after'] as const)
    test(`sync: stopped just ${when} any call of writing an opened tab, ${row.name}`, async () => {
      const setUp = async (): Promise<Env> => {
        const env = await newEditedEnv(text, text)
        await openX(env)
        return env
      }
      const sync = async (env: Env): Promise<void> => await env.sync.flush()
      const calls = await stopAt(await setUp(), sync, when, undefined)
      expect(calls).toContain('file.writeText()')
      const wrong = []
      for (const [i, call] of calls.entries()) {
        const env = await setUp()
        await stopAt(env, sync, when, i)
        await row.act(env)
        const urls = env.urls()
        const fileURLs = env.file.text.match(/^\S+/gm)
        if (
          !Bun.deepEquals(urls, row.want) ||
          !Bun.deepEquals(fileURLs, row.want)
        )
          wrong.push({moment: `${i}: ${call}`, urls, fileURLs})
      }
      expect(wrong).toStrictEqual([])
    })

/**
 * syncs until the call at index `at`, from which the worker never comes back, or
 * to the end when undefined. a new worker then starts, you leave Chromium and
 * return, and Apply answers whatever asks. returns every call the sync made, and
 * whether neither side changed in the end.
 */
async function run(
  work: Readonly<Work>,
  when: 'before' | 'after',
  at: number | undefined
): Promise<{env: Env; calls: string[]; isAsBefore: boolean}> {
  const env = await work.setUp()
  const before = [env.urls(), env.file.text]
  const calls = await stopAt(env, work.sync, when, at)
  const worker = env.restartWorker()
  await worker.resume()
  for (let i = 0; i < 2; i++) {
    await worker.onFocusChanged(noWinID)
    await worker.onFocusChanged(env.browser.wins[0]!.id)
    const asking = env.session.get('pendingConfirm') as Confirmation | undefined
    if (asking) await worker.answer(confirmScope(asking), true)
  }
  const isAsBefore = Bun.deepEquals(before, [env.urls(), env.file.text])
  return {env, calls, isAsBefore}
}

/**
 * syncs until the call at index `at`, from which the worker never comes back, or
 * to the end when undefined. returns every call the sync made.
 */
async function stopAt(
  env: Env,
  sync: (env: Env) => Promise<unknown>,
  when: 'before' | 'after',
  at: number | undefined
): Promise<string[]> {
  const calls: string[] = []
  const stopped = Promise.withResolvers<void>()
  let isStopped = false
  onCalls(env, async (call, make) => {
    if (isStopped) return await make()
    calls.push(call)
    if (calls.length - 1 !== at) return await make()
    isStopped = true
    if (when === 'after') await make()
    stopped.resolve()
    return await new Promise(() => {})
  })
  await Promise.race([sync(env), stopped.promise])
  isStopped = true
  return calls
}

/** has onCall() make each call to the browser, the file, and the store. */
function onCalls(
  env: Env,
  onCall: (call: string, make: () => Promise<unknown>) => Promise<unknown>
): void {
  for (const [name, obj, keys] of [
    [
      'store',
      env.store,
      ['update', 'getSession', 'newestBackup', 'addBackup', 'queryBackups']
    ],
    ['file', env.file, ['hasAccess', 'readChanged', 'readText', 'writeText']],
    [
      'browser',
      env.browser,
      [
        'opensFileURLs',
        'querySnap',
        'queryTab',
        'createTab',
        'moveTab',
        'closeTabs'
      ]
    ]
  ] as const) {
    const fns = obj as unknown as {
      [key: string]: (...args: unknown[]) => Promise<unknown>
    }
    for (const key of keys) {
      const fn = fns[key]!.bind(obj)
      fns[key] = async (...args) =>
        await onCall(`${name}.${key}()`, async () => await fn(...args))
    }
  }
}

/** synced, then saved by an editor. asks before a big edit. */
async function newEditedEnv(browserText: string, saved: string): Promise<Env> {
  const env = new Env(browserText, browserText, 'Confirm')
  await env.sync.readFromFile('Force')
  if (saved !== browserText) save(env, saved)
  return env
}

async function openX(env: Env): Promise<void> {
  await env.browser.createTab(env.browser.wins[0]!.id, 'https://x/')
  await env.sync.onBrowserEvent()
}

async function returnToChromium(env: Env): Promise<void> {
  await env.sync.onFocusChanged(env.browser.wins[0]!.id)
}

function save(env: Env, saved: string): void {
  env.file.edit(saved, Math.max(Date.now(), env.file.lastModified) + 1_000)
}
