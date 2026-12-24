// each decision from plain values: no store, file, or browser to fake, and
// nothing to wait for. sync.test.ts covers what they add up to.
import {expect, test} from 'bun:test'
import {serialize} from '../core/serialize.ts'
import {tabs} from '../test/examples.ts'
import {FakeBrowser} from '../test/fake-browser.ts'
import {ClosedComments} from './closed-comments.ts'
import {confirmScope} from './confirm-scope.ts'
import type {
  Apply,
  FileLook,
  Job,
  Next,
  ReadLook,
  State,
  SyncEvent,
  Write
} from './decide.ts'
import {decide, maxLooks} from './decide.ts'

type Case = {
  name: string
  job: 'Change' | 'Check' | 'Return' | 'Start' | 'Resume'
  /** each side's text now, when not what they last agreed on. */
  browser?: string
  file?: string
  look?: Partial<FileLook>
  /** what's stored, when not as both sides agreed. */
  given?: Partial<State>
  /** what to do, and the text or question it's about. */
  want: string
  /** what's stored before doing it, when not as it was. */
  stored?: {rawBase?: undefined; paused?: true; problems?: string[]}
}

const text: string = tabs`
  https://a/ A
    note
  https://b/ B
  `
/** enough tabs that an edit closing them asks. */
const many: string = Array.from(
  {length: 12},
  (_, i) => `https://t${i}/ T\n`
).join('')

const cases: readonly Case[] = [
  {name: 'nothing changed', job: 'Return', want: 'Nothing'},
  {
    name: 'a tab opened',
    job: 'Change',
    browser: `${text}https://c/ C\n`,
    want: `Write\n${text}https://c/ C\n`
  },
  {
    name: 'a tab opened, which a stopped worker left',
    job: 'Resume',
    browser: `${text}https://c/ C\n`,
    want: `Write\n${text}https://c/ C\n`
  },
  {
    name: 'an edit, though a tab changed, as you may still be typing',
    job: 'Change',
    file: `${text}https://d/ D\n`,
    want: 'Nothing'
  },
  {
    name: 'an edit, on your return',
    job: 'Return',
    file: `${text}https://d/ D\n`,
    want: `Apply\n${text}https://d/ D\n`,
    stored: {rawBase: undefined}
  },
  {
    name: 'an edit that applied as the last window closed, once another opens',
    job: 'Change',
    browser: 'https://t/ T\n',
    look: {isStill: true},
    given: {rawBase: undefined, syncedHash: undefined, urlsByTabID: undefined},
    want: `Apply\n${text}`,
    stored: {rawBase: undefined}
  },
  {
    name: 'an edit made with no window left, once one opens, as you may still be typing',
    job: 'Change',
    browser: 'https://t/ T\n',
    file: `${text}https://d/ D\n`,
    given: {rawBase: undefined, urlsByTabID: undefined},
    want: 'Nothing',
    stored: {rawBase: undefined}
  },
  {
    name: 'an edit a stopped worker cut short',
    job: 'Resume',
    browser: `${text}https://d/ D\n`,
    file: `${text}https://d/ D\nhttps://e/ E\n`,
    given: {rawBase: undefined, stamp: undefined, syncedHash: undefined},
    want: `Apply\n${text}https://d/ D\nhttps://e/ E\n`,
    stored: {rawBase: undefined}
  },
  {
    name: 'both sides changed',
    job: 'Return',
    browser: `${text}https://c/ C\n`,
    file: `https://d/ D\n${text}`,
    look: {isStill: true},
    want: `Apply\nhttps://d/ D\n${text}https://c/ C\n`,
    stored: {rawBase: undefined}
  },
  {
    name: 'an edit missing a tab, maybe half saved',
    job: 'Return',
    file: 'https://a/ A\n',
    want: 'Look Return'
  },
  {
    name: "an edit that doesn't parse, maybe half saved",
    job: 'Return',
    file: 'work\n',
    want: 'Look Return'
  },
  {
    name: "an edit that doesn't parse, a moment later",
    job: 'Return',
    file: 'work\n',
    look: {isStill: true},
    want: 'Nothing',
    stored: {
      paused: true,
      problems: ['group "work" has no indented tab after it']
    }
  },
  {
    name: 'the last window closed',
    job: 'Change',
    browser: '',
    want: 'Nothing',
    stored: {rawBase: undefined}
  },
  {
    name: 'another file picked',
    job: 'Start',
    file: 'https://z/ Z\n',
    look: {isStill: true},
    given: {firstApplyPending: true, status: undefined, rawBase: undefined},
    want: 'Prompt FirstApply',
    stored: {rawBase: undefined}
  }
]

