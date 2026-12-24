// what reaches the file, and what doesn't, in one headless Chromium that every
// test shares. each test starts by syncing its own file.
import {afterAll, beforeAll, expect, test} from 'bun:test'
import {debounceMillis, minWriteGapMillis} from '../../worker/throttle.ts'
import {tabs} from '../examples.ts'
import {Chromium, waitFor} from './chromium.ts'

/**
 * a file in short: `a G:b | pin:c` is a tab, one in group G, and a pinned one
 * in a second window. each tab is `https://<name>.test/`, titled its name in
 * capitals.
 */
type Strip = string

/** a browser change, as code run on the options page, not in the worker. */
type Change = {name: string; run: string; want: Strip}

/** a page served here, by path. */
type Page = {status: number; headers: {[name: string]: string}; body: string}

const testTimeoutMillis: number = 60_000
/** past the quiet time and the gap between writes, so any write is done. */
const settleMillis: number = debounceMillis + minWriteGapMillis + 500

/** a file that's always there. */
const licenseURL: string = new URL('../../../license.text', import.meta.url)
  .href

/** code testing for a window Linear Tabs ignores, but for the options page's. */
const isOther: string = `win => (win.incognito || win.type !== 'normal') && !win.tabs?.some(tab => tab.url.endsWith('/opts.html'))`

/** in the URLs and titles of the windows Linear Tabs ignores. */
const ignoredMarker: RegExp = /secret|devtools:/i

const start: Strip = 'a G:b G:c d | w'
const written: readonly Readonly<Change>[] = [
  {
    name: 'a move',
    run: `chrome.tabs.move(id('a'), {index: 3})`,
    want: 'G:b G:c d a | w'
  },
  {
    name: 'a pin',
    run: `chrome.tabs.update(id('d'), {pinned: true})`,
    want: 'pin:d a G:b G:c | w'
  },
  {
    name: 'a navigation',
    run: `chrome.tabs.update(id('a'), {url: 'https://n.test/'})`,
    want: 'n G:b G:c d | w'
  },
  {
    name: 'an ungroup',
    run: `chrome.tabs.ungroup(id('c'))`,
    want: 'a G:b c d | w'
  },
  {
    name: 'a group move',
    run: `chrome.tabGroups.move(tab('b').groupId, {index: 0})`,
    want: 'G:b G:c a d | w'
  },
  {
    name: 'a drag to another window',
    run: `chrome.tabs.move(id('d'), {windowId: tab('w').windowId, index: 0})`,
    want: 'a G:b G:c | d w'
  }
]

const pages: {readonly [path: string]: Readonly<Page>} = {
  '/404': {
    status: 404,
    headers: {'Content-Type': 'text/html'},
    body: '<title>Lost</title>'
  },
  '/download': {
    status: 200,
    headers: {'Content-Disposition': 'attachment; filename="a.bin"'},
    body: 'x'
  }
}
const server: Bun.Server<undefined> = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch(req) {
    const page = pages[new URL(req.url).pathname]
    return new Response(page?.body, {
      status: page?.status ?? 404,
      headers: page?.headers ?? {}
    })
  }
})

let chromium: Chromium
beforeAll(async () => {
  chromium = await Chromium.launch()
  // only `.test` pages, so those on the server, and unknown hosts, are real.
  await chromium.servePages(
    url => new URL(url).host.replace('.test', '').toUpperCase(),
    undefined,
    ['https://*.test/*']
  )
  await chromium.setLocal('dontAskBigApplies', true)
  await chromium.pick('https://a.test/ A\n')
  await approve()
}, testTimeoutMillis)
afterAll(async () => {
  await chromium[Symbol.asyncDispose]()
  await server.stop(true)
})

for (const {name, run, want} of written)
  test(
    `changes: ${name} alone reaches the file`,
    async () => {
      await sync(start)
      await change(run)
      await waitForFile(toFile(want))
    },
    testTimeoutMillis
  )

for (const [name, props] of [
  ['collapsing', '{collapsed: true}'],
  ['recoloring', `{color: group.color === 'red' ? 'blue' : 'red'}`]
] as const)
  test(
    `changes: ${name} a group writes nothing`,
    async () => {
      await sync(start)
      const savedAt = await fileSavedAt()
      await change(
        `chrome.tabGroups.get(tab('b').groupId).then(group => chrome.tabGroups.update(group.id, ${props}))`
      )
      await Bun.sleep(settleMillis)
      expect(await fileSavedAt()).toBe(savedAt)
      expect(await chromium.readFile()).toBe(toFile(start))
    },
    testTimeoutMillis
  )

