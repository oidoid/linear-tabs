// how Chromium treats tabs moved and grouped at a group's edges, checked
// against the fake browser that the unit tests trust to behave the same.
import {afterAll, beforeAll, expect, test} from 'bun:test'
import {isNewTab} from '../../core/url.ts'
import {tabs} from '../examples.ts'
import {FakeBrowser} from '../fake-browser.ts'
import {Chromium} from './chromium.ts'

/** a tab by letter, or the group G. */
type Op =
  | {type: 'Move'; tab: string; index: number}
  | {type: 'MoveToNewWindow'; tab: string}
  | {type: 'Join'; tabs: string[]}
  | {type: 'NewGroup'; tabs: string[]}
  | {type: 'MoveGroup'; index: number}
  | {type: 'Pin'; tab: string}
  | {type: 'Ungroup'; tab: string}
  | {type: 'Unpin'; tab: string}
  | {type: 'MoveGroupToNewWindow'}

/** every case starts from `a G:b G:c G:d e`. */
const letters: readonly string[] = ['a', 'b', 'c', 'd', 'e']

// `fake: 'Throws'` marks where the fake fails on purpose: Chromium joins a tab
// moved inside another group, which diff never wants.
const cases: readonly {
  readonly name: string
  readonly op: Op | readonly Op[]
  readonly chrome: string
  readonly fake?: 'Throws'
}[] = [
  {
    name: 'a tab moved to a group start stays out',
    op: {type: 'Move', tab: 'e', index: 1},
    chrome: 'a e G:b G:c G:d'
  },
  {
    name: 'a tab moved right after a group end stays out',
    op: {type: 'Move', tab: 'a', index: 3},
    chrome: 'G:b G:c G:d a e'
  },
  {
    name: 'a tab moved inside a group joins it',
    op: {type: 'Move', tab: 'e', index: 3},
    chrome: 'a G:b G:c G:e G:d',
    fake: 'Throws'
  },
  {
    name: 'a group end moved to the group start stays in',
    op: {type: 'Move', tab: 'd', index: 1},
    chrome: 'a G:d G:b G:c e'
  },
  {
    name: 'a group start moved to the group end stays in',
    op: {type: 'Move', tab: 'b', index: 3},
    chrome: 'a G:c G:d G:b e'
  },
  {
    name: 'a group start moved one left leaves',
    op: {type: 'Move', tab: 'b', index: 0},
    chrome: 'b a G:c G:d e'
  },
  {
    name: 'a group end moved one right leaves',
    op: {type: 'Move', tab: 'd', index: 4},
    chrome: 'a G:b G:c e d'
  },
  {
    name: 'a tab joining from the left goes to the group start',
    op: {type: 'Join', tabs: ['a']},
    chrome: 'G:a G:b G:c G:d e'
  },
  {
    name: 'a tab joining from the right goes to the group end',
    op: {type: 'Join', tabs: ['e']},
    chrome: 'a G:b G:c G:d G:e'
  },
  {
    name: 'joining tabs keep strip order, not the order given',
    op: {type: 'Join', tabs: ['e', 'a']},
    chrome: 'G:a G:b G:c G:d G:e'
  },
  {
    name: 'a new group forms at its first tab, in strip order',
    op: {type: 'NewGroup', tabs: ['e', 'a']},
    chrome: 'N:a N:e G:b G:c G:d'
  },
  {
    name: 'a group moved right lands with its start at the index',
    op: {type: 'MoveGroup', index: 2},
    chrome: 'a e G:b G:c G:d'
  },
  {
    name: 'ungrouping a middle tab moves it after the group',
    op: {type: 'Ungroup', tab: 'c'},
    chrome: 'a G:b G:d c e'
  },
  {
    name: 'pinning a grouped tab ungroups it and moves it first',
    op: {type: 'Pin', tab: 'c'},
    chrome: 'pin:c a G:b G:d e'
  },
  {
    name: 'grouping a pinned tab unpins it (S3)',
    op: [
      {type: 'Pin', tab: 'a'},
      {type: 'Join', tabs: ['a']}
    ],
    chrome: 'G:a G:b G:c G:d e'
  },
  {
    name: 'pinning every tab of a group removes the group (S3)',
    op: [
      {type: 'Pin', tab: 'b'},
      {type: 'Pin', tab: 'c'},
      {type: 'Pin', tab: 'd'}
    ],
    chrome: 'pin:b pin:c pin:d a e'
  },
  {
    name: 'an unpinned tab goes right after the pinned tabs',
    op: [
      {type: 'Pin', tab: 'a'},
      {type: 'Pin', tab: 'e'},
      {type: 'Unpin', tab: 'a'}
    ],
    chrome: 'pin:e a G:b G:c G:d'
  },
  {
    name: 'a group moved to another window keeps its ID and order (S4)',
    op: {type: 'MoveGroupToNewWindow'},
    chrome: 'a e | newtab G:b G:c G:d'
  },
  {
    name: 'a tab moved to another window leaves its group',
    op: {type: 'MoveToNewWindow', tab: 'c'},
    chrome: 'a G:b G:d e | c'
  }
]