for (const row of cases)
  test(`decide(): ${row.name}: ${row.want.split('\n')[0]}`, () => {
    const state = {...newSynced(text), ...row.given}
    const before = Bun.inspect(state, {depth: Infinity})
    const look = newLook(row.browser ?? text, row.file ?? text, row.look)
    const next = decide(state, looked({type: row.job}, look))
    expect(fmtEffect(next)).toBe(row.want)
    const {rawBase, paused, status} = next.state
    expect({
      rawBase,
      paused,
      problems: status?.problems.map(({msg}) => msg)
    }).toStrictEqual({
      rawBase: text,
      paused: undefined,
      problems: [],
      ...row.stored
    })
    // what it was given stays as it was.
    expect(Bun.inspect(state, {depth: Infinity})).toBe(before)
  })

for (const row of [
  {
    name: 'nothing changed since',
    browser: many,
    want: 'Apply\nhttps://t0/ T\n'
  },
  {
    name: 'a tab it never listed opened since',
    browser: `${many}https://new/ N\n`,
    want: 'Prompt Edit'
  }
])
  test(`decide(): an answer only approves, and with ${row.name}, the look after it leads to ${row.want.split('\n')[0]}`, () => {
    const {state, look} = newAsked()
    const key = confirmScope(state.pendingConfirm!)
    const {state: answered, effect} = decide(state, {
      type: 'Answer',
      key,
      ok: true
    })
    if (effect?.type !== 'Look') throw Error('no look')
    const next = decide(answered, {
      type: 'Looked',
      effect,
      look: {...look, snap: newLook(row.browser, '').snap}
    })
    expect(fmtEffect(next)).toBe(row.want)
  })

test('decide(): a Cancel for a question since changed, or answered, does nothing', () => {
  const {state} = newAsked()
  const key = confirmScope(state.pendingConfirm!)
  const answered: State = {...state, pendingConfirm: undefined}
  for (const [given, at] of [
    [state, 'older'],
    [answered, key]
  ] as const) {
    const next = decide(given, {type: 'Answer', key: at, ok: false})
    expect(next.state).toStrictEqual(given)
    expect(fmtEffect(next)).toBe('Nothing')
  }
  // or it would unlink the file.
  expect(
    decide(state, {type: 'Answer', key, ok: false}).state.handle
  ).toBeUndefined()
})

test("decide(): once nothing waits, the prompt window closing itself can't cancel a later question", () => {
  const {state} = newAsked()
  const shown = decide(state, {type: 'Opened', winID: 7}).state
  expect(shown.promptWinID).toBe(7)
  // the edit was undone, so there's nothing to ask.
  const look = newLook(many, many)
  const undone = decide(shown, looked({type: 'Check'}, look)).state
  expect(undone.pendingConfirm).toBeUndefined()
  expect(undone.promptWinID).toBeUndefined()
})

test('decide(): an edit refused, as a tab changed first, looks again with all as it was', () => {
  const {given, state, effect} = newApply(text)
  expect(state.rawBase).toBeUndefined()
  const next = decide(state, {type: 'Refused', effect})
  expect(next.effect).toMatchObject({
    type: 'Look',
    job: effect.job,
    last: effect.look
  })
  expect(next.state).toEqual(given)
})