test(
  'changes: a change on each side keeps both',
  async () => {
    await sync('a b')
    await changeBoth(
      `chrome.tabs.create({windowId: tab('a').windowId, url: 'https://c.test/', active: false})`,
      tabs`
        https://a.test/ A
          note
        https://b.test/ B
        `
    )
    await waitForFile(
      tabs`
        https://a.test/ A
          note
        https://b.test/ B
        https://c.test/ C
        `
    )
    expect(await strip()).toBe('a b c')
  },
  testTimeoutMillis
)

test(
  "changes: a tab opened just before an edit fails stays open once it's resolved",
  async () => {
    await sync('a b')
    await changeBoth(
      `chrome.tabs.create({windowId: tab('a').windowId, url: 'https://c.test/', active: false})`,
      `${toFile('a b')}javascript:void(0)\n`
    )
    await waitFor(
      async () =>
        (await chromium.status())?.problems[0]?.type === 'Failure' || undefined,
      'the refused tab'
    )
    await save(toFile('a b'))
    await waitForFile(toFile('a b c'))
    expect(await strip()).toBe('a b c')
  },
  testTimeoutMillis
)

test(
  'changes: the file wins a conflict, and a backup keeps the browser side',
  async () => {
    await sync('a b')
    await changeBoth(
      `chrome.tabs.update(id('b'), {url: 'https://browser.test/'})`,
      toFile('a file')
    )
    await waitForStrip('a file')
    await waitForFile(toFile('a file'))
    expect(await backups()).toContain(toFile('a browser'))
  },
  testTimeoutMillis
)

for (const [url, want] of [
  // Chromium adds the slash.
  ['chrome://settings', 'chrome://settings/ Settings'],
  ['data:text/html,<title>t</title>', 'data:text/html,<title>t</title> t'],
  ['view-source:https://v.test/', 'view-source:https://v.test/'],
  [licenseURL, licenseURL],
  [`${server.url.origin}/404`, `${server.url.origin}/404 Lost`],
  ['https://unknown.invalid/', 'https://unknown.invalid/']
] as const)
  test(
    `odd URLs: ${url === licenseURL ? 'file:' : url.replace(server.url.origin, '')} opens once and holds still`,
    async () => {
      // off until someone turns it on, as in a store install.
      if (url === licenseURL) await chromium.allowFileURLs()
      const text = `${toFile('a')}${want}\n  note\n`
      await save(`${toFile('a')}${url}\n  note\n`)
      await waitForFile(text)
      await expectStill(text, 2)
      // the browser changes elsewhere, and the line stays.
      await change(
        `chrome.tabs.create({windowId: tab('a').windowId, url: 'https://z.test/', active: false})`
      )
      await waitForFile(text + toFile('z'))
      expect((await chromium.tabs()).flat()).toHaveLength(3)
    },
    testTimeoutMillis
  )

test(
  'odd URLs: javascript: opens nothing and gives one error',
  async () => {
    const text = `${toFile('a')}javascript:void(0)\n  note\n`
    await save(text)
    await waitFor(
      async () => (await chromium.status())?.problems.length === 1 || undefined,
      'the error'
    )
    await expectStill(text, 1)
    expect((await chromium.status())?.problems).toMatchObject([
      {type: 'Failure'}
    ])
  },
  testTimeoutMillis
)

// Chromium hands these to another program and closes the tab, so the line goes
// with it.
for (const url of ['mailto:a@example.com', `${server.url.origin}/download`])
  test(
    `odd URLs: ${url.replace(server.url.origin, '')} leaves no tab or line`,
    async () => {
      await sync('a')
      await save(`${toFile('a')}${url}\n`)
      await waitFor(
        async () => (await backups()).at(-1)?.includes(url) || undefined,
        'the line to go'
      )
      await waitForFile(toFile('a'))
      await expectStill(toFile('a'), 1)
    },
    testTimeoutMillis
  )

