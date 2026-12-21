// file ↔ browser sync in a real headless Chromium, one fresh browser per test.
import {afterEach, beforeEach, expect, test} from 'bun:test'
import {debounceMillis, minWriteGapMillis} from '../../core/schedule.ts'
import {isNewTab} from '../../core/url.ts'
import type {FocusReport} from '../focus-report.ts'
import {focusReports} from '../focus-report.ts'
import {Chromium, waitFor} from './chromium.ts'

// a write waits up to 1 s after the last one (readme: File Access).
// headless Chromium reports focus only as a window opens, and always calls a
// window focused, so chromium.focus() fakes both, and
// chromium.focusUnreported() only what the worker polls.
const writeTimeoutMillis: number = 15_000
const testTimeoutMillis: number = 60_000

let chromium: Chromium
beforeEach(async () => {
  chromium = await Chromium.launch()
})
afterEach(async () => {
  await chromium[Symbol.asyncDispose]()
})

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
    const text =
      'pin\n  https://p.test/ P\nhttps://a.test/ A\n  a comment\nwork\n' +
      '  https://b.test/ B\n  https://c.test/ C\n\n\nhttps://d.test/ D\n'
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
    // titles become the browser's; the rest stays as written.
    expect(await waitForFile(text => !text.includes(' P\n'))).toEqual([
      'pin',
      '  https://p.test/',
      'https://a.test/',
      '  a',
      'work',
      '  https://b.test/',
      '  https://c.test/',
      'https://d.test/'
    ])
    expect(await chromium.readFile()).toInclude('\n\n\nhttps://d.test/')
  },
  testTimeoutMillis
)

test(
  'sync: browser changes are written to the file',
  async () => {
    await pick('work\n  https://a.test/ A\nhttps://b.test/ B\n')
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
        'https://a.test/ A\nfood\n  https://example.test/\n'
      )
      await editor.returnToChromium()
      await waitForTabs([['https://a.test/', '[food] https://example.test/']])
      // the editor reloads the file once Linear Tabs writes the new tab's
      // title.
      await settle()
      // 4-6.
      await editor.focus()
      await chromium.writeFile(
        'https://a.test/ A\nfood\n  https://example.test/\n' +
          '  https://example.test/\n'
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
    await chromium.writeFile('https://a.test/ A\nhttps://b.test/ B\n')
    expect(await waitForTabs([['https://a.test/', 'https://b.test/']])).toBe(
      true
    )
  },
  testTimeoutMillis
)

test(
  'sync: a parse error pauses syncing until the file is fixed',
  async () => {
    await pick('https://a.test/ A\nhttps://b.test/ B\n')
    await waitForTabs([['https://a.test/', 'https://b.test/']])
    // three spaces: an uneven indent, error E3.
    await chromium.writeFile('https://a.test/ A\nwork\n   https://c.test/ C\n')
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
    await chromium.writeFile('https://a.test/ A\nhttps://c.test/ C\n')
    await chromium.resume()
    await waitForTabs([['https://a.test/', 'https://c.test/']])
    expect((await chromium.status())?.problems).toEqual([])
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
    await chromium.writeFile(`${urls[0]} T\n`)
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
    await chromium.writeFile(`${urls[0]} T\n`)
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
    await pick('pin\n  about:blank\n')
    await waitForTabs([['pin newtab']])
    await settle()
    expect(await chromium.readFile()).toBe('pin\n  about:blank\n')
  },
  testTimeoutMillis
)