test('decide(): a Restore whose write fails says why, with all else as it was', () => {
  const {effect, given, state} = newRestore()
  // so if a worker is stopped meanwhile, the next takes the file whole.
  expect(state.rawBase).toBeUndefined()
  const next = decide(state, {type: 'Failed', effect, msg: 'disk full'})
  expect(next.state).toEqual({
    ...given,
    status: {
      ...given.status!,
      problems: [{type: 'Failure', msg: 'disk full'}]
    }
  })
  expect(fmtEffect(next)).toBe('Nothing')
})

test('decide(): a Restore refused, as the file was saved first, looks again with all as it was', () => {
  const {effect, given, state} = newRestore()
  const next = decide(state, {type: 'Refused', effect})
  expect(next.state).toEqual(given)
  expect(fmtEffect(next)).toBe('Look Restore')
})

test("decide(): an edit undone with no window left isn't asked about, or Cancel would unlink the file", () => {
  const {state} = newAsked()
  const next = decide(state, looked({type: 'Check'}, newLook('', many)))
  expect(next.state.pendingConfirm).toBeUndefined()
  expect(fmtEffect(next)).toBe('Nothing')
})

test('decide(): a broken save undone with no window left clears its error', () => {
  const look = newLook(text, 'work\n', {isStill: true})
  const broken = decide(newSynced(text), looked({type: 'Return'}, look)).state
  expect(broken.status?.problems).toHaveLength(1)
  const next = decide(broken, looked({type: 'Check'}, newLook('', text)))
  expect(next.state.status?.problems).toStrictEqual([])
  expect(fmtEffect(next)).toBe('Nothing')
})

test("decide(): a window closed as an edit applied isn't written yet, as Chromium may be quitting", () => {
  const {state, effect} = newApply(`https://z/ Z\n\n${text}`)
  const {snap} = newLook('https://z/ Z\n', '')
  const next = decide(state, {
    type: 'Applied',
    effect,
    applied: {doc: effect.doc, snap, failures: [], urlsByTabID: new Map()},
    at: 6
  })
  // the write is refused while a window may be closing (see `Sync`), and both
  // had the edit, so the window is the browser's change since.
  expect(fmtEffect(next)).toStartWith('Write')
  expect(next.state.rawBase).toBe(effect.look.file.text)
})

test('decide(): an edit that partly fails pauses and says why in one state, still due', () => {
  const {state: given, effect} = newApply(text)
  const {snap} = effect.look
  const {state, effect: next} = decide(given, {
    type: 'Applied',
    effect,
    applied: {
      doc: effect.doc,
      snap,
      failures: [
        {
          op: {type: 'CreateTab', tab: 'new-0', win: 1, url: 'https://d/'},
          msg: 'refused'
        }
      ],
      urlsByTabID: new Map(snap.wins[0]!.tabs.map(tab => [tab.id, tab.url]))
    },
    at: 6
  })
  expect(next).toBeUndefined()
  expect(state.paused).toBe(true)
  expect(state.status?.problems).toStrictEqual([
    {type: 'Failure', msg: 'CreateTab https://d/: refused'}
  ])
  expect(state.rawBase).toBe(text)
})

test('decide(): a file that never holds still is taken as it is after a few looks', () => {
  const state = newSynced(many)
  const look = newLook(many, 'https://t0/ T\n')
  const effects = Array.from({length: maxLooks}, (_, i) =>
    fmtEffect(decide(state, looked({type: 'Return'}, {...look, num: i + 1})))
  )
  expect(effects).toStrictEqual([
    ...Array.from({length: maxLooks - 1}, () => 'Look Return'),
    'Prompt Edit'
  ])
})

test("decide(): what was seen of a file, or done to it, before another was picked isn't taken for that one's", () => {
  const {state, effect} = newApply(text)
  const picked = decide(state, {type: 'Pick'}).state
  const applied = {
    doc: effect.doc,
    snap: effect.look.snap,
    failures: [],
    urlsByTabID: new Map()
  }
  for (const ev of [
    looked({type: 'Return'}, effect.look),
    {type: 'Applied', effect, applied, at: 6},
    {type: 'Written', effect: newWrite(), stamp: effect.look.file.stamp},
    {type: 'Refused', effect},
    {type: 'Failed', effect: newWrite(), msg: 'disk full'}
  ] as const satisfies readonly SyncEvent[]) {
    const next = decide(picked, ev)
    expect(next.state).toBe(picked)
    expect(fmtEffect(next)).toBe('Look Start')
    expect(next.effect?.pick).toBe(picked.pick)
  }
})