let chromium: Chromium
beforeAll(async () => {
  chromium = await Chromium.launch()
})
afterAll(async () => {
  await chromium[Symbol.asyncDispose]()
})

for (const {name, op, chrome, fake} of cases)
  test(`group edges: ${name}`, async () => {
    expect(await runInChrome(op)).toBe(chrome)
    if (fake === 'Throws') expect(await settled(runInFake(op))).toBe('Rejected')
    else expect(await runInFake(op)).toBe(chrome)
  })

test(
  'group edges: Chromium fails a move inside a group in another window, and ' +
    'so does the fake',
  async () => {
    const chrome = await chromium.evalWorker(`(async () => {
    const one = await chrome.windows.create({url: ['https://a/']})
    const two = await chrome.windows.create({url: ['https://x/', 'https://y/']})
    await chrome.tabs.group({tabIds: two.tabs.map(tab => tab.id), createProperties: {windowId: two.id}})
    try {
      await chrome.tabs.move(one.tabs[0].id, {windowId: two.id, index: 1})
      return 'moved'
    } catch (err) {
      return 'failed'
    } finally {
      await chrome.windows.remove(two.id)
      await chrome.windows.remove(one.id).catch(() => {})
    }
  })()`)
    expect(chrome).toBe('failed')
    const browser = FakeBrowser.of(
      tabs`
        https://a/

        G
          https://x/
          https://y/
        `
    )
    const [one, two] = browser.wins
    expect(await settled(browser.moveTab(one!.tabs[0]!.id, two!.id, 1))).toBe(
      'Rejected'
    )
  }
)

test(
  'group edges: a tab created with a window ID opens in that window, even ' +
    'headless',
  async () => {
    const opened = await chromium.evalWorker(`(async () => {
    const win = await chrome.windows.create({url: ['https://a/']})
    const tab = await chrome.tabs.create({windowId: win.id, active: false})
    await chrome.windows.remove(win.id)
    return tab.windowId === win.id
  })()`)
    expect(opened).toBe(true)
  }
)

test('group edges: Chromium keeps a group name exactly as given', async () => {
  const names = [
    ' Work ',
    '\t',
    'a\tb',
    'a\r\nb',
    '\n',
    '\ufeffa\u00a0',
    'a\\nb'
  ]
  const kept = await chromium.evalWorker(`(async () => {
    const win = await chrome.windows.create({url: ['https://a/']})
    const groupId = await chrome.tabs.group({tabIds: [win.tabs[0].id], createProperties: {windowId: win.id}})
    const titles = []
    for (const title of ${JSON.stringify(names)}) {
      await chrome.tabGroups.update(groupId, {title})
      titles.push((await chrome.tabGroups.get(groupId)).title)
    }
    await chrome.windows.remove(win.id)
    return titles
  })()`)
  expect(kept).toStrictEqual(names)
})

