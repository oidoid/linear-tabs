// file ↔ browser sync in a real headless Chromium, one fresh browser per test.
import {afterAll, afterEach, beforeEach, expect, test} from 'bun:test'
import {isNewTab} from '../../core/url.ts'
import {focusPollMillis} from '../../worker/focus-poll.ts'
import {settleMillis} from '../../worker/sync.ts'
import {
  maxWaitMillis,
  minWriteGapMillis,
  winCloseHoldMillis
} from '../../worker/throttle.ts'
import {tabs} from '../examples.ts'
import type {FocusReport} from '../focus-report.ts'
import {focusReports} from '../focus-report.ts'
import {Chromium, killRunning, waitFor} from './chromium.ts'
import {HiddenDisplay} from './hidden-display.ts'

// a write waits up to 1 s after the last one (readme: File Access).
// headless Chromium reports focus only as a window opens, and always calls a
// window focused, so chromium.focus() fakes both, and
// chromium.focusUnreported() only what the worker polls.
const writeTimeoutMillis: number = 15_000
const testTimeoutMillis: number = 60_000
/** what `chrome://newtab/` loads in the harness's Chromium. */
const newTabPage: string = 'chrome://new-tab-page-third-party/'

/** a local web server whose paths redirect to `/to`, for the redirect tests. */
class RedirectServer {
  #held: PromiseWithResolvers<void> = Promise.withResolvers()
  readonly #server: Bun.Server<undefined> = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: async req => await this.#answer(new URL(req.url).pathname)
  })

  /** holds `/hold` and the held redirects again, after `release()`. */
  hold(): void {
    this.#held = Promise.withResolvers()
  }

  /** lets the held requests go. */
  release(): void {
    this.#held.resolve()
  }

  /** a file's text with each path as a URL on this server. */
  toURLs(text: string): string {
    return text.replace(/^( *)\//gm, `$1${this.#server.url.origin}/`)
  }

  /** the browser's tabs with each URL on this server as a path. */
  toPaths(wins: readonly string[][]): string[][] {
    return wins.map(tabs =>
      tabs.map(tab => tab.replace(this.#server.url.origin, ''))
    )
  }

  [Symbol.dispose](): void {
    this.release()
    void this.#server.stop(true)
  }

  async #answer(path: string): Promise<Response> {
    if (path === '/held' || path === '/hold') await this.#held.promise
    if (path === '/60ms') await Bun.sleep(60)
    if (['/301', '/302', '/60ms', '/held'].includes(path))
      return new Response(null, {
        status: path === '/301' ? 301 : 302,
        headers: {Location: '/to'}
      })
    const script =
      path === '/script'
        ? `<script>location.replace('/to')</script>`
        : path === '/script-held'
          ? `<script>fetch('/hold').then(() => location.replace('/to'))</script>`
          : path.startsWith('/slow')
            ? // busy, since Chromium waits only for a handler still running.
              `<script>addEventListener('pagehide', () => { const until = Date.now() + 400; while (Date.now() < until); })</script>`
            : ''
    return new Response(`<!doctype html><title>T</title>${script}`, {
      // `no-store`, or a restored tab loads from the cache, not from here.
      headers: {'Content-Type': 'text/html', 'Cache-Control': 'no-store'}
    })
  }
}

let chromium: Chromium
beforeEach(async () => {
  chromium = await Chromium.launch({copyInstall: true})
})
afterEach(async () => {
  await chromium[Symbol.asyncDispose]()
})
afterAll(killRunning)

test(
  'sync: picking an empty file writes the browser into it',
  async () => {
    await chromium.evalWorker(
      `chrome.tabs.create({url: 'https://a.test/', active: false})`
    )
    await pick('')
    expect(await waitForFile(text => text !== '')).toEqual([
      'about:blank',
      'https://a.test/'
    ])
  },
  testTimeoutMillis
)

test(
  'sync: picking a file makes the browser match it, and keeps its comments',
  async () => {
    const text = tabs`
      pin
        https://p.test/ P
      https://a.test/ A
        a comment
      work
        https://b.test/ B
        https://c.test/ C


      https://d.test/ D
      `
    await allowBigOpens()
    await pick(text)
    expect(
      await waitForTabs([
        [
          'pin https://p.test/',
          'https://a.test/',
          '[work] https://b.test/',
          '[work] https://c.test/'
        ],
        ['https://d.test/']
      ])
    ).toBeTruthy()
    // pages that fail to load have no titles, so the file stays as written.
    await waitForTitles()
    await settle()
    expect(await chromium.readFile()).toBe(text)
  },
  testTimeoutMillis
)

test(
  'sync: browser changes are written to the file',
  async () => {
    await pick(tabs`
      work
        https://a.test/ A
      https://b.test/ B
      `)
    await waitForTabs([['[work] https://a.test/', 'https://b.test/']])
    await chromium.evalWorker(`(async () => {
      const [group] = await chrome.tabGroups.query({})
      await chrome.tabGroups.update(group.id, {title: 'renamed'})
      await chrome.tabs.create({url: 'https://c.test/', active: false})
    })()`)
    expect(await waitForFile(text => text.includes('https://c.test/'))).toEqual(
      ['renamed', '  https://a.test/', 'https://b.test/', 'https://c.test/']
    )
  },
  testTimeoutMillis
)

// the owner's repro (readme: File Access): add a group, add a tab to it, and
// delete it, each saved in an editor and picked up on returning to Chromium,
// which reports neither change while a page has focus.
for (const report of Object.keys(focusReports) as FocusReport[])
  test(
    `focus: the owner's 8 steps, ${focusReports[report]}`,
    async () => {
      await pick('https://a.test/ A\n')
      await waitForTabs([['https://a.test/']])
      const winID = await chromium.normalWinID()
      const editor = {
        async focus(): Promise<void> {
          if (report === 'Reported') await chromium.focus(-1)
          else await chromium.focusUnreported(-1)
          // losing focus writes the file now; a person saves seconds later.
          await settle()
        },
        async returnToChromium(): Promise<void> {
          if (report === 'Unreported') await chromium.focusUnreported(winID)
          else await chromium.focus(winID)
        }
      }
      // 1. open the file in the editor.
      await editor.focus()
      // 2-3.
      await chromium.writeFile(
        tabs`
          https://a.test/ A
          food
            https://example.test/
          `
      )
      await editor.returnToChromium()
      await waitForTabs([['https://a.test/', '[food] https://example.test/']])
      // the editor reloads the file once Linear Tabs writes the new tab's
      // title.
      await settle()
      // 4-6.
      await editor.focus()
      await chromium.writeFile(
        tabs`
          https://a.test/ A
          food
            https://example.test/
            https://example.test/
          `
      )
      await editor.returnToChromium()
      await waitForTabs([
        [
          'https://a.test/',
          '[food] https://example.test/',
          '[food] https://example.test/'
        ]
      ])
      await settle()
      // 7-8.
      await editor.focus()
      await chromium.writeFile('https://a.test/ A\n')
      await editor.returnToChromium()
      await waitForTabs([['https://a.test/']])
      expect(await waitForFile(text => !text.includes('food'))).toEqual([
        'https://a.test/'
      ])
    },
    testTimeoutMillis
  )

test(
  'focus: a save landing just after the return, eg an editor saving as it ' +
    'loses focus, applies with no further focus change',
  async () => {
    await pick('https://a.test/ A\n')
    await waitForTabs([['https://a.test/']])
    const winID = await chromium.normalWinID()
    await chromium.focus(-1)
    await settle()
    await chromium.focus(winID)
    await chromium.writeFile(tabs`
      https://a.test/ A
      https://b.test/ B
      `)
    expect(await waitForTabs([['https://a.test/', 'https://b.test/']])).toBe(
      true
    )
  },
  testTimeoutMillis
)

test(
  'sync: a parse error pauses syncing until the file is fixed',
  async () => {
    await pick(tabs`
      https://a.test/ A
      https://b.test/ B
      `)
    await waitForTabs([['https://a.test/', 'https://b.test/']])
    // three spaces: an uneven indent, error E3.
    await save(tabs`
      https://a.test/ A
      work
         https://c.test/ C
      `)
    await chromium.resume()
    const problems = await waitFor(
      async () =>
        (await chromium.status())?.problems.length
          ? (await chromium.status())?.problems
          : undefined,
      'a problem'
    )
    expect(
      problems.map(problem => `${problem.type} ${problem.line} ${problem.code}`)
    ).toEqual(['Parse 3 E3'])
    expect(await fileStatus()).toMatch(
      new RegExp(
        `^linear\\.tabs paused: fix the errors below\\.( Last synced ` +
          `${time}\\.)?$`
      )
    )
    expect(await chromium.tabs()).toEqual([
      ['https://a.test/', 'https://b.test/']
    ])
    await chromium.writeFile(tabs`
      https://a.test/ A
      https://c.test/ C
      `)
    await chromium.resume()
    await waitForTabs([['https://a.test/', 'https://c.test/']])
    // the status is saved after the fix's write, a moment after the tabs.
    await waitFor(
      async () => (await chromium.status())?.problems.length === 0 || undefined,
      'the problems to clear'
    )
    expect(await fileStatus()).toMatch(
      new RegExp(`^linear\\.tabs last synced ${time}\\.$`)
    )
    expect(
      await chromium.evalPage(
        `document.querySelector('#file strong').textContent`
      )
    ).toBe('linear.tabs')
  },
  testTimeoutMillis
)

test(
  'sync: an edit closing more than 10 tabs asks first, and Cancel ' +
    'unsyncs the file, closing and writing nothing',
  async () => {
    const urls = Array.from({length: 12}, (_, i) => `https://t${i}.test/`)
    await allowBigOpens()
    await pick(urls.map(url => `${url} T\n`).join(''))
    await waitForTabs([urls])
    await askBigApplies()
    await save(`${urls[0]} T\n`)
    await chromium.resume()
    const confirm = await attachPrompt()
    expect(
      await chromium.evalIn(
        confirm,
        `document.querySelectorAll('#changes .line.close').length`
      )
    ).toBe(11)
    expect(await chromium.tabs()).toEqual([urls])
    // a second read of the same edit focuses the question, not another one.
    await chromium.resume()
    await settle()
    expect(
      await chromium.evalWorker(
        `chrome.tabs.query({url: chrome.runtime.getURL('prompt.html')}).then(tabs => tabs.length)`
      )
    ).toBe(1)
    expect(await fileStatus()).toMatch(
      new RegExp(
        `^linear\\.tabs waiting: answer the question in the prompt ` +
          `window\\.( Last synced ${time}\\.)?$`
      )
    )
    await chromium.evalIn(confirm, `document.getElementById('cancel').click()`)
    await waitFor(
      async () => !(await chromium.hasPage('prompt.html')) || undefined,
      'the prompt window to close'
    )
    await expectUnlinked(`${urls[0]} T\n`, [urls])
  },
  testTimeoutMillis
)

test(
  'sync: an edit closing more than 10 tabs closes them once confirmed',
  async () => {
    const urls = Array.from({length: 12}, (_, i) => `https://t${i}.test/`)
    await allowBigOpens()
    await pick(urls.map(url => `${url} T\n`).join(''))
    await waitForTabs([urls])
    await askBigApplies()
    await save(`${urls[0]} T\n`)
    await chromium.resume()
    const confirm = await attachPrompt()
    await chromium.evalIn(confirm, `document.getElementById('yes').click()`)
    await waitForTabs([[urls[0]!]])
  },
  testTimeoutMillis
)

test(
  'sync: a file of a lone pinned new tab pins a new tab, and the file ' +
    'keeps its about:blank',
  async () => {
    await pick(tabs`
      pin
        about:blank
      `)
    await waitForTabs([['pin newtab']])
    await settle()
    expect(await chromium.readFile()).toBe(tabs`
      pin
        about:blank
      `)
  },
  testTimeoutMillis
)

test(
  'sync: new tab lines reuse a blank tab, open the rest with no URL, and ' +
    'then sit still',
  async () => {
    const [blankID] = (await tabIDs()) as number[]
    await pick(tabs`
      https://a.test/ A
      chrome://newtab/
      chrome://newtab/
      `)
    await waitForTabs([['https://a.test/', 'newtab', 'newtab']])
    expect(await tabIDs()).toContain(blankID)
    await waitForTitles()
    await settle()
    const ids = await tabIDs()
    const text = await chromium.readFile()
    expect(
      text
        .split('\n')
        .slice(1, 3)
        .every(ln => isNewTab(ln.split(' ')[0]!))
    ).toBe(true)
    await chromium.resume()
    await settle()
    expect(await tabIDs()).toEqual(ids)
    expect(await chromium.readFile()).toBe(text)
  },
  testTimeoutMillis
)

// a path is on the redirect server. `/held` and `/script-held` redirect only
// once the sync is over.
for (const [name, file, wantTabs, wantFile] of [
  [
    'a 301',
    tabs`
      /a
      /301
        one
      /b
      `,
    [['/a', '/to', '/b']],
    tabs`
      /a T
      /to T
        one
      /b T
      `
  ],
  [
    'a 302',
    tabs`
      /a
      /302
        one
      /b
      `,
    [['/a', '/to', '/b']],
    tabs`
      /a T
      /to T
        one
      /b T
      `
  ],
  [
    'a 302 after 60 ms, about when the sync ends',
    tabs`
      /a
      /60ms
        one
      /b
      `,
    [['/a', '/to', '/b']],
    tabs`
      /a T
      /to T
        one
      /b T
      `
  ],
  [
    'a 302 after the sync',
    tabs`
      /a
      /held
        one
      /b
      `,
    [['/a', '/to', '/b']],
    tabs`
      /a T
      /to T
        one
      /b T
      `
  ],
  [
    "a page's script",
    tabs`
      /a
      /script
        one
      /b
      `,
    [['/a', '/to', '/b']],
    tabs`
      /a T
      /to T
        one
      /b T
      `
  ],
  [
    "a page's script after the sync",
    tabs`
      /a
      /script-held
        one
      /b
      `,
    [['/a', '/to', '/b']],
    tabs`
      /a T
      /to T
        one
      /b T
      `
  ],
  [
    'about:',
    tabs`
      about:
        one
      `,
    [['chrome://version/']],
    tabs`
      chrome://version/ About Version
        one
      `
  ],
  [
    'about:version',
    tabs`
      /a
      about:version
        one
      `,
    [['/a', 'chrome://version/']],
    tabs`
      /a T
      chrome://version/ About Version
        one
      `
  ],
  [
    'two lines to one URL',
    tabs`
      /301
        one
      /302
        two
      `,
    [['/to', '/to']],
    tabs`
      /to T
        one
      /to T
        two
      `
  ],
  [
    'the same line twice',
    tabs`
      /302
        one
      /302
        two
      `,
    [['/to', '/to']],
    tabs`
      /to T
        one
      /to T
        two
      `
  ],
  [
    'in a group',
    tabs`
      /a
      work
        /302
          one
        /b
      `,
    [['/a', '[work] /to', '[work] /b']],
    tabs`
      /a T
      work
        /to T
          one
        /b T
      `
  ],
  [
    'alone in a group',
    tabs`
      /a
      work
        /302
          one
      `,
    [['/a', '[work] /to']],
    tabs`
      /a T
      work
        /to T
          one
      `
  ],
  [
    'pinned',
    tabs`
      pin
        /302
          one
      /a
      `,
    [['pin /to', '/a']],
    tabs`
      pin
        /to T
          one
      /a T
      `
  ],
  [
    'alone in a window',
    tabs`
      /a



      /302
        one

      /b
      `,
    [['/a'], ['/to'], ['/b']],
    tabs`
      /a T



      /to T
        one

      /b T
      `
  ]
] as const)
  test(
    `redirect: ${name}, opens one tab and keeps its comments`,
    async () => {
      using server = new RedirectServer()
      await pick(server.toURLs(file))
      const held = file.match(/\/\S*held/)?.[0]
      // still on its first URL, so the redirect lands after the sync.
      if (held) expect(server.toPaths(await chromium.tabs())[0]).toContain(held)
      server.release()
      await waitForFile(text => text === server.toURLs(wantFile))
      await chromium.waitForQuiet()
      expect(server.toPaths(await chromium.tabs())).toEqual(
        wantTabs.map(tabs => [...tabs])
      )
      expect((await chromium.status())?.problems).toEqual([])
      expect(await chromium.readFile()).toBe(server.toURLs(wantFile))
    },
    testTimeoutMillis
  )

test(
  'redirect: redirected tabs and the file hold through a reload',
  async () => {
    using server = new RedirectServer()
    await pick(
      server.toURLs(tabs`
        /302
          one
        work
          /script

        about:version
        `)
    )
    const want = server.toURLs(
      tabs`
        /to T
          one
        work
          /to T

        chrome://version/ About Version
        `
    )
    await waitForFile(text => text === want)
    const ids = await tabIDs()
    await chromium.reloadExtension()
    await settle()
    await chromium.waitForQuiet()
    expect(await tabIDs()).toEqual(ids)
    expect(await chromium.readFile()).toBe(want)
  },
  testTimeoutMillis
)

test(
  'sync: a reload while a file opens 50 tabs opens only the rest',
  async () => {
    using server = new RedirectServer()
    await allowBigOpens()
    await pick(server.toURLs('/0 T\n'))
    await waitForFile(now => now === server.toURLs('/0 T\n'))
    await chromium.waitForQuiet()
    const paths = Array.from({length: 50}, (_, i) => `/${i}`)
    const text = server.toURLs(paths.map(path => `${path} T\n`).join(''))
    // this worker never hears back from its 20th open, so it stops there and
    // the reload always cuts it short. the next worker has the real one.
    await chromium.evalWorker(`{
      const create = chrome.tabs.create
      let opens = 0
      chrome.tabs.create = async opts => {
        const tab = await create(opts)
        return ++opens < 20 ? tab : await new Promise(() => {})
      }
    }`)
    await chromium.writeFile(text)
    await chromium.resume()
    await waitFor(
      async () => (await chromium.tabs()).flat().length === 21 || undefined,
      'the first tabs'
    )
    await chromium.reloadExtension()
    await waitFor(
      async () => (await chromium.tabs()).flat().length >= 50 || undefined,
      'the rest',
      writeTimeoutMillis
    )
    await settle()
    await chromium.waitForQuiet()
    expect(server.toPaths(await chromium.tabs())).toEqual([paths])
    expect(await chromium.readFile()).toBe(text)
  },
  testTimeoutMillis
)

for (const [session, restoreSession] of [
  ['a new tab page', false],
  ['the last session', true]
] as const)
  for (const edited of [false, true])
    test(
      `restart: Chromium opening ${session}` +
        (edited
          ? ', the file edited while closed, matches the file'
          : ', the file unchanged, writes the browser'),
      async () => {
        await chromium[Symbol.asyncDispose]()
        chromium = await Chromium.launch({copyInstall: true, restoreSession})
        using server = new RedirectServer()
        await allowBigOpens()
        await pick(
          server.toURLs(
            tabs`
              pin
                /302
                  one
              /a
              work
                /script
                  two
                /b

              about:version
                three
              /302
              `
          )
        )
        const text = server.toURLs(
          tabs`
            pin
              /to T
                one
            /a T
            work
              /to T
                two
              /b T

            chrome://version/ About Version
              three
            /to T
            `
        )
        await waitForFile(now => now === text)
        await chromium.waitForQuiet()
        await chromium.quit()
        if (edited)
          await chromium.editClosed(
            text,
            server.toURLs(
              tabs`
                /a T
                /302
                  new
                work
                  /to T
                    two

                chrome://version/ About Version
                  three
                `
            )
          )
        await chromium.restart()
        const [wantTabs, wantFile] = edited
          ? [
              [['/a', '/to', '[work] /to'], ['chrome://version/']],
              server.toURLs(
                tabs`
                  /a T
                  /to T
                    new
                  work
                    /to T
                      two

                  chrome://version/ About Version
                    three
                  `
              )
            ]
          : restoreSession
            ? [
                [
                  ['pin /to', '/a', '[work] /to', '[work] /b'],
                  ['chrome://version/', '/to']
                ],
                text
              ]
            : // Chromium always brings pinned tabs back.
              [
                [['pin /to', newTabPage]],
                server.toURLs(`pin\n  /to T\n    one\n${newTabPage} New Tab\n`)
              ]
        await waitFor(
          async () =>
            Bun.deepEquals(server.toPaths(await chromium.tabs()), wantTabs) ||
            undefined,
          `tabs ${JSON.stringify(wantTabs)}`,
          writeTimeoutMillis
        )
        // past the wait for session restore, so a late change would show.
        await Bun.sleep(settleMillis)
        await settle()
        // a restored tab is titled its address until it loads.
        await waitForFile(now => now === wantFile)
        await chromium.waitForQuiet()
        expect(server.toPaths(await chromium.tabs())).toEqual(wantTabs)
        expect((await chromium.status())?.problems).toEqual([])
      },
      testTimeoutMillis
    )

for (const edited of [false, true])
  test(
    `restart: Open File… allowing the ${edited ? 'edited' : 'unchanged'} ` +
      `file again ${edited ? 'opens its tabs' : 'writes the browser'}`,
    async () => {
      using server = new RedirectServer()
      const text = server.toURLs(tabs`
        /a T
        /b T
        /to T
        `)
      await pickAndQuit(edited ? server.toURLs('/a T\n') : text)
      if (edited) await chromium.editClosed(server.toURLs('/a T\n'), text)
      await chromium.restart()
      // Chromium never drops access to the harness's file, so this fakes it,
      // before the startup read, which waits for session restore.
      await chromium.evalWorker(
        `globalThis.query = FileSystemHandle.prototype.queryPermission; FileSystemHandle.prototype.queryPermission = async () => 'prompt'; 0`
      )
      await Bun.sleep(settleMillis * 2)
      await chromium.evalWorker(
        `FileSystemHandle.prototype.queryPermission = globalThis.query; 0`
      )
      expect(await chromium.readFile()).toBe(text)
      await chromium.sendMsg({type: 'Regranted'})
      if (edited) return await expectFileWon(server, text)
      await waitForFile(now => now === '')
      expect(await chromium.tabs()).toEqual([[newTabPage]])
      expect(await backupTexts()).toContain(text)
    },
    testTimeoutMillis
  )

test(
  'restart: Ctrl+Shift+T after Chromium opens only a new tab page writes the ' +
    'last tabs again',
  async () => {
    using server = new RedirectServer()
    const text = server.toURLs(tabs`
      /a T
      /b T
        note
      work
        /to T
      `)
    await pickAndQuit(text)
    await chromium.restart()
    await waitForFile(now => now === '')
    expect(await backupTexts()).toContain(text)
    await chromium.reopenWin()
    // each tab reopens with its comments.
    await waitForFile(now => now.endsWith(text))
    await settle()
    await chromium.waitForQuiet()
    expect((await chromium.readFile()).endsWith(text)).toBe(true)
    expect(server.toPaths(await chromium.tabs())).toContainEqual([
      '/a',
      '/b',
      '[work] /to'
    ])
  },
  testTimeoutMillis
)

test(
  "restart: Ctrl+Shift+T after an edited file's tabs opened writes them twice, " +
    'since Chromium opened both',
  async () => {
    using server = new RedirectServer()
    const text = server.toURLs(tabs`
      /a T
      /b T
      `)
    await pickAndQuit(text)
    const edited = server.toURLs(tabs`
      /a T
      /b T
      /c T
      `)
    await chromium.editClosed(text, edited)
    await chromium.restart()
    await waitForFile(now => now === edited)
    await waitFor(
      async () => (await chromium.tabs()).flat().length === 3 || undefined,
      "the file's tabs",
      writeTimeoutMillis
    )
    await Bun.sleep(settleMillis)
    await chromium.waitForQuiet()
    await chromium.reopenWin()
    const want = `${edited}\n${text}`
    await waitForFile(now => now === want)
    await settle()
    await chromium.waitForQuiet()
    expect(await chromium.readFile()).toBe(want)
    expect(server.toPaths(await chromium.tabs()).toSorted()).toEqual([
      ['/a', '/b'],
      ['/a', '/b', '/c']
    ])
  },
  testTimeoutMillis
)

test(
  'restart: a slow session restore is waited out before the file is written',
  async () => {
    using server = new RedirectServer()
    const paths = ['/0', '/1', '/2', '/3', '/4']
    const text = server.toURLs(
      paths.map(path => `${path} T\n  note\n`).join('')
    )
    await pickAndQuit(text)
    await chromium.restart()
    // Chromium's own restore can't be slowed, so these tabs stand in for it:
    // over twice the settle in all, but never that long apart.
    for (const path of paths) {
      await chromium.evalWorker(
        `chrome.tabs.create({url: ${JSON.stringify(server.toURLs(path))}, active: false}).then(() => 0)`
      )
      await Bun.sleep(settleMillis / 2)
      expect(await chromium.readFile()).toBe(text)
    }
    await waitForFile(now => now !== text)
    await settle()
    await chromium.waitForQuiet()
    // the checks above catch an early write; this one, a lost tab or comment.
    expect((await chromium.readFile()).endsWith(text)).toBe(true)
  },
  testTimeoutMillis
)

test(
  'restart: a worker stopped while session restore settles leaves the next ' +
    "one to open an edited file's tabs",
  async () => {
    using server = new RedirectServer()
    const text = server.toURLs(tabs`
      /a T
      /b T
      /to T
      `)
    await pickAndQuit(server.toURLs('/a T\n'))
    await chromium.editClosed(server.toURLs('/a T\n'), text)
    await chromium.restart()
    await chromium.stopWorker()
    // any tab event starts the next one.
    await chromium.evalPage(
      `chrome.tabs.query({windowType: 'normal'}).then(([tab]) => chrome.tabs.update(tab.id, {pinned: true})).then(() => 0)`
    )
    await chromium.reattachWorker()
    await expectFileWon(server, text)
  },
  testTimeoutMillis
)

for (const [session, restoreSession] of [
  ['a new tab page', false],
  ['the last session', true]
] as const)
  test(
    'restart: the extension turned off while a question waits, then on after ' +
      `Chromium opens ${session}, asks again`,
    async () => {
      await chromium[Symbol.asyncDispose]()
      chromium = await Chromium.launch({copyInstall: true, restoreSession})
      using server = new RedirectServer()
      await pick(server.toURLs('/a T\n'))
      await waitForFile(now => now === server.toURLs('/a T\n'))
      await chromium.waitForQuiet()
      const paths = Array.from({length: 12}, (_, i) => `/${i}`)
      const text = server.toURLs(paths.map(path => `${path} T\n`).join(''))
      await chromium.writeFile(text)
      await chromium.resume()
      await attachPrompt()
      await chromium.disableExtension()
      await chromium.quit()
      await chromium.restart()
      await chromium.enableExtension()
      const confirm = await attachPrompt()
      expect(await chromium.readFile()).toBe(text)
      await chromium.evalIn(confirm, `document.getElementById('yes').click()`)
      await waitFor(
        async () =>
          Bun.deepEquals(server.toPaths(await chromium.tabs()), [paths]) ||
          undefined,
        'the tabs',
        writeTimeoutMillis
      )
      await waitForFile(now => now === text)
    },
    testTimeoutMillis
  )

test(
  "restart: a start's question stays up on returning to Chromium once a tab " +
    "it didn't list would close, though too few would now to ask",
  async () => {
    await chromium[Symbol.asyncDispose]()
    chromium = await Chromium.launch({copyInstall: true, restoreSession: true})
    using server = new RedirectServer()
    const paths = Array.from({length: 12}, (_, i) => `/${i}`)
    const text = server.toURLs(paths.map(path => `${path} T\n`).join(''))
    await allowBigOpens()
    await pick(text)
    await waitForFile(now => now === text)
    await chromium.waitForQuiet()
    await askBigApplies()
    await chromium.quit()
    await chromium.editClosed(text, server.toURLs('/0 T\n'))
    await chromium.restart()
    const confirm = await attachPrompt()
    expect((await confirmText(confirm)).label).toBe('Changes · Closes 11 tabs')
    await chromium.evalWorker(`(async () => {
      const tabs = await chrome.tabs.query({windowType: 'normal'})
      await chrome.tabs.remove(tabs.slice(1, 4).map(tab => tab.id))
      await chrome.tabs.create({windowId: tabs[0].windowId, url: ${JSON.stringify(server.toURLs('/new'))}, active: false})
    })()`)
    // twice, since the second read finds the tab already listed.
    for (let i = 0; i < 2; i++) {
      await chromium.resume()
      await waitFor(
        async () =>
          (await confirmText(confirm)).label === 'Changes · Closes 9 tabs' ||
          undefined,
        'the question to list the new tab'
      )
      await Bun.sleep(1_000)
    }
    expect(server.toPaths(await chromium.tabs())[0]).toContain('/new')
    await chromium.evalIn(confirm, `document.getElementById('yes').click()`)
    await waitFor(
      async () =>
        Bun.deepEquals(server.toPaths(await chromium.tabs()), [['/0']]) ||
        undefined,
      'the tabs to close',
      writeTimeoutMillis
    )
  },
  testTimeoutMillis
)

test(
  "restart: a restored tab keeps its file's title until its page has one",
  async () => {
    await chromium[Symbol.asyncDispose]()
    chromium = await Chromium.launch({copyInstall: true, restoreSession: true})
    using server = new RedirectServer()
    server.release()
    await pick(server.toURLs('/hold\n'))
    const text = server.toURLs('/hold T\n')
    await waitForFile(now => now === text)
    await chromium.waitForQuiet()
    await chromium.quit()
    const edited = server.toURLs('/hold My Notes\n')
    await chromium.editClosed(text, edited)
    server.hold()
    await chromium.restart()
    // past the wait for session restore, and the write after it.
    await Bun.sleep(settleMillis)
    await settle()
    await chromium.waitForQuiet()
    expect(
      await chromium.evalWorker(
        `chrome.tabs.query({url: 'http://127.0.0.1/*'}).then(tabs => tabs.map(tab => tab.title))`
      )
    ).toEqual([server.toURLs('/hold').replace('http://', '')])
    expect(await chromium.readFile()).toBe(edited)
    server.release()
    await waitForFile(now => now === text)
  },
  testTimeoutMillis
)

test(
  'restart: quitting by the menu, with a window whose pages are slow to ' +
    'close, keeps an edit made while Chromium was closed, cycle after cycle',
  async () => {
    await chromium[Symbol.asyncDispose]()
    await using display = await HiddenDisplay.new()
    chromium = await Chromium.launch({
      copyInstall: true,
      restoreSession: true,
      display: display.name,
      args: ['--password-store=basic', '--disable-gpu']
    })
    using server = new RedirectServer()
    const exit = async (): Promise<void> =>
      await chromium.quitBy(async () => await display.pickExit())
    const first = server.toURLs('/a T\n')
    await pick(first)
    await waitForFile(now => now === first)
    await chromium.waitForQuiet()
    await exit()
    const text = server.toURLs(tabs`
      /a T
      /b T
      /c T

      /slow1 T
        note
      /slow2 T
      /slow3 T
      `)
    await chromium.editClosed(first, text)
    await chromium.restart()
    const confirm = await attachPrompt()
    await chromium.evalIn(confirm, `document.getElementById('yes').click()`)
    for (let i = 0; i < 2; i++) {
      await waitFor(
        async () =>
          Bun.deepEquals(server.toPaths(await chromium.tabs()), [
            ['/a', '/b', '/c'],
            ['/slow1', '/slow2', '/slow3']
          ]) || undefined,
        'both windows',
        writeTimeoutMillis
      )
      // past the wait for session restore, and the write after it.
      await Bun.sleep(settleMillis)
      await settle()
      await waitForFile(now => now === text)
      await chromium.waitForQuiet()
      await exit()
      expect(await chromium.holdsClosed(text)).toBe(true)
      await chromium.restart()
    }
  },
  testTimeoutMillis
)

for (const [other, incognito] of [
  ['a popup', false],
  ['an incognito window', true]
] as const)
  for (const path of [undefined, '/link'])
    test(
      `last window: closing it with ${other} open keeps the file, and the next ` +
        `window's ${path ? 'link' : 'new tab page'} is written`,
      async () => {
        using server = new RedirectServer()
        await allowBigOpens()
        const text = server.toURLs(tabs`
          /a T
            note
          work
            /b T
          `)
        await pick(text)
        await waitForFile(now => now === text)
        await chromium.waitForQuiet()
        if (incognito) {
          await chromium.evalWorker(
            `chrome.windows.create({incognito: true}).then(() => 0)`
          )
          // the harness's own popup.
          await chromium.closePage('opts.html')
        }
        await chromium.evalWorker(
          `chrome.windows.remove(${await chromium.normalWinID()})`
        )
        await settle()
        expect(await chromium.tabs()).toEqual([])
        expect(await chromium.readFile()).toBe(text)
        const url = path && server.toURLs(path)
        await chromium.evalWorker(
          `chrome.windows.create(${JSON.stringify({url})}).then(() => 0)`
        )
        const want = url ? `${url} T\n` : ''
        await waitForFile(now => now === want)
        await settle()
        expect(await chromium.readFile()).toBe(want)
        expect(server.toPaths(await chromium.tabs())).toEqual([
          [path ?? newTabPage]
        ])
        // the page it reads them from is closed for incognito.
        if (!incognito) expect(await backupTexts()).toContain(text)
      },
      testTimeoutMillis
    )

/** the browser and file hold text's tabs, past any late change. */
async function expectFileWon(
  server: Readonly<RedirectServer>,
  text: string
): Promise<void> {
  await waitFor(
    async () => (await chromium.tabs()).flat().length === 3 || undefined,
    'the tabs',
    writeTimeoutMillis
  )
  await Bun.sleep(settleMillis)
  await settle()
  await waitForFile(now => now === text)
  expect(server.toPaths(await chromium.tabs())).toEqual([['/a', '/b', '/to']])
}

/** syncs text, then quits, to start again with only a new tab page. */
async function pickAndQuit(text: string): Promise<void> {
  await allowBigOpens()
  await pick(text)
  await waitForFile(now => now === text)
  await chromium.waitForQuiet()
  await chromium.quit()
}

/** the prompt window, once its buttons work. */
async function attachPrompt(): Promise<string> {
  const confirm = await chromium.attach('prompt.html')
  await waitFor(
    async () =>
      ((await chromium.evalIn(
        confirm,
        `!document.getElementById('yes').disabled`
      )) as boolean) || undefined,
    'the confirm buttons'
  )
  return confirm
}

/**
 * after a cancel: no file, no confirm, and the browser and file as they were.
 */
async function expectUnlinked(
  fileText: string,
  wins: string[][]
): Promise<void> {
  await Bun.sleep(1000)
  expect(await fileStatus()).toBe(
    'No file picked. Open or create a .tabs file to sync.'
  )
  expect(await chromium.hasPage('prompt.html')).toBe(false)
  expect(await chromium.tabs()).toEqual(wins)
  expect(await chromium.readFile()).toBe(fileText)
}

/** formatTime()'s shape, eg "2026-12-17 Thu 3:30p". */
const time: string = String.raw`\d{4}-\d\d-\d\d (Sun|Mon|Tue|Wed|Thu|Fri|Sat) \d{1,2}(:\d\d)?[ap]`

/** the options page's file line, freshly rendered. */
async function fileStatus(): Promise<string> {
  await chromium.reload(chromium.page)
  return await waitFor(async () => {
    const text = String(
      await chromium.evalPage(`document.getElementById('file').textContent`)
    )
    return text || undefined
  }, 'the file status')
}

/** the normal windows, with every new tab URL read as `newtab`. */
async function readTabs(): Promise<string[][]> {
  return (await chromium.tabs()).map(win =>
    win.map(tab => {
      const url = tab.split(' ').at(-1)!
      return isNewTab(url) ? tab.replace(url, 'newtab') : tab
    })
  )
}

async function waitForTabs(want: string[][]): Promise<true> {
  try {
    return await waitFor(
      async () => Bun.deepEquals(await readTabs(), want) || undefined,
      `tabs ${JSON.stringify(want)}`,
      writeTimeoutMillis
    )
  } catch (err) {
    throw Error(
      `${String(err)}; tabs are ${JSON.stringify(await readTabs())}`,
      {
        cause: err
      }
    )
  }
}

/**
 * waits for every web tab's title, which headless sets to the host once the
 * tab loads, since a confirm lists the browser's titles.
 */
async function waitForTitles(): Promise<void> {
  await waitFor(
    async () =>
      ((await chromium.evalWorker(
        `chrome.tabs.query({url: 'https://*/*'}).then(tabs => tabs.every(tab => tab.title === new URL(tab.url).host))`
      )) as boolean) || undefined,
    'the tab titles'
  )
}

/** each file line's indent and first word. */
async function waitForFile(done: (text: string) => boolean): Promise<string[]> {
  let text: string
  try {
    text = await waitFor(
      async () => {
        const text = await chromium.readFile()
        return done(text) ? text : undefined
      },
      'the file',
      writeTimeoutMillis
    )
  } catch (err) {
    throw Error(
      `${String(err)}; the file is ${JSON.stringify(await chromium.readFile())}`,
      {cause: err}
    )
  }
  return text
    .split('\n')
    .filter(Boolean)
    .map(ln => ln.match(/^\s*\S*/)![0])
}

async function tabIDs(): Promise<unknown> {
  return await chromium.evalWorker(
    `chrome.tabs.query({windowType: 'normal'}).then(tabs => tabs.map(tab => tab.id))`
  )
}

/**
 * writes the file as an editor saves it, once the worker is quiet: a save
 * landing between a sync's last check and its write is replaced by that
 * write, a real but narrow window the tests shouldn't hit at random.
 */
async function save(text: string): Promise<void> {
  await chromium.waitForQuiet()
  await chromium.writeFile(text)
}

/** past the debounce and a write, so a churn would show. */
async function settle(): Promise<void> {
  await Bun.sleep(1500)
}

test(
  'sync: an edit opening more than 10 tabs asks first, Cancel unsyncs ' +
    'the file, and picking it again applies it',
  async () => {
    await pick('https://t0.test/ T\n')
    await waitForTabs([['https://t0.test/']])
    await waitForTitles()
    const urls = Array.from({length: 12}, (_, i) => `https://t${i}.test/`)
    await chromium.writeFile(urls.map(url => `${url} T\n`).join(''))
    await chromium.resume()
    const confirm = await attachPrompt()
    expect(await confirmText(confirm)).toEqual({
      question: 'Open 11 tabs?',
      yes: 'Apply',
      label: 'Changes · Opens 11 tabs',
      // a reused window's heading is the browser's, whose titles headless leaves
      // out.
      lines: [
        '  Window - https://t0.test/',
        '    https://t0.test/ T',
        ...urls.slice(1).map(url => `+   ${url} T`)
      ]
    })
    await chromium.evalIn(confirm, `document.getElementById('cancel').click()`)
    await waitFor(
      async () => !(await chromium.hasPage('prompt.html')) || undefined,
      'the prompt window to close'
    )
    const text = urls.map(url => `${url} T\n`).join('')
    await expectUnlinked(text, [['https://t0.test/']])
    // picked again, the file asks to apply, and approving opens them.
    await pick(text)
    await waitForTabs([urls])
  },
  testTimeoutMillis
)

test(
  'sync: tabs that move to another window are listed as moving, and stay open',
  async () => {
    await pick(
      tabs`
        https://a.test/ A
        https://b.test/ B
        https://c.test/ C

        https://m.test/ M
        https://n.test/ N
        `
    )
    await waitForTabs([
      ['https://a.test/', 'https://b.test/', 'https://c.test/'],
      ['https://m.test/', 'https://n.test/']
    ])
    await waitForTitles()
    const before = await tabIDs()
    const opening = Array.from({length: 11}, (_, i) => `https://t${i}.test/`)
    const urls = [
      'https://a.test/',
      'https://b.test/',
      'https://c.test/',
      'https://m.test/',
      'https://n.test/',
      ...opening
    ]
    await save(urls.map(url => `${url} T\n`).join(''))
    await chromium.resume()
    const confirm = await attachPrompt()
    const {question, lines} = await confirmText(confirm)
    expect(question).toBe('Open 11 tabs?')
    // a window's name is its active tab's.
    const got = lines.filter(ln => !ln.startsWith('+'))
    expect(got.map(ln => ln.replace(/ - .*/, ''))).toEqual([
      '  Window',
      '    …',
      '    https://c.test/ T',
      '→   https://m.test/ T',
      '→   https://n.test/ T',
      '- Window'
    ])
    await chromium.evalIn(confirm, `document.getElementById('yes').click()`)
    await waitForTabs([urls])
    // moved, not opened again.
    expect(await tabIDs()).toEqual(expect.arrayContaining(before as unknown[]))
  },
  testTimeoutMillis
)

test(
  'sync: an edit opening a window asks, and one that also closes many ' +
    'asks once for both',
  async () => {
    const urls = Array.from({length: 12}, (_, i) => `https://t${i}.test/`)
    await allowBigOpens()
    await pick(urls.map(url => `${url} T\n`).join(''))
    await waitForTabs([urls])
    await waitForTitles()
    await chromium.setLocal('dontAskBigApplies', false)
    await chromium.writeFile(tabs`
      https://t0.test/ T

      https://w.test/ W
      `)
    await chromium.resume()
    const confirm = await attachPrompt()
    expect(await confirmText(confirm)).toEqual({
      question: 'Close 11 tabs and open 1 window and 1 tab?',
      yes: 'Apply',
      // closing tabs carry the browser's titles, which headless leaves out. a
      // window's heading is named for its active tab, the last one
      // opened.
      label: 'Changes · Closes 11 tabs · Opens 1 window, 1 tab',
      // context lines are the file's; closing ones, the browser's.
      lines: [
        '  Window - https://t11.test/',
        '    https://t0.test/ T',
        ...urls.slice(1).map(url => `-   ${url}`),
        '+ Window - W',
        '+   https://w.test/ W'
      ]
    })
  },
  testTimeoutMillis
)

test(
  'sync: a newly loaded file asks before its first change, even a small ' +
    'one with asking off',
  async () => {
    await chromium.setLocal('dontAskBigApplies', true)
    await chromium.pick('https://a.test/ A\n')
    const confirm = await attachPrompt()
    expect(await confirmText(confirm)).toEqual({
      question: 'Apply linear.tabs to the browser?',
      yes: 'Apply',
      // the starting blank tab closes too, since the file doesn't have it.
      label: 'Changes · Closes 1 tab · Opens 1 tab',
      lines: [
        '  Window - about:blank',
        '-   about:blank',
        '+   https://a.test/ A'
      ]
    })
    // held: the browser keeps its blank tab, and the file isn't rewritten.
    await Bun.sleep(1000)
    expect(await chromium.tabs()).toEqual([['about:blank']])
    expect(await chromium.readFile()).toBe('https://a.test/ A\n')
    await chromium.evalIn(confirm, `document.getElementById('yes').click()`)
    await waitForTabs([['https://a.test/']])
  },
  testTimeoutMillis
)

test(
  'sync: a newly loaded file that matches the browser, or a blank one, ' +
    'asks nothing',
  async () => {
    await chromium.evalWorker(
      `chrome.tabs.create({url: 'https://a.test/', active: false})`
    )
    await chromium.pick('')
    await waitForFile(next => next.includes('https://a.test/'))
    expect(await chromium.hasPage('prompt.html')).toBe(false)
    // the same browser, picked again: nothing to change.
    await chromium.pick(await chromium.readFile())
    await Bun.sleep(1500)
    expect(await chromium.hasPage('prompt.html')).toBe(false)
  },
  testTimeoutMillis
)

test(
  'sync: a tab retitled while the prompt waits shows its new title, and ' +
    'one Cancel still answers',
  async () => {
    const urls = Array.from({length: 12}, (_, i) => `https://t${i}.test/`)
    await allowBigOpens()
    await pick(urls.map(url => `${url} T\n`).join(''))
    await waitForTabs([urls])
    await waitForTitles()
    await askBigApplies()
    await save(`${urls[0]} T\n`)
    await chromium.resume()
    const confirm = await attachPrompt()
    // eg an unread count in the title.
    const tab = await chromium.attach(urls[1]!)
    await chromium.evalIn(tab, `document.title = 't1.test (1)'`)
    await chromium.resume()
    await waitFor(
      async () =>
        (await confirmText(confirm)).lines.includes(
          `-   ${urls[1]} t1.test (1)`
        ) || undefined,
      'the prompt to show the new title'
    )
    await chromium.evalIn(confirm, `document.getElementById('cancel').click()`)
    await waitFor(
      async () => !(await chromium.hasPage('prompt.html')) || undefined,
      'the prompt window to close'
    )
    await expectUnlinked(`${urls[0]} T\n`, [urls])
  },
  testTimeoutMillis
)

test(
  'sync: closing the prompt window by its X unsyncs the file, so it ' +
    'never reopens',
  async () => {
    const urls = Array.from({length: 12}, (_, i) => `https://t${i}.test/`)
    await allowBigOpens()
    await pick(urls.map(url => `${url} T\n`).join(''))
    await waitForTabs([urls])
    await askBigApplies()
    await save(`${urls[0]} T\n`)
    await chromium.resume()
    await attachPrompt()
    await chromium.evalWorker(
      `chrome.tabs.query({url: chrome.runtime.getURL('prompt.html')}).then(tabs => chrome.windows.remove(tabs[0].windowId))`
    )
    await waitFor(
      async () => !(await chromium.hasPage('prompt.html')) || undefined,
      'the prompt window to close'
    )
    // the worker unlinks a moment after the window closes; an edit and focus
    // before then ask nothing, and after, find no file to ask about. not
    // save(), whose wait for a quiet worker would wait out the unlink.
    await chromium.writeFile(`${urls[1]} T\n`)
    for (let i = 0; i < 3; i++) {
      await chromium.resume()
      await Bun.sleep(700)
      expect(await chromium.hasPage('prompt.html')).toBe(false)
    }
    await expectUnlinked(`${urls[1]} T\n`, [urls])
  },
  testTimeoutMillis
)

test(
  'sync: closing the confirm by its X after the worker stopped unsyncs ' +
    'the file, so it never reopens',
  async () => {
    const urls = Array.from({length: 12}, (_, i) => `https://t${i}.test/`)
    await allowBigOpens()
    await pick(urls.map(url => `${url} T\n`).join(''))
    await waitForTabs([urls])
    await askBigApplies()
    await save(`${urls[0]} T\n`)
    await chromium.resume()
    await attachPrompt()
    // as when the owner reads the confirm past the worker's idle timeout.
    await chromium.stopWorker()
    await chromium.closePage('prompt.html')
    await chromium.reattachWorker()
    for (let i = 0; i < 3; i++) {
      await chromium.resume()
      await Bun.sleep(700)
      expect(await chromium.hasPage('prompt.html')).toBe(false)
    }
    await expectUnlinked(`${urls[0]} T\n`, [urls])
  },
  testTimeoutMillis
)

test(
  'sync: clicking a closing line shows that tab while the confirm stays ' +
    'pending',
  async () => {
    const urls = Array.from({length: 12}, (_, i) => `https://t${i}.test/`)
    await allowBigOpens()
    await pick(urls.map(url => `${url} T\n`).join(''))
    await waitForTabs([urls])
    await askBigApplies()
    await save(`${urls[0]} T\n`)
    await chromium.resume()
    const confirm = await attachPrompt()
    await chromium.evalIn(
      confirm,
      `[...document.querySelectorAll('#changes .line[role=button]')].find(el => el.textContent.includes('https://t5.test/')).click()`
    )
    expect(
      await waitFor(
        async () =>
          ((await chromium.evalWorker(
            `chrome.tabs.query({active: true, url: 'https://t5.test/'}).then(tabs => tabs.length)`
          )) as number) || undefined,
        'the clicked tab to be active'
      )
    ).toBe(1)
    expect(await chromium.hasPage('prompt.html')).toBe(true)
    expect(await chromium.tabs()).toEqual([urls])
  },
  testTimeoutMillis
)

test(
  'sync: closing a one-tab window lists the window and its tab',
  async () => {
    await allowBigOpens()
    await pick(tabs`
      https://a.test/ A

      https://b.test/ B
      `)
    await waitForTabs([['https://a.test/'], ['https://b.test/']])
    await waitForTitles()
    await askBigApplies()
    await save('https://a.test/ A\n')
    await chromium.resume()
    const confirm = await attachPrompt()
    expect(await confirmText(confirm)).toEqual({
      question: 'Close 1 window and 1 tab?',
      yes: 'Apply',
      label: 'Changes · Closes 1 window, 1 tab',
      lines: ['- Window - https://b.test/', '-   https://b.test/']
    })
    // the closing window's heading renders as a closing line, tinted and
    // clickable.
    expect(
      await chromium.evalIn(
        confirm,
        `(el => [el.role, el.className, el.querySelector('.mark').textContent])(document.querySelector('#changes .line.window'))`
      )
    ).toEqual(['button', 'line window close', '-'])
  },
  testTimeoutMillis
)

test(
  'sync: an open View File follows the file as Linear Tabs writes it',
  async () => {
    await pick('https://a.test/ A\n')
    await waitForTabs([['https://a.test/']])
    expect(await toggleView()).toInclude('https://a.test/')
    await chromium.evalWorker(
      `chrome.tabs.create({url: 'https://b.test/', active: false})`
    )
    await waitForFile(text => text.includes('https://b.test/'))
    // no toggle: the page's render after the write reads it again.
    await waitFor(
      async () =>
        (
          (await chromium.evalPage(
            `document.getElementById('file-text').textContent`
          )) as string
        ).includes('https://b.test/') || undefined,
      'View File to show the new tab'
    )
    expect(
      await chromium.evalPage(
        `document.getElementById('view').getAttribute('aria-expanded') === 'true'`
      )
    ).toBe(true)
  },
  testTimeoutMillis
)

test(
  "sync: a click on an open tab's line in View File shows that tab, a " +
    "repeated URL's own, and the text copies as the file's",
  async () => {
    const text = tabs`
      https://a.test/ A
        a comment
      https://b.test/ B


        https://a.test/ A
      `
    await pick(text)
    await waitForTabs([
      ['https://a.test/', 'https://b.test/'],
      ['[] https://a.test/']
    ])
    await chromium.waitForQuiet()
    await toggleView()
    const activeTabs = async (): Promise<unknown> =>
      await chromium.evalWorker(
        `chrome.tabs.query({active: true, windowType: 'normal'}).then(tabs => tabs.map(tab => tab.index))`
      )
    await chromium.click(
      chromium.page,
      '#file-text [role="button"]:nth-of-type(2)'
    )
    await waitFor(
      async () => Bun.deepEquals(await activeTabs(), [1, 0]) || undefined,
      "b.test's tab to show"
    )
    await chromium.click(
      chromium.page,
      '#file-text [role="button"]:nth-of-type(1)'
    )
    await waitFor(
      async () => Bun.deepEquals(await activeTabs(), [0, 0]) || undefined,
      "the first a.test's tab to show"
    )
    // Chromium leaves a text box's last line break out of a copy.
    expect(
      await chromium.evalPage(
        `(getSelection().selectAllChildren(document.getElementById('file-text')), String(getSelection()))`
      )
    ).toBe(text.trimEnd())
    // a click still shows a selected line's tab, but a drag only selects.
    await chromium.click(
      chromium.page,
      '#file-text [role="button"]:nth-of-type(2)'
    )
    await waitFor(
      async () => Bun.deepEquals(await activeTabs(), [1, 0]) || undefined,
      "b.test's tab to show from a selection"
    )
    await chromium.drag(
      chromium.page,
      '#file-text [role="button"]:nth-of-type(1)'
    )
    await chromium.waitForQuiet()
    expect(await activeTabs()).toStrictEqual([1, 0])
    expect(await chromium.evalPage(`String(getSelection())`)).toInclude(
      'a.test'
    )
  },
  testTimeoutMillis
)

test(
  'sync: in manual sync, a line in an open View File is a button only while ' +
    'its tab is open',
  async () => {
    await pick('https://a.test/ A\n')
    await waitForTabs([['https://a.test/']])
    await chromium.waitForQuiet()
    await chromium.setLocal('manualSyncOnly', true)
    await chromium.writeFile(tabs`
      https://a.test/ A
      https://b.test/ B
      `)
    await chromium.reload(chromium.page)
    await toggleView()
    const waitForButtons = async (want: readonly string[]): Promise<unknown> =>
      await waitFor(
        async () =>
          Bun.deepEquals(
            await chromium.evalPage(
              `[...document.querySelectorAll('#file-text [role="button"]')].map(el => el.textContent)`
            ),
            want
          ) || undefined,
        `View File's buttons ${want.join()}`
      )
    await waitForButtons(['https://a.test/ A'])
    await chromium.evalWorker(
      `chrome.tabs.create({url: 'https://b.test/', active: false})`
    )
    await waitForButtons(['https://a.test/ A', 'https://b.test/ B'])
    await chromium.evalWorker(
      `chrome.tabs.query({url: 'https://b.test/'}).then(tabs => chrome.tabs.update(tabs[0].id, {url: 'https://c.test/'}))`
    )
    await waitForButtons(['https://a.test/ A'])
    await chromium.evalWorker(
      `chrome.tabs.query({url: 'https://c.test/'}).then(tabs => chrome.tabs.update(tabs[0].id, {url: 'https://b.test/'}))`
    )
    await waitForButtons(['https://a.test/ A', 'https://b.test/ B'])
    await chromium.evalWorker(
      `chrome.tabs.query({url: 'https://b.test/'}).then(tabs => chrome.tabs.remove(tabs[0].id))`
    )
    await waitForButtons(['https://a.test/ A'])
  },
  testTimeoutMillis
)

test(
  'sync: Restore… asks with the diff; Cancel keeps the file linked and ' +
    'unchanged, and approving applies it',
  async () => {
    await pick('https://a.test/ A\n')
    await waitForTabs([['https://a.test/']])
    await chromium.evalWorker(
      `chrome.tabs.create({url: 'https://b.test/', active: false})`
    )
    await waitForTitles()
    await waitForFile(text => text.includes('https://b.test/'))
    await chromium.waitForQuiet()
    const written = await chromium.readFile()
    await waitFor(async () => (await backupRows()) > 0 || undefined, 'a backup')
    // the newest backup from before b.test was written.
    const backupID = (await backups()).findLast(
      backup => !backup.text.includes('https://b.test/')
    )?.id
    const restore = (): Promise<unknown> =>
      chromium.evalPage(
        `document.querySelector('#backups [aria-controls="backup-detail-${backupID}"]').closest('tr').querySelectorAll('button')[2].click()`
      )
    await restore()
    let confirm = await attachPrompt()
    const asked = await confirmText(confirm)
    expect(asked.question).toStartWith('Restore the backup from ')
    expect(asked.yes).toBe('Apply')
    expect(asked.label).toBe('Changes · Closes 1 tab')
    expect(asked.lines.at(-1)).toBe('-   https://b.test/')
    await chromium.evalIn(confirm, `document.getElementById('cancel').click()`)
    await waitFor(
      async () => !(await chromium.hasPage('prompt.html')) || undefined,
      'the prompt window to close'
    )
    await settle()
    expect(await chromium.readFile()).toBe(written)
    expect((await chromium.status())?.filename).toBe('linear.tabs')
    expect(await chromium.tabs()).toEqual([
      ['https://a.test/', 'https://b.test/']
    ])
    // asked again, and approved.
    await restore()
    confirm = await attachPrompt()
    await chromium.evalIn(confirm, `document.getElementById('yes').click()`)
    await waitForTabs([['https://a.test/']])
    await waitFor(
      async () =>
        !(await chromium.readFile()).includes('https://b.test/') || undefined,
      'the restored file'
    )
  },
  testTimeoutMillis
)

test(
  'sync: Restore… lists a group made by hand that it undoes, and its tabs ' +
    'stay open',
  async () => {
    const urls = ['https://a.test/', 'https://b.test/']
    await pick(tabs`
      https://a.test/ T
      https://b.test/ T
      `)
    await waitForTabs([urls])
    await waitForTitles()
    await chromium.waitForQuiet()
    const before = await tabIDs()
    await chromium.evalWorker(`(async () => {
      const tabs = await chrome.tabs.query({windowType: 'normal'})
      // else it groups in the current window, which may be the prompt's popup.
      const createProperties = {windowId: tabs[0].windowId}
      const groupId = await chrome.tabs.group({tabIds: tabs.map(tab => tab.id), createProperties})
      await chrome.tabGroups.update(groupId, {title: 'work'})
    })()`)
    await waitForFile(text => text.includes('work'))
    await chromium.waitForQuiet()
    await waitFor(async () => (await backupRows()) > 0 || undefined, 'a backup')
    const backupID = (await backups()).findLast(
      backup => !/^(work| {2})/m.test(backup.text)
    )?.id
    await chromium.evalPage(
      `document.querySelector('#backups [aria-controls="backup-detail-${backupID}"]').closest('tr').querySelectorAll('button')[2].click()`
    )
    const confirm = await attachPrompt()
    const {lines} = await confirmText(confirm)
    expect(lines.slice(1).map(ln => ln.split(' https')[0])).toEqual([
      '-   work',
      '←  ',
      '←  '
    ])
    await chromium.evalIn(confirm, `document.getElementById('yes').click()`)
    await waitForFile(text => !text.includes('work'))
    expect(await chromium.tabs()).toEqual([urls])
    expect(await tabIDs()).toEqual(before)
  },
  testTimeoutMillis
)

test(
  'sync: Restore… asks again on Apply about a tab opened since, not one ' +
    'only retitled',
  async () => {
    await pick('https://a.test/ A\n')
    await waitForTabs([['https://a.test/']])
    await chromium.evalWorker(
      `chrome.tabs.create({url: 'https://b.test/', active: false})`
    )
    await waitForFile(text => text.includes('https://b.test/'))
    await chromium.waitForQuiet()
    await waitFor(async () => (await backupRows()) > 0 || undefined, 'a backup')
    // the newest backup from before b.test was written.
    const backupID = (await backups()).findLast(
      backup => !backup.text.includes('https://b.test/')
    )?.id
    await chromium.evalPage(
      `document.querySelector('#backups [aria-controls="backup-detail-${backupID}"]').closest('tr').querySelectorAll('button')[2].click()`
    )
    const confirm = await attachPrompt()
    expect((await confirmText(confirm)).label).toBe('Changes · Closes 1 tab')
    await chromium.evalWorker(
      `chrome.tabs.create({url: 'https://new.test/', active: false})`
    )
    await waitForFile(text => text.includes('https://new.test/'))
    await chromium.waitForQuiet()
    await chromium.evalIn(confirm, `document.getElementById('yes').click()`)
    await waitFor(
      async () =>
        (await confirmText(confirm)).label === 'Changes · Closes 2 tabs' ||
        undefined,
      'the question to list the new tab'
    )
    expect((await chromium.tabs()).flat()).toContain('https://new.test/')
    const tab = await chromium.attach('https://b.test/')
    await chromium.evalIn(
      tab,
      `setInterval(() => (document.title = String(performance.now())), 20) && true`
    )
    // its buttons are on again for the new question.
    await attachPrompt()
    await chromium.evalIn(confirm, `document.getElementById('yes').click()`)
    await waitForTabs([['https://a.test/']])
    await waitFor(
      async () => !(await chromium.hasPage('prompt.html')) || undefined,
      'the prompt window to close'
    )
  },
  testTimeoutMillis
)

test(
  'sync: a tab opened just before a reload survives it and reaches the file',
  async () => {
    await pick('https://a.test/ A\n')
    await waitForTabs([['https://a.test/']])
    await settle()
    await chromium.evalWorker(
      `chrome.tabs.create({url: 'https://b.test/', active: false})`
    )
    // within the write gap: nothing written yet.
    expect(await chromium.readFile()).not.toInclude('https://b.test/')
    await chromium.reloadExtension()
    await waitForFile(text => text.includes('https://b.test/'))
    await settle()
    expect(await chromium.tabs()).toEqual([
      ['https://a.test/', 'https://b.test/']
    ])
    expect(await chromium.hasPage('prompt.html')).toBe(false)
  },
  testTimeoutMillis
)

test(
  'sync: a 2000-character URL scrolls sideways in every text box, never ' +
    'wrapping or widening the page; each shows the I-beam and selects',
  async () => {
    const long = `https://long.test/${'x'.repeat(2000)}`
    await allowBigOpens()
    await pick('https://a.test/ A\n')
    await waitForTabs([['https://a.test/']])
    await settle()
    await chromium.setLocal('dontAskBigApplies', false)
    const urls = [
      long,
      ...Array.from({length: 10}, (_, i) => `https://t${i}.test/`)
    ]
    await chromium.writeFile(
      `https://a.test/ A\n${urls.map(url => `${url} T\n`).join('')}`
    )
    await chromium.resume()
    const confirm = await attachPrompt()
    expect(await boxes(confirm, '#changes .list')).toEqual({
      pageScrolls: false,
      boxes: [{scrolls: true, wraps: false, textCursor: true, selects: true}]
    })
    await chromium.evalIn(confirm, `document.getElementById('yes').click()`)
    await waitForFile(text => text.includes(long))
    await settle()
    await chromium.reload(chromium.page)
    await toggleView()
    expect(await boxes(chromium.page, '#file-text')).toEqual({
      pageScrolls: false,
      boxes: [{scrolls: true, wraps: false, textCursor: true, selects: true}]
    })
    // the newest backup is the file before this write, with the URL.
    await chromium.evalWorker(
      `chrome.tabs.create({url: 'https://b.test/', active: false})`
    )
    await waitFor(async () => (await backupRows()) > 0 || undefined, 'a backup')
    for (const button of [0, 1]) {
      await chromium.evalPage(
        `document.querySelector('#backups tr.backup').querySelectorAll('button')[${button}].click()`
      )
      const shown = await boxes(
        chromium.page,
        '.backup-detail pre, .backup-detail .list'
      )
      expect(shown.pageScrolls).toBe(false)
      expect(shown.boxes).toEqual([
        {scrolls: true, wraps: false, textCursor: true, selects: true}
      ])
    }
  },
  testTimeoutMillis
)

/**
 * whether the page scrolls sideways, and for each box, whether it does and
 * whether any of its lines wraps, by its height against its line count.
 */
async function boxes(
  session: string,
  selector: string
): Promise<{
  pageScrolls: boolean
  boxes: {
    scrolls: boolean
    wraps: boolean
    textCursor: boolean
    selects: boolean
  }[]
}> {
  return (await chromium.evalIn(
    session,
    `(() => {
      const page = document.documentElement
      return {
        pageScrolls: page.scrollWidth > page.clientWidth,
        boxes: [...document.querySelectorAll(${JSON.stringify(selector)})].map(box => {
          const style = getComputedStyle(box)
          const lineHeight = parseFloat(style.lineHeight)
          // a diff box's lines are elements; a pre's, its text's newlines.
          const wraps = box.matches('.list')
            ? [...box.querySelectorAll('.line')].some(line => line.offsetHeight > lineHeight + 1)
            : box.scrollHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom) >
              box.textContent.replace(/\\n$/, '').split('\\n').length * lineHeight + 1
          // the box and everything in it but a clickable line.
          const textCursor = [box, ...box.querySelectorAll('*')]
            .filter(el => !el.closest('a'))
            .every(el => getComputedStyle(el).cursor === 'text')
          getSelection().selectAllChildren(box)
          const selects = getSelection().toString().length > 0
          getSelection().removeAllRanges()
          return {scrolls: box.scrollWidth > box.clientWidth, wraps, textCursor, selects}
        })
      }
    })()`
  )) as Awaited<ReturnType<typeof boxes>>
}

test(
  'sync: Disable backups keeps the saved ones and writes no new ones; ' +
    'unchecking resumes',
  async () => {
    await pick('https://a.test/ A\n')
    await waitForTabs([['https://a.test/']])
    await chromium.evalWorker(
      `chrome.tabs.create({url: 'https://b.test/', active: false})`
    )
    await waitForFile(text => text.includes('https://b.test/'))
    const saved = await backupRows()
    expect(saved).toBeGreaterThan(0)
    await clickDisableBackups()
    await chromium.evalWorker(
      `chrome.tabs.create({url: 'https://c.test/', active: false})`
    )
    await waitForFile(text => text.includes('https://c.test/'))
    await settle()
    expect(await backupRows()).toBe(saved)
    await clickDisableBackups()
    await chromium.evalWorker(
      `chrome.tabs.create({url: 'https://d.test/', active: false})`
    )
    await waitForFile(text => text.includes('https://d.test/'))
    await waitFor(
      async () => (await backupRows()) > saved || undefined,
      'a new backup'
    )
  },
  testTimeoutMillis
)

test(
  'sync: Clear Backups… asks in the prompt window; Cancel keeps them, ' +
    'and Delete removes them all',
  async () => {
    await pick('https://a.test/ A\n')
    await waitForTabs([['https://a.test/']])
    await chromium.evalWorker(
      `chrome.tabs.create({url: 'https://b.test/', active: false})`
    )
    await waitForFile(text => text.includes('https://b.test/'))
    const saved = await backupRows()
    expect(saved).toBeGreaterThan(0)
    const question =
      saved === 1 ? 'Delete the 1 backup?' : `Delete all ${saved} backups?`
    const confirm = await clickClearBackups()
    const asked = await confirmText(confirm)
    expect(asked).toMatchObject({question, yes: 'Delete', label: 'Backups'})
    // each backup it would delete, marked -.
    expect(asked.lines).toHaveLength(saved)
    for (const line of asked.lines) expect(line).toStartWith('- ')
    await chromium.evalIn(confirm, `document.getElementById('cancel').click()`)
    await waitFor(
      async () => !(await chromium.hasPage('prompt.html')) || undefined,
      'the prompt window to close'
    )
    await chromium.reload(chromium.page)
    expect(await backupRows()).toBe(saved)
    expect((await chromium.status())?.filename).toBe('linear.tabs')
    await chromium.evalIn(
      await clickClearBackups(),
      `document.getElementById('yes').click()`
    )
    await waitFor(
      async () => (await backupRows()) === 0 || undefined,
      'the backups to be deleted'
    )
  },
  testTimeoutMillis
)

test(
  'sync: a waiting question blocks the options page until it ends, and a ' +
    'click that beats the dialog leaves it waiting',
  async () => {
    const urls = Array.from({length: 12}, (_, i) => `https://t${i}.test/`)
    await allowBigOpens()
    await pick(urls.map(url => `${url} T\n`).join(''))
    await waitForTabs([urls])
    await chromium.evalWorker(
      `chrome.tabs.create({url: 'https://b.test/', active: false})`
    )
    await waitForFile(text => text.includes('https://b.test/'))
    await chromium.waitForQuiet()
    const saved = await backupRows()
    expect(saved).toBeGreaterThan(0)
    expect(await isBlocked()).toBe(false)

    // the X ends a button's question, and unblocks the page.
    await clickClearBackups()
    await waitForBlocked(true)
    await chromium.closePage('prompt.html')
    await waitForBlocked(false)

    await askBigApplies()
    await save(`${urls[0]} T\n`)
    await chromium.resume()
    const prompt = await attachPrompt()
    await waitForBlocked(true)
    const question = await confirmText(prompt)
    // the mouse can't reach the button, and Escape can't dismiss the dialog,
    // even twice, since a page can stop only the first. checked before the next
    // status, which would open it again.
    await chromium.click(chromium.page, '#clear-backups')
    for (let i = 0; i < 2; i++) await chromium.pressEscape(chromium.page)
    expect(await isBlocked()).toBe(true)
    // a click sent anyway asks nothing.
    await chromium.sendMsg({type: 'ClearBackups'})
    await settle()
    expect(await isBlocked()).toBe(true)
    expect(await confirmText(prompt)).toEqual(question)
    // blocked on a fresh load too.
    await chromium.reload(chromium.page)
    await waitForBlocked(true)
    await chromium.click(chromium.page, '#show-question')
    await settle()
    expect(await chromium.hasPage('prompt.html')).toBe(true)

    await chromium.evalIn(prompt, `document.getElementById('cancel').click()`)
    await waitForBlocked(false)
    expect(await chromium.readFile()).toBe(`${urls[0]} T\n`)
    expect(await backupRows()).toBe(saved)
  },
  testTimeoutMillis
)

test(
  'sync: Show Question shows the question again after the extension is ' +
    'disabled and enabled',
  async () => {
    await pick('https://a.test/ A\n')
    await waitForTabs([['https://a.test/']])
    await chromium.evalWorker(
      `chrome.tabs.create({url: 'https://b.test/', active: false})`
    )
    await waitForFile(text => text.includes('https://b.test/'))
    expect(await backupRows()).toBeGreaterThan(0)
    await clickClearBackups()
    const extensions = await chromium.openPage('chrome://extensions/')
    for (const enabled of [false, true])
      await chromium.evalIn(
        extensions,
        `chrome.management.setEnabled('${chromium.extensionID}', ${enabled})`
      )
    const page = await chromium.openPage(
      `chrome-extension://${chromium.extensionID}/opts.html`
    )
    await waitForBlocked(true, page)
    expect(await chromium.hasPage('prompt.html')).toBe(false)
    await chromium.click(page, '#show-question')
    await chromium.evalIn(
      await attachPrompt(),
      `document.getElementById('cancel').click()`
    )
    await waitForBlocked(false, page)
  },
  testTimeoutMillis
)

/**
 * whether the options page's dialog blocks it, or undefined until the page
 * shows, since a click before that lands on nothing.
 */
async function isBlocked(
  page: string = chromium.page
): Promise<boolean | undefined> {
  return (await chromium.evalIn(
    page,
    `document.body.hasAttribute('data-loading') ? undefined : document.getElementById('waiting').matches(':modal')`
  )) as boolean | undefined
}

async function waitForBlocked(
  want: boolean,
  page: string = chromium.page
): Promise<void> {
  await waitFor(
    async () => (await isBlocked(page)) === want || undefined,
    `the options page to be ${want ? 'blocked' : 'unblocked'}`
  )
}

test(
  "sync: after Unlink File, Clear Backups…' Cancel and Delete each close " +
    'the prompt window',
  async () => {
    await pick('https://a.test/ A\n')
    await waitForTabs([['https://a.test/']])
    await chromium.evalWorker(
      `chrome.tabs.create({url: 'https://b.test/', active: false})`
    )
    await waitForFile(text => text.includes('https://b.test/'))
    expect(await backupRows()).toBeGreaterThan(0)
    // the stored status goes with the file, as at install.
    await chromium.evalPage(`document.getElementById('unlink').click()`)
    await waitFor(
      async () => (await chromium.status()) == null || undefined,
      'the file to unlink'
    )
    for (const id of ['cancel', 'yes']) {
      await chromium.evalIn(
        await clickClearBackups(),
        `document.getElementById('${id}').click()`
      )
      await waitFor(
        async () => !(await chromium.hasPage('prompt.html')) || undefined,
        'the prompt window to close'
      )
    }
    await waitFor(
      async () => (await backupRows()) === 0 || undefined,
      'the backups to be deleted'
    )
  },
  testTimeoutMillis
)

test(
  "manual sync: a save updates Read File…'s waiting question on returning to " +
    'Chromium, in the same window',
  async () => {
    await pick('https://a.test/ A\n')
    await waitForTabs([['https://a.test/']])
    await chromium.setLocal('manualSyncOnly', true)
    await chromium.reload(chromium.page)
    await fileStatus()
    await chromium.writeFile(tabs`
      https://a.test/ A
      https://b.test/ B
      `)
    await chromium.evalPage(`document.getElementById('read').click()`)
    const confirm = await attachPrompt()
    expect((await confirmText(confirm)).lines.at(-1)).toBe(
      '+   https://b.test/ B'
    )
    const countWins = async (): Promise<unknown> =>
      await chromium.evalWorker(
        `chrome.windows.getAll().then(wins => wins.length)`
      )
    const wins = await countWins()
    // records any window the worker brings forward from here on.
    await chromium.evalWorker(
      `(() => {
        globalThis.focusCalls = 0
        const update = chrome.windows.update.bind(chrome.windows)
        chrome.windows.update = async (id, props) => {
          if (props.focused) globalThis.focusCalls++
          return await update(id, props)
        }
      })()`
    )
    // as in an editor beside the question.
    await chromium.focusUnreported(-1)
    await chromium.writeFile(tabs`
      https://a.test/ A
      https://c.test/ C
      `)
    // past a poll: nothing is read while away.
    await Bun.sleep(focusPollMillis + 500)
    expect((await confirmText(confirm)).lines.at(-1)).toBe(
      '+   https://b.test/ B'
    )
    // seen only by the poll, as with a page focused.
    await chromium.focusUnreported(await chromium.normalWinID())
    await waitFor(
      async () =>
        (await confirmText(confirm)).lines.at(-1) === '+   https://c.test/ C' ||
        undefined,
      'the question to list the save'
    )
    expect(await countWins()).toBe(wins)
    expect(await chromium.evalWorker(`globalThis.focusCalls`)).toBe(0)
    expect(await chromium.tabs()).toEqual([['https://a.test/']])
    await chromium.evalIn(confirm, `document.getElementById('yes').click()`)
    await waitForTabs([['https://a.test/', 'https://c.test/']])
  },
  testTimeoutMillis
)

test(
  'sync: a window opened then closed reads as a window change in each ' +
    "backup's Diff",
  async () => {
    await allowBigOpens()
    await pick(tabs`
      https://a.test/ A
      https://b.test/ B

      https://c.test/ C
      `)
    await waitForTabs([
      ['https://a.test/', 'https://b.test/'],
      ['https://c.test/']
    ])
    await settle()
    // a new window, as Ctrl+N opens it: one new tab.
    const winID = (await chromium.evalWorker(
      `chrome.windows.create({}).then(win => win.id)`
    )) as number
    await waitForFile(text => text.split(/\n\s*\n/).length === 3)
    await settle()
    await chromium.evalWorker(`chrome.windows.remove(${winID})`)
    await waitForFile(text => text.split(/\n\s*\n/).length === 2)
    await settle()
    // one more write, so the text after the close is a backup too.
    await chromium.evalWorker(
      `chrome.tabs.create({url: 'https://d.test/', active: false})`
    )
    await waitForFile(text => text.includes('https://d.test/'))
    await waitFor(async () => {
      const cells = await diffCells()
      return (
        (cells[0] === '+0/-1 Windows, +0/-1 Tabs' &&
          cells[1] === '+1/-0 Windows, +1/-0 Tabs' &&
          cells) ||
        undefined
      )
    }, 'the window changes in the Diff column')
  },
  testTimeoutMillis
)

test(
  'sync: the Current row shows what the last write changed, and its open ' +
    'Diff follows the next, keeping its scroll',
  async () => {
    // wide enough to scroll.
    const path = 'x'.repeat(500)
    await pick('https://a.test/ A\n')
    await waitForTabs([['https://a.test/']])
    await settle()
    const current = `document.querySelector('#backups tr')`
    const list = `document.querySelector('#backup-detail-current .list')`
    // each write's own change, though the only backup of it is the next's.
    const openTab = async (url: string): Promise<void> => {
      await chromium.evalWorker(
        `chrome.tabs.create({url: '${url}', active: false})`
      )
      await waitForFile(text => text.includes(url))
      await settle()
    }
    await openTab(`https://b.test/${path}`)
    await chromium.reload(chromium.page)
    await fileStatus()
    expect(
      await chromium.evalPage(
        `(row => [row.cells[0].textContent, row.cells[3].textContent])(${current})`
      )
    ).toEqual(['Current', '+1/-0 Tabs'])
    await chromium.evalPage(
      `${current}.querySelectorAll('button')[1].click(); ${list}.scrollLeft = 300; window.scrollTo(0, 100)`
    )
    const scrolls = `[${list}.scrollLeft, window.scrollY]`
    const before = await chromium.evalPage(scrolls)
    expect(before).toEqual([300, 100])
    await openTab(`https://c.test/${path}`)
    await waitFor(
      async () =>
        (await chromium.evalPage(
          `${list}.textContent.includes('+ https://c.test/')`
        )) || undefined,
      "Current's Diff to show the new tab"
    )
    expect(await chromium.evalPage(scrolls)).toEqual(before)
  },
  testTimeoutMillis
)

/** the Backups table's Diff column, newest first, without Current's. */
async function diffCells(): Promise<string[]> {
  await chromium.reload(chromium.page)
  await fileStatus()
  return (await chromium.evalPage(
    `[...document.querySelectorAll('#backups tr.backup')].map(row => row.cells[3].textContent)`
  )) as string[]
}

/** clicks Clear Backups…, and attaches to the prompt window it opens. */
async function clickClearBackups(): Promise<string> {
  await chromium.evalPage(`document.getElementById('clear-backups').click()`)
  await waitFor(
    async () => (await chromium.hasPage('prompt.html')) || undefined,
    'the prompt window'
  )
  return await attachPrompt()
}

/**
 * picks a file and, if it asks to apply a newly loaded file, approves, for
 * tests about other things.
 */
async function pick(text: string): Promise<void> {
  await chromium.pick(text)
  // a blank file is written from the browser, and never asks.
  if (/^\s*$/.test(text)) return
  const answered = await waitFor(async () => {
    if (await chromium.hasPage('prompt.html')) {
      const confirm = await attachPrompt()
      if (!(await confirmText(confirm)).question.startsWith('Apply '))
        return 'Asked'
      await chromium.evalIn(confirm, `document.getElementById('yes').click()`)
      return 'Answered'
    }
    return (await chromium.status())?.lastSyncAt != null ? 'Synced' : undefined
  }, 'the picked file to apply or ask')
  // the window closes a moment after the click; until then, a test's next
  // attachPrompt() can attach to it instead of the prompt it waits for.
  if (answered === 'Answered')
    await waitFor(
      async () => !(await chromium.hasPage('prompt.html')) || undefined,
      'the apply prompt to close'
    )
  // the apply's tabs load and retitle a moment later, and their write
  // replaces a test's save or change landing mid-write.
  if (answered !== 'Asked') await chromium.waitForQuiet()
}

/** for tests about other things, whose files open a window or many tabs. */
async function allowBigOpens(): Promise<void> {
  await chromium.setLocal('dontAskBigApplies', true)
}

/**
 * after allowBigOpens() set up the browser: the one don't-ask setting covers
 * closes too, so a test of a close prompt turns it back off.
 */
async function askBigApplies(): Promise<void> {
  await chromium.setLocal('dontAskBigApplies', false)
}

/** the prompt window's question, yes button, diff label, and diff lines. */
async function confirmText(confirm: string): Promise<{
  question: string
  yes: string
  label: string
  lines: string[]
}> {
  return (await chromium.evalIn(
    confirm,
    `({
      question: document.getElementById('question').textContent,
      yes: document.getElementById('yes').textContent,
      label: document.querySelector('#changes h2').textContent,
      lines: [...document.querySelectorAll('#changes .line')].map(el => el.textContent)
    })`
  )) as {question: string; yes: string; label: string; lines: string[]}
}

/**
 * clicks Disable backups on a freshly rendered page, and waits for it to
 * settle.
 */
async function clickDisableBackups(): Promise<void> {
  await fileStatus()
  await chromium.evalPage(`document.getElementById('disable-backups').click()`)
  await Bun.sleep(300)
}

/** clicks View File, then the text it shows, or '' when collapsed. */
async function toggleView(): Promise<string> {
  const before = await chromium.evalPage(
    `document.getElementById('view').getAttribute('aria-expanded') === 'true'`
  )
  await chromium.evalPage(`document.getElementById('view').click()`)
  return await waitFor(async () => {
    const shown = (await chromium.evalPage(
      `(view => (view.getAttribute('aria-expanded') === 'true') === ${!before} && (view.getAttribute('aria-expanded') === 'true' ? document.getElementById('file-text').textContent : '-'))(document.getElementById('view'))`
    )) as string | false
    return shown === false || shown === ''
      ? undefined
      : shown === '-'
        ? ''
        : shown
  }, 'View File to toggle')
}

/** how many backups the options page lists, freshly rendered. */
async function backupRows(): Promise<number> {
  await fileStatus()
  return (await chromium.evalPage(
    `document.querySelectorAll('#backups tr.backup').length`
  )) as number
}

test(
  'sync: a write keeps its backup beside ones numbered from 1, and drops ' +
    'the oldest past 50',
  async () => {
    await pick('https://a.test/ A\n')
    await waitForTabs([['https://a.test/']])
    await chromium.waitForQuiet()
    // as the first versions stored them.
    await chromium.evalPage(`new Promise((resolve, reject) => {
      const req = indexedDB.open('linear-tabs')
      req.onsuccess = () => {
        const tx = req.result.transaction('backups', 'readwrite')
        const store = tx.objectStore('backups')
        store.clear()
        for (let id = 1; id <= 50; id++)
          store.add({id, savedAt: Date.now(), filename: 'linear.tabs', text: String(id)})
        tx.oncomplete = () => resolve()
        tx.onabort = () => reject(tx.error)
      }
    })`)
    const before = Date.now()
    await chromium.evalWorker(
      `chrome.tabs.create({url: 'https://b.test/', active: false})`
    )
    await waitForFile(text => text.includes('https://b.test/'))
    await chromium.waitForQuiet()
    const saved = await backups()
    expect(saved).toHaveLength(50)
    expect(saved[0]!.id).toBeGreaterThan(1)
    expect(saved.at(-1)!.id).toBeGreaterThanOrEqual(before)
    expect(await backupRows()).toBe(50)
  },
  testTimeoutMillis
)

/** the saved backups, oldest first, as the store keeps them. */
async function backupTexts(): Promise<string[]> {
  return (await backups()).map(backup => backup.text)
}

async function backups(): Promise<{id: number; text: string}[]> {
  return (await chromium.evalPage(`new Promise(resolve => {
    const req = indexedDB.open('linear-tabs')
    req.onsuccess = () => {
      const get = req.result.transaction('backups').objectStore('backups').getAll()
      get.onsuccess = () => resolve(get.result)
    }
  })`)) as {id: number; text: string}[]
}

test(
  'sync: a closed window leaves the file once Chromium seems not to be ' +
    'quitting, and a new one reaches it after the write gap',
  async () => {
    await allowBigOpens()
    await pick(tabs`
      https://a.test/ A


      https://d.test/ D
      `)
    await waitForTabs([['https://a.test/'], ['https://d.test/']])
    // past any write the pick caused, so only the hold applies.
    await Bun.sleep(minWriteGapMillis + 1_000)
    const holdMillis = await timeWrite(
      `chrome.tabs.query({}).then(tabs => chrome.windows.remove(tabs.find(tab => (tab.pendingUrl ?? tab.url) === 'https://d.test/').windowId))`,
      text => !text.includes('https://d.test/')
    )
    // right after that write, the next one waits out the write gap.
    const gapMillis = await timeWrite(
      `chrome.windows.create({url: 'https://e.test/', focused: false})`,
      text => text.includes('https://e.test/')
    )
    console.info(
      `closed window → file: ${holdMillis} ms; new window right after a ` +
        `write → file: ${gapMillis} ms`
    )
    expect(holdMillis).toBeGreaterThan(winCloseHoldMillis - 500)
    expect(holdMillis).toBeLessThan(winCloseHoldMillis + 1_500)
    expect(gapMillis).toBeGreaterThan(minWriteGapMillis - 500)
    expect(gapMillis).toBeLessThan(minWriteGapMillis + 1_500)
  },
  testTimeoutMillis
)

test(
  'sync: a new tab reaches the file while a page keeps retitling itself',
  async () => {
    // under the quiet period, so only the longest wait lets a write through.
    const retitleMillis = 400
    await chromium.servePages(
      url => new URL(url).host,
      () =>
        `<script>let i = 0; setInterval(() => (document.title = i++), ${retitleMillis})</script>`
    )
    await pick('https://a.test/ A\n')
    // in front, since Chromium slows a hidden page's timers to once a second.
    await chromium.evalWorker(
      `chrome.tabs.query({url: 'https://a.test/'}).then(([tab]) => chrome.tabs.update(tab.id, {active: true}))`
    )
    await settle()
    const millis = await timeWrite(
      `chrome.tabs.create({url: 'https://b.test/', active: false})`,
      text => text.includes('https://b.test/')
    )
    console.info(`new tab beside a retitling page → file: ${millis} ms`)
    expect(millis).toBeLessThan(maxWaitMillis + minWriteGapMillis + 1_500)
  },
  testTimeoutMillis
)

/**
 * milliseconds from running a browser change in the worker until the file shows
 * it.
 */
async function timeWrite(
  change: string,
  done: (text: string) => boolean
): Promise<number> {
  const startedAt = performance.now()
  await chromium.evalWorker(change)
  await waitForFile(done)
  return Math.round(performance.now() - startedAt)
}