test(
  'odd URLs: tel: opens once and holds still',
  async () => {
    const text = `${toFile('a')}tel:+15550100\n  note\n`
    await save(text)
    await Bun.sleep(settleMillis)
    await expectStill(text, 2)
    await change(
      `chrome.tabs.create({windowId: tab('a').windowId, url: 'https://z.test/', active: false})`
    )
    await waitForFile(text + toFile('z'))
  },
  testTimeoutMillis
)

test(
  'windows: a private window, popup, and DevTools never reach the file',
  async () => {
    await chromium.allowPrivate()
    // the reload leaves the old options window open on a new tab page.
    await closeOtherWins()
    await sync('a b')
    const savedAt = await fileSavedAt()
    try {
      await change(
        `chrome.windows.create({incognito: true, url: 'https://private.test/'})`
      )
      await change(
        `chrome.windows.create({type: 'popup', url: 'https://popup.test/'})`
      )
      await chromium.openDevTools('https://a.test/')
      await waitForOtherWins(['devtools', 'popup', 'private normal'])
      // a tab changing in each window Linear Tabs could take for its own.
      await chromium.evalPage(`(async () => {
        for (const tab of await chrome.tabs.query({}))
          if (/private|popup/.test(tab.url)) await chrome.tabs.update(tab.id, {url: tab.url + 'next'})
      })()`)
      await Bun.sleep(settleMillis)
      expect(await fileSavedAt()).toBe(savedAt)
      // a change to its own window writes only that window.
      await change(`chrome.tabs.move(id('a'), {index: 1})`)
      await waitForFile(toFile('b a'))
    } finally {
      // left open, they'd fail the tests after this too.
      await closeOtherWins()
    }
    await Bun.sleep(settleMillis)
    expect(await chromium.readFile()).toBe(toFile('b a'))
  },
  testTimeoutMillis
)

test(
  'windows: nothing of a private window, popup, or DevTools is stored, and ' +
    'an update clears what an older version stored',
  async () => {
    await chromium.allowPrivate()
    await closeOtherWins()
    await sync('a b')
    try {
      await change(
        `chrome.windows.create({incognito: true, url: ['https://secret.test/', 'https://secret.test/grouped']}).then(async win => {
          const groupId = await chrome.tabs.group({tabIds: win.tabs[1].id, createProperties: {windowId: win.id}})
          await chrome.tabGroups.update(groupId, {title: 'secret group'})
        })`
      )
      await change(
        `chrome.windows.create({type: 'popup', url: 'https://secret-popup.test/'})`
      )
      await chromium.openDevTools('https://a.test/')
      await waitForOtherWins(['devtools', 'popup', 'private normal'])
      await chromium.evalPage(`(async () => {
        for (const tab of await chrome.tabs.query({}))
          if (/secret/.test(tab.url)) await chrome.tabs.update(tab.id, {url: tab.url + 'next'})
      })()`)
      await Bun.sleep(settleMillis)
      // before a sync, which would replace the tabs stored.
      expect(await stored()).not.toMatch(ignoredMarker)
      await change(`chrome.tabs.move(id('a'), {index: 1})`)
      await waitForFile(toFile('b a'))
      expect(await stored()).not.toMatch(ignoredMarker)
    } finally {
      await closeOtherWins()
    }
    await Bun.sleep(settleMillis)
    expect(await stored()).not.toMatch(ignoredMarker)
    // as 0.1.6 did.
    await chromium.evalPage(`new Promise(resolve => {
      const req = indexedDB.open('linear-tabs')
      req.onsuccess = () => {
        const tx = req.result.transaction('session', 'readwrite')
        tx.objectStore('session').put(new Map([[1, 'https://secret.test/']]), 'urlsByTabID')
        tx.oncomplete = () => resolve()
      }
    })`)
    expect(await stored()).toMatch(ignoredMarker)
    await chromium.reloadExtension()
    await waitFor(
      async () => !ignoredMarker.test(await stored()) || undefined,
      'the old tabs to go'
    )
    await chromium.waitForQuiet()
    expect(await stored()).toContain('https://a.test/')
  },
  testTimeoutMillis
)

