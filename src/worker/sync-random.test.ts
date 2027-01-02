// random steps over the whole sync loop: tabs, groups, windows, the file, its
// questions, manual sync, and access change, and the worker or Chromium stops,
// each at any moment, even halfway through a read or a write. once it settles,
// what the readme and docs/spec.md promise must hold.
//
// to check more, or to run one seed again:
//   SYNC_RUNS=20000 bun test src/worker/sync-random.test.ts
//   SYNC_SEED=123 SYNC_RUNS=1 bun test src/worker/sync-random.test.ts
import {expect, test} from 'bun:test'
import {noGroupID} from '../core/model.ts'
import {parse} from '../core/parse.ts'
import type {FakeTab, FakeWin} from '../test/fake-browser.ts'
import type {FileGroup, FileTab} from '../test/sync-world.ts'
import {
  closeWin,
  formatBrowser,
  formatFile,
  readLayout,
  readTokens,
  World
} from '../test/sync-world.ts'

type Rnd = (max: number) => number

/** when a step happens, after the last one. */
type Wait =
  /** just before the worker's next call but this many, or once it's idle. */
  {calls: number} | {millis: number}

/** numbers pick from whatever there is, so any step fits after any other. */
type Step = {name: StepName; wait: Wait; a: number; b: number; c: number}

type Plan = {wins: number; steps: Step[]}

/** what you've typed and opened, and haven't closed or deleted. */
class You {
  readonly world: World
  /** each URL or comment that should be somewhere. */
  readonly wanted: Set<string> = new Set()
  /** each one you closed or deleted since. */
  readonly gone: Set<string> = new Set()
  /** URLs both sides added, which may open twice. */
  readonly doubled: Set<string> = new Set()
  /** each comment's tab. */
  readonly #urls: Map<string, string> = new Map()
  #num: number = 0

  constructor(world: World, num: number) {
    this.world = world
    this.#num = num
    this.typed('', world.env.file.text)
  }

  get tabs(): {tab: FakeTab; win: FakeWin}[] {
    return this.world.wins.flatMap(win => win.tabs.map(tab => ({tab, win})))
  }

  newURL(): string {
    return `https://t${this.#num++}/`
  }

  newNote(): string {
    return `note${this.#num++}`
  }

  /** a comment's tab, or a URL itself. */
  urlOf(token: string): string {
    return this.#urls.get(token) ?? token
  }