async function runInChrome(op: Readonly<Op> | readonly Op[]): Promise<string> {
  const wins = (await chromium.evalWorker(`(async () => {
      const win = await chrome.windows.create({url: ${JSON.stringify(letters.map(letter => `https://${letter}/`))}})
      const ids = Object.fromEntries(win.tabs.map(tab => [new URL(tab.pendingUrl || tab.url).host, tab.id]))
      const groupID = await chrome.tabs.group({tabIds: [ids.b, ids.c, ids.d], createProperties: {windowId: win.id}})
      let other
      for (const op of ${JSON.stringify([op].flat())}) switch (op.type) {
        case 'Move': await chrome.tabs.move(ids[op.tab], {index: op.index}); break
        case 'MoveToNewWindow':
          other = await chrome.windows.create({tabId: ids[op.tab]})
          break
        case 'Join': await chrome.tabs.group({tabIds: op.tabs.map(tab => ids[tab]), groupId: groupID}); break
        case 'NewGroup': await chrome.tabs.group({tabIds: op.tabs.map(tab => ids[tab]), createProperties: {windowId: win.id}}); break
        case 'MoveGroup': await chrome.tabGroups.move(groupID, {index: op.index}); break
        case 'Pin': await chrome.tabs.update(ids[op.tab], {pinned: true}); break
        case 'Ungroup': await chrome.tabs.ungroup(ids[op.tab]); break
        case 'Unpin': await chrome.tabs.update(ids[op.tab], {pinned: false}); break
        case 'MoveGroupToNewWindow':
          other = await chrome.windows.create({})
          await chrome.tabGroups.move(groupID, {windowId: other.id, index: 1})
          break
      }
      const show = async windowID => (await chrome.tabs.query({windowId: windowID})).map(tab => {
        const mark = tab.pinned ? 'pin:' : tab.groupId === -1 ? '' : tab.groupId === groupID ? 'G:' : 'N:'
        return [mark, tab.pendingUrl || tab.url]
      })
      const strip = [await show(win.id), ...(other ? [await show(other.id)] : [])]
      await chrome.windows.remove(win.id)
      if (other) await chrome.windows.remove(other.id)
      return strip
    })()`)) as [mark: string, url: string][][]
  // a new window's new tab page reads chrome://newtab/ until it loads, then
  // chrome://new-tab-page-third-party/, which the file treats alike.
  return wins
    .map(win =>
      win
        .map(
          ([mark, url]) => mark + (isNewTab(url) ? 'newtab' : new URL(url).host)
        )
        .join(' ')
    )
    .join(' | ')
}

async function runInFake(op: Readonly<Op> | readonly Op[]): Promise<string> {
  const browser = FakeBrowser.of(
    tabs`
      https://a/
      G
        https://b/
        https://c/
        https://d/
      https://e/
      `
  )
  const win = browser.wins[0]!
  const id = (letter: string): number =>
    browser.wins
      .flatMap(fakeWin => fakeWin.tabs)
      .find(tab => tab.url === `https://${letter}/`)!.id
  const groupID = [...browser.groups.keys()][0]!
  for (const each of [op].flat())
    await runFakeOp(browser, each, id, groupID, win.id)
  return showFake(browser, groupID)
}

async function runFakeOp(
  browser: FakeBrowser,
  op: Readonly<Op>,
  id: (letter: string) => number,
  groupID: number,
  winID: number
): Promise<void> {
  switch (op.type) {
    case 'Move':
      await browser.moveTab(id(op.tab), winID, op.index)
      break
    case 'MoveToNewWindow': {
      const tabID = id(op.tab)
      await browser.createWin({tabID})
      break
    }
    case 'Join':
      await browser.group(op.tabs.map(id), groupID, winID)
      break
    case 'NewGroup':
      await browser.group(op.tabs.map(id), undefined, winID)
      break
    case 'MoveGroup':
      await browser.moveGroup(groupID, winID, op.index)
      break
    case 'Pin':
      await browser.setPinned(id(op.tab), true)
      break
    case 'Ungroup':
      await browser.ungroup([id(op.tab)])
      break
    case 'Unpin':
      await browser.setPinned(id(op.tab), false)
      break
    case 'MoveGroupToNewWindow': {
      const other = await browser.createWin({url: undefined})
      await browser.moveGroup(groupID, other.winID, 1)
      break
    }
  }
}

function showFake(browser: FakeBrowser, groupID: number): string {
  return browser.wins
    .map(fakeWin =>
      fakeWin.tabs
        .map(tab => {
          const mark = tab.pinned
            ? 'pin:'
            : tab.groupID === -1
              ? ''
              : tab.groupID === groupID
                ? 'G:'
                : 'N:'
          return mark + new URL(tab.url).host
        })
        .join(' ')
    )
    .join(' | ')
}

async function settled(
  promise: Promise<unknown>
): Promise<'Resolved' | 'Rejected'> {
  try {
    await promise
    return 'Resolved'
  } catch {
    return 'Rejected'
  }
}