test(
  'stops: a worker stopped as an edit starts to apply finishes it once',
  async () => {
    await sync('a b')
    // holds the first tab the edit opens.
    await chromium.evalWorker(
      `chrome.tabs.create = () => new Promise(() => { globalThis.held = true }), undefined`
    )
    await save(toFile('a c d'))
    await waitFor(
      async () =>
        ((await chromium.evalWorker('globalThis.held')) as boolean) ||
        undefined,
      'the edit to start'
    )
    await chromium.stopWorker()
    // wakes the next one.
    await chromium.sendMsg({type: 'Status'})
    await chromium.reattachWorker()
    await waitForStrip('a c d')
    await waitForFile(toFile('a c d'))
    await Bun.sleep(settleMillis)
    expect(await strip()).toBe('a c d')
  },
  testTimeoutMillis
)

test(
  'stops: a reload with a question open asks it again, and keeps the file',
  async () => {
    const names = Array.from({length: 12}, (_, i) => `t${i}`).join(' ')
    await sync(names)
    await chromium.setLocal('dontAskBigApplies', false)
    await save(toFile('t0'))
    await chromium.attach('prompt.html')
    await chromium.reloadExtension()
    await approve()
    await waitForStrip('t0')
    expect(await chromium.readFile()).toBe(toFile('t0'))
    expect((await chromium.status())?.filename).toBe(chromium.filename)
    await chromium.setLocal('dontAskBigApplies', true)
  },
  testTimeoutMillis
)

// last, since it unlinks the file.
test(
  "stops: clearing the extension's data unlinks the file and changes " +
    'nothing, and picking it again syncs',
  async () => {
    await sync('a b')
    await chromium.clearData()
    await change(
      `chrome.tabs.create({windowId: tab('a').windowId, url: 'https://c.test/', active: false})`
    )
    await Bun.sleep(settleMillis)
    expect(await chromium.readFile()).toBe(toFile('a b'))
    expect(await strip()).toBe('a b c')
    await chromium.reload(chromium.page)
    expect(
      await chromium.evalPage(`document.getElementById('file').textContent`)
    ).toBe('No file picked. Open or create a .tabs file to sync.')
    await chromium.pick(toFile('a b'))
    await approve()
    await waitForStrip('a b')
    await change(`chrome.tabs.move(id('a'), {index: 1})`)
    await waitForFile(toFile('b a'))
  },
  testTimeoutMillis
)

/** file text for a strip. */
function toFile(strip: Strip): string {
  return strip
    .split(' | ')
    .map(win => {
      const lines: string[] = []
      let at: string | undefined
      for (const item of win.split(' ')) {
        const [name, group] = item.split(':').toReversed()
        if (group && group !== at) lines.push(group)
        at = group
        lines.push(
          `${group ? '  ' : ''}https://${name}.test/ ${name!.toUpperCase()}`
        )
      }
      return `${lines.join('\n')}\n`
    })
    .join('\n')
}

/** the normal windows as a strip, groups left out. */
async function strip(): Promise<Strip> {
  return (await chromium.tabs())
    .map(win =>
      win.map(tab => /(\w+)\.test\/$/.exec(tab)?.[1] ?? tab).join(' ')
    )
    .join(' | ')
}

async function waitForStrip(want: Strip): Promise<void> {
  await waitFor(
    async () => (await strip()) === want || undefined,
    `the tabs ${want}`
  )
}

/** the open windows Linear Tabs ignores, but for the options page's. */
async function otherWins(): Promise<string[]> {
  return (await chromium.evalPage(`(async () => {
    const wins = await chrome.windows.getAll({populate: true, windowTypes: ['normal', 'popup', 'app', 'devtools']})
    return wins.filter(${isOther}).map(win => (win.incognito ? 'private ' : '') + win.type).sort()
  })()`)) as string[]
}

async function waitForOtherWins(want: readonly string[]): Promise<void> {
  try {
    await waitFor(
      async () => Bun.deepEquals(await otherWins(), want) || undefined,
      'the windows'
    )
  } catch {
    // shows which is missing, or what an extra one is.
    const wins = `chrome.windows.getAll({populate: true}).then(wins => wins.map(win => [win.type, ...win.tabs.map(tab => tab.url)].join(' ')))`
    console.error(await chromium.evalPage(wins))
    expect(await otherWins()).toEqual([...want])
  }
}