/** the effect, and the text or question it's about. */
function fmtEffect(next: Readonly<Next>): string {
  const {effect, state} = next
  switch (effect?.type) {
    case 'Apply':
      return `Apply\n${serialize(effect.doc)}`
    case 'Write':
      return `Write\n${effect.text}`
    case 'Prompt':
      return `Prompt ${state.pendingConfirm?.origin.type}`
    case 'Look':
      return `Look ${effect.job.type}`
    case 'ClearBackups':
      return effect.type
    case undefined:
      return 'Nothing'
  }
}

/** a look taken for a job, of the file linked first. */
function looked(job: Readonly<Job>, look: Readonly<ReadLook>): SyncEvent {
  return {type: 'Looked', effect: {type: 'Look', job}, look}
}

/** an edit about to open a tab in the last window. */
function newApply(both: string): {given: State; state: State; effect: Apply} {
  const given = newSynced(both)
  const look = newLook(both, `${both}https://d/ D\n`)
  const {state, effect} = decide(given, looked({type: 'Return'}, look))
  if (effect?.type !== 'Apply') throw Error('nothing to apply')
  return {given, state, effect}
}

/** a browser start's question, about a file edited while it was closed. */
function newAsked(): {state: State; look: ReadLook} {
  const look = newLook(many, 'https://t0/ T\n', {isStill: true})
  const started = decide(newSynced(many), {type: 'Startup'}).state
  const {state} = decide(started, looked({type: 'Start'}, look))
  if (!state.pendingConfirm) throw Error('nothing asked')
  return {state, look}
}

/** both sides as these texts. */
function newLook(
  browser: string,
  file: string,
  part?: Readonly<Partial<FileLook>>
): ReadLook {
  const {wins, groups} = FakeBrowser.of(browser)
  return {
    at: 5,
    num: 1,
    snap: {
      // no text is no window, not one of a new tab, as it parses.
      wins: browser ? wins.map(win => ({...win, activeTabID: undefined})) : [],
      groups: [...groups].map(([id, group]) => ({id, ...group}))
    },
    opensFileURLs: true,
    backups: [],
    file: {
      text: file,
      // told apart by its text alone.
      stamp: {lastModified: 0, size: file.length, hash: file},
      name: 'linear.tabs',
      isStill: false,
      ...part
    },
    lostFilename: undefined
  }
}

/** an approved Restore… about to write the file. */
function newRestore(): {given: State; state: State; effect: Write} {
  const look: ReadLook = {
    ...newLook(text, text),
    backups: [
      {id: 1, savedAt: 1, filename: 'linear.tabs', text: 'https://old/ Old\n'}
    ]
  }
  const closingTabIDs = look.snap.wins[0]!.tabs.map(tab => tab.id)
  const given: State = {
    ...newSynced(text),
    approval: {hash: 'Restore 1', closingTabIDs}
  }
  const job: Job = {type: 'Restore', backupID: 1}
  const {state, effect} = decide(given, looked(job, look))
  if (effect?.type !== 'Write') throw Error('nothing to restore')
  return {given, state, effect}
}

/** the state once both sides hold the text. */
function newSynced(both: string): State {
  const linked: State = {
    handle: {} as FileSystemFileHandle,
    closedComments: new ClosedComments()
  }
  return decide(linked, looked({type: 'Start'}, newLook(both, both))).state
}

/** a write of an opened tab. */
function newWrite(): Write {
  const look = newLook(`${text}https://c/ C\n`, text)
  const {effect} = decide(newSynced(text), looked({type: 'Change'}, look))
  if (effect?.type !== 'Write') throw Error('nothing to write')
  return effect
}