test(
  'sync: new tab lines reuse a blank tab, open the rest with no URL, and ' +
    'then sit still',
  async () => {
    const [blankID] = (await tabIDs()) as number[]
    await pick('https://a.test/ A\nchrome://newtab/\nchrome://newtab/\n')
    await waitForTabs([['https://a.test/', 'newtab', 'newtab']])
    expect(await tabIDs()).toContain(blankID)
    // titles arrive after the first write.
    await waitForFile(text => text.includes(' a.test\n'))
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

/** each file line's indent and first word, since headless titles vary. */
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

/** past the debounce and a write, so a churn would show. */
async function settle(): Promise<void> {
  await Bun.sleep(1500)
}

test(
  'sync: View File shows the file as it is now, and is disabled without a file',
  async () => {
    expect(await viewButton()).toEqual({
      disabled: true,
      tip: 'Open or create a file first.'
    })
    // disabled, so a click leaves it closed.
    await chromium.evalPage(`document.getElementById('view').click()`)
    await Bun.sleep(100)
    expect(
      await chromium.evalPage(
        `document.getElementById('view').getAttribute('aria-expanded') === 'true'`
      )
    ).toBe(false)
    await pick('https://a.test/ A\n')
    await waitForTabs([['https://a.test/']])
    expect((await viewButton()).disabled).toBe(false)
    // away in the editor, so no poll syncs the file, which would rewrite it.
    await chromium.focusUnreported(-1)
    // shown even with parse errors, read fresh rather than from the last sync.
    const broken = 'https://a.test/ A\nlater\n'
    await chromium.writeFile(broken)
    expect(await toggleView()).toBe(broken)
    // the next click collapses it; opening again reads the file again.
    expect(await toggleView()).toBe('')
    await chromium.writeFile('https://a.test/ A\n')
    expect(await toggleView()).toBe('https://a.test/ A\n')
  },
  testTimeoutMillis
)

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
      // a reused window's heading is the browser's, whose titles headless sets
      // to the host.
      lines: [
        '  Window - t0.test',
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
  'sync: an edit opening a window asks, and one that also closes many ' +
    'asks once for both',
  async () => {
    const urls = Array.from({length: 12}, (_, i) => `https://t${i}.test/`)
    await allowBigOpens()
    await pick(urls.map(url => `${url} T\n`).join(''))
    await waitForTabs([urls])
    await waitForTitles()
    await chromium.setLocal('dontAskBigApplies', false)
    await chromium.writeFile('https://t0.test/ T\n\nhttps://w.test/ W\n')
    await chromium.resume()
    const confirm = await attachPrompt()
    expect(await confirmText(confirm)).toEqual({
      question: 'Close 11 tabs and open 1 window and 1 tab?',
      yes: 'Apply',
      // closing tabs carry the browser's titles, which headless sets to the
      // host. a window's heading is named for its active tab, the last one
      // opened.
      label: 'Changes · Closes 11 tabs · Opens 1 window, 1 tab',
      // context lines are the file's; closing ones, the browser's.
      lines: [
        '  Window - t11.test',
        '    https://t0.test/ T',
        ...urls.slice(1).map(url => `-   ${url} ${new URL(url).host}`),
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
        '-   about:blank about:blank',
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
  'sync: closing the prompt window by its X unsyncs the file, so it ' +
    'never reopens',
  async () => {
    const urls = Array.from({length: 12}, (_, i) => `https://t${i}.test/`)
    await allowBigOpens()
    await pick(urls.map(url => `${url} T\n`).join(''))
    await waitForTabs([urls])
    await askBigApplies()
    await chromium.writeFile(`${urls[0]} T\n`)
    await chromium.resume()
    await attachPrompt()
    await chromium.evalWorker(
      `chrome.tabs.query({url: chrome.runtime.getURL('prompt.html')}).then(tabs => chrome.windows.remove(tabs[0].windowId))`
    )
    await waitFor(
      async () => !(await chromium.hasPage('prompt.html')) || undefined,
      'the prompt window to close'
    )
    // later reads and edits, as on focus, find no file to ask about.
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
    await chromium.writeFile(`${urls[0]} T\n`)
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
    await chromium.writeFile(`${urls[0]} T\n`)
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
    await pick('https://a.test/ A\n\nhttps://b.test/ B\n')
    await waitForTabs([['https://a.test/'], ['https://b.test/']])
    await waitForTitles()
    await askBigApplies()
    await chromium.writeFile('https://a.test/ A\n')
    await chromium.resume()
    const confirm = await attachPrompt()
    expect(await confirmText(confirm)).toEqual({
      question: 'Close 1 window and 1 tab?',
      yes: 'Apply',
      label: 'Changes · Closes 1 window, 1 tab',
      lines: ['- Window - b.test', '-   https://b.test/ b.test']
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
    // picking rewrote it with the browser's title, which headless leaves out.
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
  'sync: a backup View and Diff expand under its row, and Diff marks ' +
    'what changed since the backup before',
  async () => {
    await pick('https://a.test/ A\n')
    await waitForTabs([['https://a.test/']])
    await chromium.evalWorker(
      `chrome.tabs.create({url: 'https://b.test/', active: false})`
    )
    await waitForFile(text => text.includes('https://b.test/'))
    await chromium.evalWorker(
      `chrome.tabs.query({url: 'https://a.test/*'}).then(([tab]) => chrome.tabs.remove(tab.id))`
    )
    await waitForFile(text => !text.includes('https://a.test/'))
    await waitFor(
      async () => (await backupRows()) >= 2 || undefined,
      'two backups'
    )
    const rows = (): Promise<unknown> =>
      chromium.evalPage(
        `[...document.querySelectorAll('#backups tr')].map(row => row.classList.contains('backup-detail') ? [row.cells[0].colSpan, row.cells[0].textContent] : [...row.querySelectorAll('button')].map(button => button.textContent + (button.disabled ? ' (disabled)' : '') + (button.getAttribute('aria-expanded') === 'true' ? ' (open)' : '')).join(' '))`
      )
    const click = (row: number, button: number): Promise<unknown> =>
      chromium.evalPage(
        `document.querySelectorAll('#backups tr.backup')[${row}].querySelectorAll('button')[${button}].click()`
      )
    // newest first, as stored; titles fill in as tabs load, so they vary.
    const texts = (
      (await chromium.evalPage(
        `[...document.querySelectorAll('#backups tr.backup')].map(row => row.cells[2].textContent)`
      )) as string[]
    ).length
    expect(texts).toBeGreaterThanOrEqual(2)
    const states = await rows()
    // only the oldest has no backup before it to compare with.
    expect(states).toEqual([
      ...Array.from({length: texts - 1}, () => 'View Diff Restore…'),
      'View Diff (disabled) Restore…'
    ])
    // the newest was saved before the removal, so it's the first to hold
    // b.test.
    await click(0, 1)
    const diffLines = (await chromium.evalPage(
      `[...document.querySelectorAll('#backups .backup-detail .line')].map(el => el.className + ' | ' + el.textContent)`
    )) as string[]
    expect(
      diffLines.some(line =>
        line.startsWith('line line open | + https://b.test/')
      )
    ).toBe(true)
    expect(
      diffLines.every(line =>
        /^line (line|gap) (open \| \+|close \| -|context \| {2})/.test(line)
      )
    ).toBe(true)
    // View replaces the Diff under the same row; another row's View opens
    // beside it.
    await click(0, 0)
    await click(1, 0)
    const opened = (await rows()) as unknown[]
    expect(opened.length).toBe(texts + 2)
    expect(opened[0]).toBe('View (open) Diff Restore…')
    expect(opened[1]).toEqual([5, expect.stringContaining('https://b.test/')])
    expect(opened[2]).toMatch(/^View \(open\) Diff/)
    expect(opened[3]).toEqual([5, expect.stringContaining('https://a.test/')])
    await click(0, 0) // a second click collapses it.
    expect(((await rows()) as unknown[]).slice(0, 2)).toEqual([
      'View Diff Restore…',
      opened[2]
    ])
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
    await waitForFile(text => text.includes('https://b.test/'))
    await settle()
    const written = await chromium.readFile()
    await waitFor(async () => (await backupRows()) > 0 || undefined, 'a backup')
    // the newest backup is the text before b.test was written.
    const restore = (): Promise<unknown> =>
      chromium.evalPage(
        `document.querySelector('#backups tr.backup').querySelectorAll('button')[2].click()`
      )
    await restore()
    let confirm = await attachPrompt()
    const asked = await confirmText(confirm)
    expect(asked.question).toStartWith('Restore the backup from ')
    expect(asked.yes).toBe('Apply')
    expect(asked.label).toBe('Changes · Closes 1 tab')
    expect(asked.lines.at(-1)).toBe('-   https://b.test/ b.test')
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
    // the newest backup is the file before the browser rewrote it, with the
    // URL.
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
    const off = {checked: true, listed: saved, disabled: true}
    expect(await backupsPage()).toEqual(off)
    // survives a reload, still listed.
    await chromium.reload(chromium.page)
    expect(await backupsPage()).toEqual(off)
    await chromium.evalWorker(
      `chrome.tabs.create({url: 'https://c.test/', active: false})`
    )
    await waitForFile(text => text.includes('https://c.test/'))
    await settle()
    expect(await backupRows()).toBe(saved)
    await clickDisableBackups()
    expect((await backupsPage()).checked).toBe(false)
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
  'sync: Clear Backups… is disabled with none, and asks in the prompt ' +
    'window; Cancel keeps them, and Delete removes them all',
  async () => {
    await fileStatus()
    expect(await clearButton()).toEqual({
      disabled: true,
      title: 'No backups to clear.'
    })
    await pick('https://a.test/ A\n')
    await waitForTabs([['https://a.test/']])
    await chromium.evalWorker(
      `chrome.tabs.create({url: 'https://b.test/', active: false})`
    )
    await waitForFile(text => text.includes('https://b.test/'))
    const saved = await backupRows()
    expect(saved).toBeGreaterThan(0)
    expect((await clearButton()).disabled).toBe(false)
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
    expect(await backupsPage()).toEqual({
      checked: false,
      listed: saved,
      disabled: false
    })
    expect((await chromium.status())?.filename).toBe('linear.tabs')
    await chromium.evalIn(
      await clickClearBackups(),
      `document.getElementById('yes').click()`
    )
    await waitFor(
      async () => (await backupsPage()).listed === 0 || undefined,
      'the backups to be deleted'
    )
    expect(await backupsPage()).toEqual({
      checked: false,
      listed: 0,
      disabled: false
    })
    expect(
      await chromium.evalPage(`!document.getElementById('no-backups').hidden`)
    ).toBe(true)
    expect((await clearButton()).disabled).toBe(true)
  },
  testTimeoutMillis
)

test(
  'sync: a window opened then closed reads as a window change in each ' +
    "backup's Diff",
  async () => {
    await allowBigOpens()
    await pick('https://a.test/ A\nhttps://b.test/ B\n\nhttps://c.test/ C\n')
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

/** the Backups table's Diff column, newest first. */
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

/** Clear Backups… as shown now. */
async function clearButton(): Promise<{disabled: boolean; title: string}> {
  return (await chromium.evalPage(`(() => {
    const button = document.getElementById('clear-backups')
    return {disabled: button.disabled, title: button.title}
  })()`)) as {disabled: boolean; title: string}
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

/** the Backups part of the options page, as shown now. */
async function backupsPage(): Promise<{
  checked: boolean
  listed: number
  disabled: boolean
}> {
  return (await chromium.evalPage(`({
    checked: document.getElementById('disable-backups').checked,
    listed: document.getElementById('backups-table').hidden ? 0 : document.getElementById('backups').rows.length,
    disabled: !document.getElementById('backups-disabled').hidden
  })`)) as {
    checked: boolean
    listed: number
    disabled: boolean
  }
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

/** View File's state and tip, freshly rendered. */
async function viewButton(): Promise<{disabled: boolean; tip: string}> {
  await fileStatus()
  return (await chromium.evalPage(
    `(button => ({disabled: button.disabled, tip: document.getElementById('view-tip').textContent}))(document.getElementById('view'))`
  )) as {disabled: boolean; tip: string}
}

/** how many backups the options page lists, freshly rendered. */
async function backupRows(): Promise<number> {
  await fileStatus()
  return (await chromium.evalPage(
    `document.querySelectorAll('#backups tr.backup').length`
  )) as number
}

test(
  'sync: a closed window reaches the file after the quiet period, or the ' +
    'write gap',
  async () => {
    await allowBigOpens()
    await pick('https://a.test/ A\n\n\nhttps://d.test/ D\n')
    await waitForTabs([['https://a.test/'], ['https://d.test/']])
    // past any write the pick caused, so only the quiet period applies.
    await Bun.sleep(minWriteGapMillis + 1_000)
    const quietMillis = await timeWrite(
      `chrome.tabs.query({}).then(tabs => chrome.windows.remove(tabs.find(tab => (tab.pendingUrl ?? tab.url) === 'https://d.test/').windowId))`,
      text => !text.includes('https://d.test/')
    )
    // right after that write, the next one waits out the write gap.
    const gapMillis = await timeWrite(
      `chrome.windows.create({url: 'https://e.test/', focused: false})`,
      text => text.includes('https://e.test/')
    )
    console.info(
      `closed window → file: ${quietMillis} ms; new window right after a ` +
        `write → file: ${gapMillis} ms`
    )
    expect(quietMillis).toBeLessThan(debounceMillis + 1_500)
    expect(gapMillis).toBeGreaterThan(minWriteGapMillis - 500)
    expect(gapMillis).toBeLessThan(minWriteGapMillis + 1_500)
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