async function closeOtherWins(): Promise<void> {
  await chromium.closeDevTools()
  await chromium.evalPage(`(async () => {
    const wins = await chrome.windows.getAll({populate: true, windowTypes: ['normal', 'popup', 'app']})
    for (const win of wins.filter(${isOther})) await chrome.windows.remove(win.id)
  })()`)
  await waitForOtherWins([])
}

/** saves the strip as the file and waits for the browser to match. */
async function sync(want: Strip): Promise<void> {
  await save(toFile(want))
  await waitForStrip(want.replaceAll(/\w+:/g, ''))
  await chromium.waitForQuiet()
}

/** an editor's save, read as Chromium regains focus. */
async function save(text: string): Promise<void> {
  await chromium.waitForQuiet()
  await chromium.writeFile(text)
  await chromium.resume()
}

/** runs a change with `tab()` and `id()` finding a tab by name. */
async function change(run: string): Promise<void> {
  await chromium.evalPage(`(async () => {
    const tabs = await chrome.tabs.query({windowType: 'normal'})
    const tab = name => tabs.find(tab => tab.url === 'https://' + name + '.test/')
    const id = name => tab(name).id
    await ${run}
  })()`)
}

/**
 * a browser change, then a save, with no sync between: the file has a parse
 * error meanwhile, which pauses syncing, so this never races a write.
 */
async function changeBoth(run: string, text: string): Promise<void> {
  await save('oops\n')
  await waitFor(
    async () => (await chromium.status())?.problems.length || undefined,
    'the parse error'
  )
  await change(run)
  await Bun.sleep(settleMillis)
  await chromium.writeFile(text)
  await chromium.resume()
}

async function waitForFile(want: string): Promise<void> {
  try {
    await waitFor(
      async () => (await chromium.readFile()) === want || undefined,
      'the file'
    )
  } catch {
    // shows a diff.
    expect(await chromium.readFile()).toBe(want)
  }
}

/** another sync opens, closes, and writes nothing. */
async function expectStill(text: string, tabs: number): Promise<void> {
  await Bun.sleep(settleMillis)
  const ids = await tabIDs()
  expect(ids).toHaveLength(tabs)
  await chromium.resume()
  await Bun.sleep(settleMillis)
  expect(await tabIDs()).toStrictEqual(ids)
  expect(await chromium.readFile()).toBe(text)
}

async function tabIDs(): Promise<number[]> {
  return (await chromium.evalPage(
    `chrome.tabs.query({windowType: 'normal'}).then(tabs => tabs.map(tab => tab.id))`
  )) as number[]
}

async function fileSavedAt(): Promise<number> {
  return (await chromium.evalPage(
    `navigator.storage.getDirectory().then(async root => (await (await root.getFileHandle('${chromium.filename}')).getFile()).lastModified)`
  )) as number
}

/** everything in the extension's database, as text. */
async function stored(): Promise<string> {
  return (await chromium.evalPage(`new Promise(resolve => {
    const req = indexedDB.open('linear-tabs')
    req.onsuccess = async () => {
      const {result: db} = req
      const names = [...db.objectStoreNames]
      const tx = db.transaction(names)
      const vals = await Promise.all(names.map(name => new Promise(resolve => {
        const get = tx.objectStore(name).getAll()
        get.onsuccess = () => resolve(get.result)
      })))
      resolve(JSON.stringify(vals, (_, val) => val instanceof Map ? [...val] : val))
    }
  })`)) as string
}

/** the saved backups' texts, oldest first. */
async function backups(): Promise<string[]> {
  return (await chromium.evalPage(`new Promise(resolve => {
    const req = indexedDB.open('linear-tabs')
    req.onsuccess = () => {
      const get = req.result.transaction('backups').objectStore('backups').getAll()
      get.onsuccess = () => resolve(get.result.map(backup => backup.text))
    }
  })`)) as string[]
}

/** approves the prompt window's question. */
async function approve(): Promise<void> {
  const prompt = await chromium.attach('prompt.html')
  await waitFor(
    async () =>
      ((await chromium.evalIn(
        prompt,
        `(el => !el.disabled && (el.click(), true))(document.getElementById('yes'))`
      )) as boolean) || undefined,
    'the prompt'
  )
  await waitFor(
    async () => !(await chromium.hasPage('prompt.html')) || undefined,
    'the prompt to close'
  )
}