  closed(tabs: readonly Readonly<FakeTab>[]): void {
    for (const {url} of tabs) {
      this.#drop(url)
      for (const [note, owner] of this.#urls)
        if (owner === url) this.#drop(note)
    }
  }

  opened(url: string): void {
    this.wanted.add(url)
    this.gone.delete(url)
  }

  /**
   * a tab goes to another page. one that an edit closes, which you typed, agreed
   * to, or can restore, closes anyway if that's underway (see `apply()`).
   */
  navigated(tab: Readonly<FakeTab>, url: string): void {
    const {world} = this
    // to-do: drop once a tab that goes to another page just as the worker starts
    // keeps its comments, which only a backup has now.
    if (world.isWaking) world.allowConflict()
    const isStaying = this.wanted.has(tab.url) && !world.isKept(tab.url)
    this.#drop(tab.url)
    if (isStaying || !world.nextCall) this.opened(url)
    for (const [note, owner] of this.#urls)
      if (owner === tab.url) this.#urls.set(note, url)
  }

  /** a file's text changed by hand. */
  typed(before: string, after: string): void {
    const tokens = new Set(readTokens(after))
    for (const token of readTokens(before))
      if (!tokens.has(token)) this.#drop(token)
    for (const token of tokens)
      if (!readTokens(before).includes(token)) this.opened(token)
    let url = ''
    for (const token of readTokens(after))
      if (token.startsWith('note')) this.#urls.set(token, url)
      else url = token
  }

  /** once both sides agree, takes whatever a conflict left as what you want. */
  settleConflict(): void {
    const {world} = this
    const tokens = world.settleConflict()
    if (!tokens.size) return
    let url = ''
    const here = new Set<string>()
    for (const token of readTokens(world.env.file.text)) {
      here.add(token)
      if (!token.startsWith('note')) url = token
      else if (tokens.has(token)) this.#urls.set(token, url)
    }
    for (const token of tokens)
      if (here.has(token)) this.opened(token)
      else if (world.isKept(token)) this.wanted.delete(token)
  }

  save(text: string): void {
    const {file, local} = this.world.env
    const base = readTokens(String(local.get('rawBase')))
    // a URL you type that's also just opened may open twice. to-do: not if the
    // worker wrote it, then was stopped before storing that it had.
    for (const {tab} of this.tabs)
      if (readTokens(text).includes(tab.url) && !base.includes(tab.url))
        this.doubled.add(tab.url)
    this.typed(file.text, text)
    this.world.save(text)
  }

  #drop(token: string): void {
    this.wanted.delete(token)
    this.gone.add(token)
  }
}

type StepName = keyof typeof actions

type Action = (
  you: You,
  step: Readonly<Step>
) => string | undefined | Promise<string | undefined>

/** an indent that fits nothing. */
const brokenLine: string = '   broken\n'
const groupNames: readonly string[] = ['G', 'H', 'Work:', 'pin', '']

/**
 * each step does what it can, and returns what it did, or nothing if there was
 * nothing to do it to.
 */
const actions = {
  OpenTab: (you, {a}) => {
    const win = pickOf(you.world.wins, a)
    if (!win) return
    const url = you.newURL()
    you.world.change(() => void you.world.env.browser.createTab(win.id, url))
    you.opened(url)
    return `open ${url} in window ${win.id}`
  },
  OpenWin: you => {
    const url = you.newURL()
    you.world.change(() => void you.world.env.browser.createWin({url}))
    you.opened(url)
    return `open ${url} in a new window`
  },
  CloseTab: (you, {a}) => {
    const found = pickOf(you.tabs, a)
    if (!found) return
    const {url, id} = found.tab
    you.closed([found.tab])
    you.world.change(() => void you.world.env.browser.closeTabs([id]))
    return `close ${url}`
  },
  CloseWin: (you, {a}) => {
    const win = pickOf(you.world.wins, a)
    if (!win) return
    const urls = win.tabs.map(tab => tab.url)
    you.closed(win.tabs)
    you.world.change(() => closeWin(you.world.env.browser, win), win)
    return `close window ${win.id}: ${urls.join(' ')}`
  },
  MoveTab: (you, {a, b, c}) => {
    const found = pickOf(you.tabs, a)
    const win = pickOf(you.world.wins, b)
    if (!found || !win) return
    const {id, url} = found.tab
    const index = c % (win.tabs.length + 1)
    you.world.change(() =>
      unlessInsideGroup(you.world.env.browser.moveTab(id, win.id, index))
    )
    return `move ${url} to window ${win.id}, index ${index}`
  },
  PinTab: (you, {a}) => {
    const found = pickOf(you.tabs, a)
    if (!found) return
    const {id, pinned, url} = found.tab
    you.world.change(() => void you.world.env.browser.setPinned(id, !pinned))
    return `${pinned ? 'unpin' : 'pin'} ${url}`
  },
  GoTo: (you, {a}) => {
    const {tab} = pickOf(you.tabs, a) ?? {}
    if (!tab) return
    const from = tab.url
    const url = you.newURL()
    you.navigated(tab, url)
    you.world.change(() => {
      tab.url = url
      tab.title = ''
    })
    return `send ${from} to ${url}`
  },
  Retitle: (you, {a, b}) => {
    const {tab} = pickOf(you.tabs, a) ?? {}
    if (!tab) return
    you.world.change(() => (tab.title = `Title ${b}`))
    return `title ${tab.url} ${tab.title}`
  },
  GroupTabs: (you, {a, b, c}) => {
    const {tab, win} = pickOf(you.tabs, a) ?? {}
    if (!tab || !win) return
    const from = win.tabs.indexOf(tab)
    const tabs = win.tabs.slice(from, from + 1 + (b % 3))
    const title = pickOf(groupNames, c)!
    const {browser} = you.world.env
    const tabIDs = tabs.map(({id}) => id)
    you.world.change(() => {
      // first, since Chromium unpins them and never leaves another group split.
      for (const {id, pinned} of tabs)
        if (pinned) void browser.setPinned(id, false)
      void browser.ungroup(tabIDs)
      void browser.group(tabIDs, undefined, win.id)
      browser.groups.get(tab.groupID)!.title = title
    })
    return `group ${tabs.map(({url}) => url).join(' ')} as ${JSON.stringify(title)}`
  },
  UngroupTab: (you, {a}) => {
    const {tab} =
      pickOf(
        you.tabs.filter(({tab}) => tab.groupID !== noGroupID),
        a
      ) ?? {}
    if (!tab) return
    you.world.change(() => void you.world.env.browser.ungroup([tab.id]))
    return `ungroup ${tab.url}`
  },
  RenameGroup: (you, {a, b}) => {
    const group = pickOf(readGroups(you), a)
    if (!group) return
    const from = group.title
    you.world.change(() => (group.title = pickOf(groupNames, b)!))
    return `rename group ${JSON.stringify(from)} ${JSON.stringify(group.title)}`
  },
  MoveGroup: (you, {a, b, c}) => {
    const {browser} = you.world.env
    const group = pickOf(readGroups(you), a)
    const win = pickOf(you.world.wins, b)
    if (!group || !win) return
    const [id] = [...browser.groups].find(([, other]) => other === group)!
    const index = c % (win.tabs.length + 1)
    you.world.change(() =>
      unlessInsideGroup(browser.moveGroup(id, win.id, index))
    )
    return `move group ${JSON.stringify(group.title)} to window ${win.id}, index ${index}`
  },
  CloseGroup: (you, {a}) => {
    const {browser} = you.world.env
    const group = pickOf(readGroups(you), a)
    if (!group) return
    const tabs = you.tabs
      .map(({tab}) => tab)
      .filter(tab => browser.groups.get(tab.groupID) === group)
    you.closed(tabs)
    you.world.change(() => void browser.closeTabs(tabs.map(({id}) => id)))
    return `close group ${JSON.stringify(group.title)}: ${tabs.map(({url}) => url).join(' ')}`
  },
  Drag: ({world}) => {
    world.isDragging = !world.isDragging
    return `${world.isDragging ? 'start' : 'stop'} dragging a tab, so Chromium refuses changes`
  },
  ChangePrivate: ({world}, {a}) => {
    const win = world.env.browser.wins.find(win => win.incognito)
    if (!win) return
    const {browser} = world.env
    world.change(() => {
      if (a % 2) win.tabs[0]!.url = `https://private${a}/`
      else void browser.createTab(win.id, `https://private${a}/`)
    })
    return `${a % 2 ? 'send a private tab to' : 'open a private tab,'} https://private${a}/`
  },
  TypeTabs: (you, {a, b, c}) => {
    // the last is enough to ask.
    const urls = Array.from({length: [1, 2, 3, 12][c % 4]!}, () => you.newURL())
    return editFile(you, `type ${urls.join(' ')}`, wins => {
      const spot = pickOf(readSpots(wins), a)
      const tabs = urls.map(url => ({text: `${url} Typed`, notes: []}))
      if (spot) spot.group.tabs.splice(spot.index + (b % 2), 0, ...tabs)
      else wins.push([{heading: undefined, tabs}])
    })
  },
  TypeWin: (you, {a}) => {
    const url = you.newURL()
    const heading = [undefined, ...groupNames][a % (groupNames.length + 1)]
    return editFile(
      you,
      `type ${url} in a new window, in group ${heading}`,
      wins =>
        void wins.push([{heading, tabs: [{text: `${url} Typed`, notes: []}]}])
    )
  },
  TypeNote: (you, {a}) => {
    const note = you.newNote()
    const spot = pickOf(readSpots(readFile(you) ?? []), a)
    if (!spot) return
    const {text} = spot.group.tabs[spot.index]!
    return editFile(you, `type ${note} under ${text}`, wins => {
      const {group, index} = pickOf(readSpots(wins), a)!
      group.tabs[index]!.notes.push(note)
    })
  },
  TypeUnopenable: (you, {a}) =>
    editFile(you, `type javascript:${a}`, wins =>
      wins.push([
        {heading: undefined, tabs: [{text: `javascript:${a}`, notes: []}]}
      ])
    ),
  TypeBroken: you => {
    const {file} = you.world.env
    if (file.gone || file.text.includes(brokenLine)) return
    you.save(brokenLine + file.text)
    return "type a line that doesn't parse"
  },
  CutLine: (you, {a}) => {
    const spot = pickOf(readSpots(readFile(you) ?? []), a)
    if (!spot) return
    const {text} = spot.group.tabs[spot.index]!
    return editFile(you, `delete the line of ${text}`, wins => {
      const {group, index} = pickOf(readSpots(wins), a)!
      group.tabs.splice(index, 1)
    })
  },
  MoveLine: (you, {a, b}) => {
    const spot = pickOf(readSpots(readFile(you) ?? []), a)
    if (!spot) return
    const {text} = spot.group.tabs[spot.index]!
    return editFile(you, `move the line of ${text}, to ${b}`, wins => {
      const from = pickOf(readSpots(wins), a)!
      const to = pickOf(readSpots(wins), b)!
      const [tab] = from.group.tabs.splice(from.index, 1)
      to.group.tabs.splice(to.index, 0, tab!)
    })
  },
  CutMost: (you, {a}) =>
    editFile(you, `delete all but ${a % 3} tabs`, wins => {
      for (const {group, index} of readSpots(wins)
        .slice(a % 3)
        .toReversed())
        group.tabs.splice(index, 1)
    }),
  Revert: (you, {a}) => {
    const {backups, file} = you.world.env
    const text = pickOf(backups, a)
    if (text == null || file.gone) return
    you.save(text)
    return `save over the file with backup ${a % backups.length}`
  },
  DeleteFile: ({world}) => {
    const {file} = world.env
    if (file.gone) return
    file.gone = true
    return 'delete the file'
  },
  RestoreFile: ({world}) => {
    const {file} = world.env
    if (!file.gone) return
    file.gone = false
    return 'put the file back'
  },
  Answer: ({world}, {a}) => {
    const {question} = world
    if (!question) return
    const ok = a % 4 > 0
    world.answer(ok)
    return `${ok ? 'Apply' : 'Cancel'} on the ${question.origin.type} question`
  },
  ClosePrompt: ({world}) => {
    if (!world.question) return
    world.closePrompt()
    return "close the question's window by its X"
  },
  Pick: (you, {a}) => {
    const {world} = you
    const {text} = world.env.file
    const next = [text, '', `${you.newURL()} Picked\n`][a % 3]!
    // the last file keeps its lines.
    you.typed('', next)
    world.pick(next)
    return `pick a file holding ${JSON.stringify(next)}`
  },
  ToggleManualSync: ({world}) => {
    if (world.isManual) {
      world.message(async sync => await sync.endManualSync())
      return 'turn manual sync off'
    }
    world.startManualSync()
    return 'turn manual sync on'
  },
  ReadOrWriteFile: ({world}, {a}) => {
    if (!world.isManual) return
    world.message(async sync => await (a % 2 ? sync.write() : sync.read()))
    return a % 2 ? 'Write File…' : 'Read File…'
  },
  RestoreBackup: ({world}, {a}) => {
    const {backups} = world.env
    if (!backups.length || !world.env.isLinked()) return
    const id = a % backups.length
    world.message(async sync => await sync.restore(id))
    return `Restore… backup ${id}`
  },
  ToggleAccess: ({world}) => {
    const {file} = world.env
    // a file that's gone can't be picked again.
    if (file.gone || (!file.access && world.question)) return
    file.access = !file.access
    if (!file.access) return 'lose access to the file'
    world.message(async sync => await sync.regranted())
    return 'Open File…, to allow it again'
  },
  Focus: ({world}, {a}) => {
    const report = a % 2 ? 'Unreported' : 'Reported'
    world.focus(!world.isFocused, report)
    return `${world.isFocused ? 'return to' : 'leave'} Chromium, ${report}`
  },
  StopWorker: ({world}) => {
    world.stop()
    return 'Chromium stops the worker'
  },
  Reload: ({world}) => {
    world.restart('Reload')
    return 'reload the extension'
  },
  Quit: async (you, {a, b}) => {
    const {world} = you
    const how = a % 4 ? 'Quit' : 'Crash'
    const gapMillis = (b % 4) * 600
    const {file} = world.env
    const open = new Set(you.tabs.map(({tab}) => tab.url))
    // one you just agreed to change may still be changing.
    const kept = world.isAnswering
      ? []
      : readTokens(file.text).filter(token => open.has(token))
    await world.quit(how, gapMillis)
    // to-do: drop once an edit underway as Chromium quits doesn't reopen the
    // windows that closed.
    const quitURLs = (world.quitWins?.wins ?? []).flatMap(win =>
      win.tabs.map(tab => tab.url)
    )
    for (const url of quitURLs)
      if (quitURLs.indexOf(url) !== quitURLs.lastIndexOf(url))
        you.doubled.add(url)
    for (const url of kept)
      if (!readTokens(file.text).includes(url))
        world.wrongs.push(`quitting dropped ${url} from the file`)
    return how === 'Crash'
      ? 'Chromium crashes'
      : `quit, each window closing ${gapMillis} ms after the last`
  },
  Start: async (you, {a}) => {
    const {world} = you
    const how = a % 4 ? 'Restore' : 'Blank'
    // what Chromium neither wrote before it closed nor restores is gone.
    if (how === 'Blank') {
      const inFile = new Set(readTokens(world.env.file.text))
      for (const token of you.wanted)
        if (!inFile.has(token)) you.wanted.delete(token)
      world.allowConflict()
    }
    await world.startBrowser(how)
    return how === 'Blank'
      ? 'start Chromium with a new tab page'
      : 'start Chromium with its last windows'
  }
} satisfies {[name: string]: Action}

/** what you can do while Chromium is closed. */
const closedSteps: ReadonlySet<StepName> = new Set([
  'TypeTabs',
  'TypeWin',
  'TypeNote',
  'TypeUnopenable',
  'TypeBroken',
  'CutLine',
  'MoveLine',
  'CutMost',
  'Revert',
  'DeleteFile',
  'RestoreFile',
  'Start'
])
/** what the options page does, which it won't while a question waits. */
const pageSteps: ReadonlySet<StepName> = new Set([
  'Pick',
  'ToggleManualSync',
  'ReadOrWriteFile',
  'RestoreBackup'
])
/** each once, and again for those that most often matter to the others. */
const stepNames: readonly StepName[] = [
  ...(Object.keys(actions) as StepName[]),
  'Answer',
  'OpenTab',
  'StopWorker',
  'StopWorker',
  'StopWorker',
  'TypeTabs',
  'TypeTabs'
]

/** run in turn when `SYNC_RUNS` isn't set. */
const defaultRuns: number = 300
const firstSeed: number = readCount('SYNC_SEED') ?? 1
const runs: number = readCount('SYNC_RUNS') ?? defaultRuns
/** far longer than runs take, with time to shrink a failure. */
const timeoutMillis: number = 60_000 + runs * 100

test(
  'sync: random steps lose no tab or line',
  async () => {
    for (let seed = firstSeed; seed < firstSeed + runs; seed++) {
      const plan = newPlan(newRnd(seed))
      const {wrong} = await runPlan(plan)
      if (!wrong) continue
      const small = await shrink(plan)
      const {log, wrong: smallWrong} = await runPlan(small)
      expect.unreachable([`seed ${seed}: ${smallWrong}`, ...log].join('\n'))
    }
  },
  timeoutMillis
)

/** takes the steps, lets everything settle, and returns what's wrong, if any. */
async function runPlan(
  plan: Readonly<Plan>
): Promise<{log: string[]; wrong: string | undefined}> {
  const {text, num} = newText(plan.wins)
  const log = [`start with ${JSON.stringify(text)}`]
  try {
    using world = await World.new(text, 'https://private/ Private\n')
    const you = new You(world, num)
    for (const step of plan.steps) {
      const {wait} = step
      if ('calls' in wait) await world.runCalls(wait.calls)
      else await world.run(wait.millis)
      you.settleConflict()
      const waited =
        'calls' in wait ? `${wait.calls} calls` : `${wait.millis} ms`
      const at = world.nextCall ? `before ${world.nextCall}` : 'while idle'
      const fits = world.quitWins
        ? closedSteps.has(step.name)
        : step.name !== 'Start' && !(world.question && pageSteps.has(step.name))
      const did = fits && (await actions[step.name](you, step))
      if (did) log.push(`${waited} later, ${at}: ${did}`)
    }
    await settle(you)
    return {log, wrong: world.wrongs[0] ?? (await findWrong(you))}
  } catch (err) {
    const wrong = err instanceof Error ? err.stack : String(err)
    return {log, wrong: `threw ${wrong}`}
  }
}

/** undoes what stops syncing, returns to Chromium, and answers Apply. */
async function settle(you: You): Promise<void> {
  const {world} = you
  const {env} = world
  await world.run(3_000)
  env.file.gone = false
  world.isDragging = false
  fixFile(you)
  if (world.quitWins) await world.startBrowser('Restore')
  if (!world.wins.length) actions.OpenWin(you)
  const isLost = env.problems().some(msg => msg.includes('dropped access'))
  // or a worker stopped as you allowed it again leaves the error in manual sync.
  if (!env.file.access || isLost) {
    env.file.access = true
    world.message(async sync => await sync.regranted())
  }
  // a write that failed is tried again on leaving (see `Throttle.onFail()`).
  for (const isFocused of [true, false, true]) {
    world.focus(isFocused, 'Reported')
    await world.run(3_000)
  }
  await world.run(12_000)
  // a known, accepted quirk: a button pressed while the file is gone leaves an
  // error that stays once it's back, until the next change.
  if (env.problems()[0]?.includes('could not be found')) {
    actions.OpenWin(you)
    await world.run(5_000)
  }
  // one that would open a tab isn't tried again until you save.
  if (env.local.get('paused')) {
    world.save(env.file.text)
    await world.run(5_000)
  }
  if (!world.wins.length) {
    // an edit whose only tab was refused closed the last one.
    actions.OpenWin(you)
    await world.run(5_000)
  }
  // a button's can be pressed again, but an edit's holds up syncing, except in
  // manual sync, where nothing syncs by itself.
  const origin = world.isManual ? undefined : world.question?.origin.type
  if ((origin === 'Edit' || origin === 'FirstApply') && !env.isPromptOpen())
    world.wrongs.push(`asks ${origin} with no window open`)
  const lost = env.problems().find(msg => msg.includes('dropped access'))
  if (lost) world.wrongs.push(`still says ${lost}`)
  for (let i = 0; i < 6; i++) {
    if (world.question) world.answer(true)
    else if (world.isManual)
      world.message(async sync => await sync.endManualSync())
    else return
    await world.run(5_000)
    // a backup restored may not parse either.
    fixFile(you)
    await world.run(5_000)
  }
  world.wrongs.push(
    world.question
      ? `keeps asking ${world.question.origin.type}`
      : 'never leaves manual sync'
  )
}

/** the rules (readme.md, docs/spec.md) once everything has settled. */
async function findWrong(you: You): Promise<string | undefined> {
  const {world} = you
  const {env} = world
  // with no window left, the file keeps the last one's (see `forgetWins()`).
  const isSynced = env.isLinked() && world.wins.length > 0
  const openURLs = you.tabs.flatMap(({tab}) => readTokens(tab.url))
  const inFile = new Set(readTokens(env.file.text))
  const both = `\n  file: ${JSON.stringify(env.file.text)}\n  browser: ${JSON.stringify(readLayout(formatBrowser(world.env.browser)))}`
  if (world.question) return `still asks ${world.question.origin.type}`
  if (!env.isLinked() && !world.isCancelled) return 'unlinked the file'
  for (const url of openURLs)
    if (
      openURLs.indexOf(url) !== openURLs.lastIndexOf(url) &&
      !you.doubled.has(url)
    )
      return `opened ${url} twice${both}`
  for (const token of you.wanted) {
    const isOpen = openURLs.includes(token)
    const isComment = token.startsWith('note')
    const isHere = isSynced
      ? inFile.has(token) && (isComment || isOpen)
      : inFile.has(token) || isOpen
    if (isHere) continue
    if (!world.isKept(token))
      return `lost ${token}, with no question or backup${both}`
    const isApproved =
      world.approved.has(token) || world.approved.has(you.urlOf(token))
    if (isSynced && !isApproved && !world.conflicted.has(token))
      return `lost ${token}, though nothing conflicted${both}`
  }
  if (isSynced) {
    for (const token of you.gone)
      if (
        !world.conflicted.has(token) &&
        (inFile.has(token) || openURLs.includes(token))
      )
        return `brought back ${token}${both}`
    let url = ''
    for (const token of readTokens(env.file.text))
      if (!token.startsWith('note')) url = token
      else if (!world.conflicted.has(token) && you.urlOf(token) !== url)
        return `moved ${token} from ${you.urlOf(token)} to ${url}${both}`
  }
  if (env.touched.length) return `changed a private window: ${env.touched[0]}`
  if (world.trace().includes('private')) return 'showed a private tab'
  if (!isSynced) return
  const problem = env.problems()[0]
  if (problem) return `still says ${problem}`
  if (
    !Bun.deepEquals(
      readLayout(env.file.text),
      readLayout(formatBrowser(world.env.browser))
    )
  )
    return `the file isn't the browser${both}`
  const {layout} = world
  if (layout && !Bun.deepEquals(layout, readLayout(env.file.text)))
    return `undid ${JSON.stringify(layout)}${both}`
  for (const {tab} of you.tabs)
    if (
      readTokens(tab.url).length &&
      tab.title &&
      !env.file.text.includes(`${tab.url} ${tab.title}\n`)
    )
      return `left ${tab.url}'s title out of the file${both}`

  // syncing again changes nothing, even with another worker.
  const before = [env.file.text, env.file.writes, env.browser.wins, env.asked]
  const copy = structuredClone(before)
  for (let i = 0; i < 2; i++) {
    world.focus(false, 'Reported')
    await world.run(1_500)
    world.focus(true, 'Reported')
    await world.run(1_500)
    world.stop()
  }
  const after = [env.file.text, env.file.writes, env.browser.wins, env.asked]
  if (!Bun.deepEquals(copy, after))
    return `synced again with nothing changed: ${JSON.stringify(copy)}, then ${JSON.stringify(after)}`
  return world.wrongs[0]
}

/** drops each step that isn't needed, then each wait and choice. */
async function shrink(plan: Readonly<Plan>): Promise<Plan> {
  let best = plan
  const tries = function* (): Generator<Plan> {
    const {steps, wins} = best
    for (let size = steps.length; size > 0; size = Math.floor(size / 2))
      for (let i = 0; i < steps.length; i += size)
        yield {...best, steps: steps.toSpliced(i, size)}
    if (wins > 1) yield {...best, wins: 1}
    for (const [i, step] of steps.entries())
      for (const simpler of [
        {wait: {millis: 5_000}},
        {wait: {calls: 0}},
        {a: 0},
        {a: 1},
        {b: 0},
        {c: 0}
      ]) {
        const next = {...step, ...simpler}
        // the simplest wait first, so none goes back and forth.
        const isWorse =
          'wait' in simpler &&
          ('millis' in step.wait
            ? step.wait.millis === 5_000
            : 'calls' in simpler.wait && step.wait.calls === 0)
        if (isWorse || ('a' in simpler && step.a <= simpler.a)) continue
        if (!Bun.deepEquals(next, step))
          yield {...best, steps: steps.with(i, next)}
      }
  }
  for (;;) {
    let found: Plan | undefined
    for (const next of tries()) {
      if (!(await runPlan(next)).wrong) continue
      found = next
      break
    }
    if (!found) return best
    best = found
  }
}

/** a few windows of ungrouped, grouped, and pinned tabs, or one of many tabs. */
function newText(wins: number): {text: string; num: number} {
  let num = 0
  const tab = (): FileTab => ({
    text: `https://t${num++}/ T`,
    notes: num % 3 ? [] : [`note${num++}`]
  })
  const newGroup = (heading: string | undefined, size: number): FileGroup => ({
    heading,
    tabs: Array.from({length: size}, tab)
  })
  const ret =
    wins > 3
      ? [[newGroup(undefined, 14)]]
      : Array.from({length: wins}, (_, i) => [
          ...(i === 1 ? [newGroup('pin', 1)] : []),
          newGroup(undefined, 2),
          newGroup('G', 2)
        ])
  return {text: formatFile(ret), num}
}

function newPlan(rnd: Rnd): Plan {
  return {
    wins: 1 + rnd(4),
    steps: Array.from({length: 2 + rnd(12)}, () => ({
      name: stepNames[rnd(stepNames.length)]!,
      wait: rnd(3)
        ? {calls: rnd(24)}
        : {millis: [0, 300, 700, 1_500, 5_000][rnd(5)]!},
      a: rnd(100),
      b: rnd(100),
      c: rnd(100)
    }))
  }
}

/** a seeded random number generator (mulberry32): ints below max. */
function newRnd(seed: number): Rnd {
  return max => {
    seed = (seed + 0x6d_2b_79_f5) | 0 // wraps, as mulberry32 does.
    let hash = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    hash = (hash + Math.imul(hash ^ (hash >>> 7), 61 | hash)) ^ hash
    return ((hash ^ (hash >>> 14)) >>> 0) % max
  }
}

/** saves the file with a change to its tabs, and without a broken line. */
function editFile(
  you: You,
  name: string,
  edit: (wins: FileGroup[][]) => unknown
): string | undefined {
  const wins = readFile(you)
  if (!wins) return
  edit(wins)
  you.save(formatFile(wins))
  return `save the file, to ${name}`
}

/** drops the lines that pause syncing. */
function fixFile(you: You): void {
  if (!/broken|javascript/.test(you.world.env.file.text)) return
  editFile(you, 'fix it', wins => {
    for (const {group, index} of readSpots(wins).toReversed())
      if (group.tabs[index]!.text.startsWith('javascript:'))
        group.tabs.splice(index, 1)
  })
}

/** one of vals, if there are any. */
function pickOf<T>(vals: readonly T[], num: number): T | undefined {
  return vals[num % vals.length]
}

/** an environment variable, or none if it isn't set. */
function readCount(name: string): number | undefined {
  const text = process.env[name]
  if (text == null) return
  // or a typo would run nothing, and pass.
  if (!/^[1-9]\d*$/.test(text)) throw Error(`${name}=${text} isn't a count`)
  return Number(text)
}

/** the file as an editor has it, or nothing if it's gone. */
function readFile(you: You): FileGroup[][] | undefined {
  const {file} = you.world.env
  if (file.gone) return
  const text = file.text.replace(brokenLine, '')
  if (!text.trim()) return []
  const result = parse(text)
  if (result.type === 'Failed') throw Error(`can't edit ${text}`)
  const read = ({
    line,
    comments
  }: (typeof result.wins)[0]['nodes'][0] & {
    type: 'Tab'
  }): FileTab => ({text: line.text, notes: comments.map(({text}) => text)})
  return result.wins.map(win =>
    win.nodes.map(node =>
      node.type === 'Tab'
        ? {heading: undefined, tabs: [read(node)]}
        : {heading: node.heading?.text ?? '', tabs: node.tabs.map(read)}
    )
  )
}

function readGroups(you: You): {title: string; winID: number}[] {
  const winIDs = new Set(you.world.wins.map(win => win.id))
  return [...you.world.env.browser.groups.values()].filter(group =>
    winIDs.has(group.winID)
  )
}

/** each tab's place in the file. */
function readSpots(
  wins: readonly (readonly FileGroup[])[]
): {group: FileGroup; index: number}[] {
  return wins.flatMap(win =>
    win.flatMap(group => group.tabs.map((_, index) => ({group, index})))
  )
}

/** a move Chromium would take as joining a group, which the fake refuses. */
function unlessInsideGroup(moved: Promise<void>): void {
  void (async () => {
    try {
      await moved
    } catch (err) {
      if (!String(err).includes('is inside group')) throw err
    }
  })()
}
