// each decision from plain values: no store, file, or browser to fake, and
// nothing to wait for. sync.test.ts covers what they add up to.
import {expect, test} from 'bun:test'
import type {Doc} from '../core/model.ts'
import {parse} from '../core/parse.ts'
import {serialize} from '../core/serialize.ts'
import {tabs} from '../test/examples.ts'
import {FakeBrowser} from '../test/fake-browser.ts'
import {ClosedComments} from './closed-comments.ts'
import {confirmScope} from './confirm-scope.ts'
import type {
  Apply,
  Job,
  Look,
  LookAt,
  Next,
  ReadLook,
  State,
  SyncEvent,
  Write
} from './decide.ts'
import {decide, maxLooks} from './decide.ts'
import {fingerprint} from './file.ts'

type Case = {
  name: string
  job: 'Change' | 'Check' | 'Return' | 'Start' | 'Resume'
  /** each side's text now, when not what they last agreed on. */
  browser?: string
  file?: string
  look?: Partial<ReadLook['file']>
  /** what's stored, when not as both sides agreed. */
  given?: Partial<State>
  /** what to do, and the text or question it's about. */
  want: string
  /** what's stored before doing it, when not as it was. */
  stored?: {rawBase?: string | undefined; paused?: true; problems?: string[]}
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
    name: 'an edit since the last one applied but failed to write back, as you may still be typing',
    job: 'Change',
    file: `${text}https://exa\n`,
    given: {stamp: undefined},
    want: 'Nothing'
  },
  {
    name: 'an edit you approved, which a worker stopped by an update left',
    job: 'Start',
    file: `${text}https://d/ D\n`,
    given: {stamp: undefined},
    want: `Apply\n${text}https://d/ D\n`,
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
    name: 'a browser start, with the file as last synced',
    job: 'Start',
    browser: 'https://t/ T\n',
    given: {
      commentsByTabID: undefined,
      rawBase: undefined,
      stamp: undefined,
      urlsByTabID: undefined
    },
    want: 'Write\nhttps://t/ T\n',
    stored: {rawBase: undefined}
  },
  {
    name: 'a browser start with every line open, the file edited since the last sync',
    job: 'Start',
    browser: `${text}https://d/ D2\n`,
    file: `${text}https://d/ D\n`,
    given: {
      commentsByTabID: undefined,
      rawBase: undefined,
      stamp: undefined,
      urlsByTabID: undefined
    },
    want: `Write\n${text}https://d/ D2\n`,
    // the browser took the edit, so a tab opened next counts as yours.
    stored: {rawBase: `${text}https://d/ D\n`}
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
    name: 'the last window closed, its tabs unknown since an update',
    job: 'Change',
    browser: '',
    given: {urlsByTabID: undefined},
    want: 'Nothing',
    stored: {rawBase: undefined}
  },
  {
    name: 'the last window closed, the file blank',
    job: 'Change',
    browser: '',
    file: '',
    given: {rawBase: ''},
    want: 'Nothing',
    stored: {rawBase: undefined}
  },
  {
    name: 'the last window closed, the file paused since it was picked',
    job: 'Change',
    browser: '',
    given: {paused: true, rawBase: undefined, urlsByTabID: undefined},
    want: 'Nothing',
    stored: {rawBase: undefined}
  },
  {
    name: 'the last window closed while paused, with the worker stopped',
    job: 'Resume',
    browser: '',
    given: {paused: true},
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

test("decide(): an edit asked about again, as its answer missed a tab, isn't by each browser change, or its window would keep taking focus", () => {
  const {state, look} = newAsked()
  const key = confirmScope(state.pendingConfirm!)
  const answered = decide(state, {type: 'Answer', key, ok: true})
  if (answered.effect?.type !== 'Look') throw Error('no look')
  const again = decide(answered.state, {
    type: 'Looked',
    effect: answered.effect,
    look: {...look, snap: newLook(`${many}https://new/ N\n`, '').snap}
  })
  expect(fmtEffect(again)).toBe('Prompt Edit')
  const {snap} = newLook(`${many}https://new/ N2\n`, '')
  const next = decide(again.state, looked({type: 'Change'}, {...look, snap}))
  expect(fmtEffect(next)).toBe('Nothing')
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

test('decide(): nor can it once Clear Backups… is answered, though deleting them leaves nothing to decide on', () => {
  const backup = {id: 1, savedAt: 1, filename: 'linear.tabs', text}
  const look = {...newLook(text, text), backups: [backup]}
  const asked = decide(newSynced(text), looked({type: 'ClearBackups'}, look))
  const shown = decide(asked.state, {type: 'Opened', winID: 7}).state
  const key = confirmScope(shown.pendingConfirm!)
  const {state, effect} = decide(shown, {type: 'Answer', key, ok: true})
  if (effect?.type !== 'Look') throw Error('no look')
  const next = decide(state, {type: 'Looked', effect, look})
  expect(fmtEffect(next)).toBe('ClearBackups')
  expect(next.state.promptWinID).toBeUndefined()
})

test("decide(): a picked file is new only until it's asked about, or each poll would bring its question forward", () => {
  const look = newLook(text, 'https://z/ Z\n', {isStill: true})
  const picked = decide(newSynced(text), {type: 'Pick'}).state
  const asked = decide(picked, {
    type: 'Looked',
    effect: {type: 'Look', job: {type: 'Start'}, pick: picked.pick},
    look
  }).state
  const {state} = decide(asked, {type: 'Opened', winID: 7})
  const {effect} = decide(state, {
    type: 'Looked',
    effect: {type: 'Look', job: {type: 'Check'}, pick: picked.pick},
    look
  })
  expect(effect).toMatchObject({type: 'Prompt', winID: 7, reask: 'Check'})
})

test("decide(): an edit after a browser start failed to write waits for your return, then wins whole, since a tab Chromium didn't open isn't one you closed", () => {
  const blank = 'https://t/ T\n'
  const {state, effect} = decide(
    decide(newSynced(text), {type: 'Startup'}).state,
    looked({type: 'Start'}, newLook(blank, text))
  )
  const failed = decide(state, {type: 'Failed', effect, msg: 'disk full'}).state
  const file = `${text}https://d/ D\n`
  const look = newLook(blank, file, {isStill: true})
  const changed = decide(failed, looked({type: 'Change'}, look))
  expect(fmtEffect(changed)).toBe('Nothing')
  const returned = decide(changed.state, looked({type: 'Return'}, look))
  expect(fmtEffect(returned)).toBe(`Apply\n${file}`)
})

test('decide(): in manual sync, a blank file picked is still filled if it changed just before its first write', () => {
  const given: State = {...newSynced(text), manualSyncOnly: true}
  const picked = decide(given, {type: 'Pick'}).state
  const look = newLook(text, '')
  const {state, effect} = decide(picked, {
    type: 'Looked',
    effect: {type: 'Look', job: {type: 'Start'}, pick: picked.pick},
    look
  })
  if (effect?.type !== 'Write') throw Error('nothing to write')
  const refused = decide(state, {type: 'Refused', effect})
  expect(refused.state).toEqual(picked)
  // a browser change may be the next to look, if a window closed just then.
  for (const job of [{type: 'Start'}, {type: 'Change'}] as const) {
    const begun = decide(refused.state, {type: 'Begin', job})
    if (begun.effect?.type !== 'Look') throw Error('no look')
    const next = decide(begun.state, {
      type: 'Looked',
      effect: begun.effect,
      look
    })
    // the last file's comments don't carry over.
    expect(fmtEffect(next)).toBe('Write\nhttps://a/ A\nhttps://b/ B\n')
  }
})

// c opened, and the worker stopped before storing what came of writing it.
for (const row of [
  {
    name: 'that landed is no edit, so a tab closed since stays closed',
    file: `${text}https://c/ C\n`,
    browser: text,
    want: `Write\n${text}`
  },
  {
    name: 'that landed is no edit at the next browser start, so a link stays open',
    file: `${text}https://c/ C\n`,
    browser: `${text}https://c/ C\nhttps://link/ L\n`,
    isStart: true,
    want: `Write\n${text}https://c/ C\nhttps://link/ L\n`
  },
  {
    name: 'that never landed is written again',
    file: text,
    browser: `${text}https://c/ C\n`,
    want: `Write\n${text}https://c/ C\n`
  },
  {
    name: 'that a save beat is merged with the save',
    file: `https://z/ Z\n${text}`,
    isStill: true,
    browser: `${text}https://c/ C\n`,
    want: `Apply\nhttps://z/ Z\n${text}https://c/ C\n`
  },
  {
    name: 'that landed only in part is looked at again, as a save in pieces is',
    file: 'https://a/ A\n',
    browser: `${text}https://c/ C\n`,
    want: 'Look Return'
  }
])
  test(`decide(): a stopped worker's write ${row.name}`, () => {
    const opened = newLook(`${text}https://c/ C\n`, text)
    const {state} = decide(newSynced(text), looked({type: 'Change'}, opened))
    const given = row.isStart ? decide(state, {type: 'Startup'}).state : state
    const job: Job = {type: row.isStart ? 'Start' : 'Return'}
    const look = newLook(row.browser, row.file, {isStill: row.isStill === true})
    const next = decide(given, looked(job, look))
    expect(fmtEffect(next)).toBe(row.want)
    // looked at once, it's settled, or the same text saved later would count.
    expect(next.state.writing).toBe(
      row.want.startsWith('Write')
        ? fingerprint(row.want.replace('Write\n', ''))
        : undefined
    )
  })

test("decide(): a write is known by its fingerprint alone, until it's stored as written", () => {
  const {effect, state} = newWrite()
  expect(state.writing).toBe(fingerprint(effect.text))
  const {stamp} = newLook('', effect.text).file
  const next = decide(state, {type: 'Written', effect, stamp})
  expect(next.state.writing).toBeUndefined()
})

test("decide(): a Restore…'s write isn't marked, since the browser has yet to take it", () => {
  expect(newRestore().state.writing).toBeUndefined()
})

for (const row of [
  {
    name: 'a new worker, in manual sync, which needs no file yet',
    job: 'Resume',
    given: {manualSyncOnly: true},
    want: 'unsaid'
  },
  {
    name: "a new worker, in manual sync, whose browser it hasn't met",
    job: 'Resume',
    given: {manualSyncOnly: true, urlsByTabID: undefined},
    want: 'said'
  },
  {
    name: 'a start, in manual sync',
    job: 'Start',
    given: {manualSyncOnly: true},
    want: 'said'
  },
  {name: 'a new worker', job: 'Resume', given: {}, want: 'said'}
] as const)
  test(`decide(): a file gone, or access to it lost, is ${row.want} by ${row.name}`, () => {
    const look = newLook(text, text)
    const lost: Look = {...look, file: undefined, lostFilename: 'linear.tabs'}
    const given: State = {...newSynced(text), ...row.given}
    const num = row.want === 'said' ? 1 : 0
    const {state} = decide(given, looked({type: row.job}, lost))
    expect(state.status?.problems).toHaveLength(num)
    // access is back.
    const back = decide(state, looked({type: 'Resume'}, look)).state
    expect(back.status).toMatchObject({filename: 'linear.tabs', problems: []})
    const effect: LookAt = {type: 'Look', job: {type: row.job}}
    const gone = decide(given, {type: 'Failed', effect, msg: 'gone'}).state
    expect(gone.status?.problems).toHaveLength(num)
  })

test('decide(): an edit refused, as a tab changed first, looks again with all as it was', () => {
  const {given, state, effect} = newApply(text)
  expect(state.rawBase).toBeUndefined()
  const next = decide(state, {type: 'Refused', effect})
  expect(next.effect).toMatchObject({
    type: 'Look',
    job: effect.job,
    // the file's looks start over, as it may be saved in pieces meanwhile.
    last: {...effect.look, num: 0, refusals: 1}
  })
  expect(next.state).toEqual(given)
})

test('decide(): turning off manual sync, refused as a tab changed first, leaves it on, since asking again may end in Cancel', () => {
  const look = newLook(text, 'https://a/ A\n', {isStill: true})
  const closingTabIDs = look.snap.wins[0]!.tabs.map(tab => tab.id)
  const given: State = {...newSynced(text), manualSyncOnly: true}
  const approval = {hash: look.file.stamp.hash, closingTabIDs}
  const job: Job = {type: 'EndManualSync', approval}
  const {state, effect} = decide(given, looked(job, look))
  if (effect?.type !== 'Apply') throw Error('nothing to apply')
  // off only once applied, so a worker stopped first leaves it on too.
  expect(state.manualSyncOnly).toBe(true)
  const next = decide(state, {type: 'Refused', effect})
  expect(next.state).toEqual(given)
  expect(fmtEffect(next)).toBe('Look EndManualSync')
})

test('decide(): turning off manual sync, its write refused as the file was saved first, leaves it on, since asking again may end in Cancel', () => {
  // a title, so there's nothing to ask, only to write.
  const look = newLook(text.replace('B', 'B2'), text)
  const given: State = {...newSynced(text), manualSyncOnly: true}
  const {state, effect} = decide(given, looked({type: 'EndManualSync'}, look))
  if (effect?.type !== 'Write') throw Error('nothing to write')
  expect(state.manualSyncOnly).toBe(false)
  const next = decide(state, {type: 'Refused', effect})
  expect(next.state.manualSyncOnly).toBe(true)
  expect(fmtEffect(next)).toBe('Look EndManualSync')
})

test("decide(): an approved Write File… refused, as only the file's time changed, writes without asking the same again", () => {
  const look = newLook(`${text}https://c/ C\n`, text)
  const job: Job = {type: 'Write'}
  const manual: State = {...newSynced(text), manualSyncOnly: true}
  const asked = decide(manual, looked(job, look)).state
  const key = confirmScope(asked.pendingConfirm!)
  const answered = decide(asked, {type: 'Answer', key, ok: true})
  if (answered.effect?.type !== 'Look') throw Error('no look')
  const approved = answered.effect.job
  const {state, effect} = decide(answered.state, looked(approved, look))
  if (effect?.type !== 'Write') throw Error('nothing to write')
  const refused = decide(state, {type: 'Refused', effect})
  expect(fmtEffect(refused)).toBe('Look Write')
  const {file} = look
  const touched = {...file, stamp: {...file.stamp, lastModified: 1}}
  const next = decide(
    refused.state,
    looked(approved, {...look, num: 2, file: touched})
  )
  expect(fmtEffect(next)).toBe(`Write\n${text}https://c/ C\n`)
})

test('decide(): a Restore… whose write failed asks again, as its answer was for that press', () => {
  const {effect, state} = newRestore()
  const {look} = effect
  const job: Job = {type: 'Restore', backupID: 1}
  const failed = decide(state, {type: 'Failed', effect, msg: 'disk full'}).state
  const pressed = decide(failed, {type: 'Begin', job}).state
  expect(fmtEffect(decide(pressed, looked(job, look)))).toBe('Prompt Restore')
})

test("decide(): in manual sync, a save only updates a question asked again, though the last answer covers what's left", () => {
  const file = 'https://a/ A\nhttps://d/ D\n'
  const given: State = {...newSynced(text), manualSyncOnly: true}
  // to a question that listed no tab closing.
  const approval = {hash: file, closingTabIDs: []}
  const asked = decide(
    given,
    looked({type: 'Read', approval}, newLook(text, file, {isStill: true}))
  ).state
  const {state} = decide(asked, {type: 'Opened', winID: 7})
  // the tab it asked about was closed by hand.
  const look = newLook('https://a/ A\n', file)
  const next = decide(state, looked({type: 'Check'}, look))
  expect(fmtEffect(next)).toBe('Prompt Read')
})

test('decide(): a Restore whose write fails says why, with all else as it was', () => {
  const {effect, given, state} = newRestore()
  // so if a worker is stopped meanwhile, nothing changed for the next.
  expect(state).toEqual(given)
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

test('decide(): an applied edit starts its counts over, as a save that lands on its write-back is another edit', () => {
  const {state, effect} = newApply(`https://z/ Z\n\n${text}`)
  const {snap} = newLook('https://z/ Z\n', '')
  const next = decide(state, {
    type: 'Applied',
    // refused twice, on its third look at the file.
    effect: {...effect, look: {...effect.look, num: 3, refusals: 2}},
    applied: {doc: effect.doc, snap, failures: [], urlsByTabID: new Map()},
    at: 6
  })
  if (next.effect?.type !== 'Write') throw Error('no write')
  expect(next.effect.look).toMatchObject({num: 0, refusals: 0})
})

test('decide(): an edit that partly fails pauses and says why in one state, still due', () => {
  const {state: given, effect} = newApply(text)
  const {snap} = effect.look
  const first = {...given, firstApplyPending: true}
  const {state, effect: next} = decide(first, {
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
  // so the next save is an edit like any other.
  expect(state.firstApplyPending).toBeUndefined()
})

test("decide(): an edit none of whose lines open, which closes the last window, leaves the next one open, since it's paused", () => {
  const file = 'javascript:x X\n'
  const look = newLook(text, file, {isStill: true})
  const given = newSynced(text)
  const {state, effect} = decide(given, looked({type: 'Return'}, look))
  if (effect?.type !== 'Apply') throw Error('nothing to apply')
  const op = {
    type: 'CreateWin',
    win: 'new-0',
    seed: {type: 'Open', tab: 'new-1', url: 'javascript:x'}
  } as const
  const none = newLook('', file)
  const paused = decide(state, {
    type: 'Applied',
    effect,
    applied: {
      doc: effect.doc,
      snap: none.snap,
      failures: [{op, msg: 'refused'}],
      urlsByTabID: new Map()
    },
    at: 6
  }).state
  // the edit's own closing.
  const closed = decide(paused, looked({type: 'Change'}, none)).state
  expect(closed.paused).toBe(true)
  const opened = newLook('https://mine/ M\n', file)
  for (const job of [{type: 'Change'}, {type: 'Return'}] as const)
    expect(fmtEffect(decide(closed, looked(job, opened)))).toBe('Nothing')
})

test("decide(): in manual sync, a save as Read File… applies is asked about once it's done", () => {
  const {effect, state} = newManualRead()
  const applied = decide(state, {
    type: 'Applied',
    effect,
    applied: {
      doc: effect.doc,
      // retitled, so there's something to write.
      snap: newLook(`${text.replace('B', 'B2')}https://d/ D\n`, '').snap,
      failures: [],
      urlsByTabID: new Map()
    },
    at: 6
  })
  if (applied.effect?.type !== 'Write') throw Error('nothing to write')
  const refused = decide(applied.state, {
    type: 'Refused',
    effect: applied.effect
  })
  const saved = newLook(
    `${text}https://d/ D\n`,
    `${text}https://d/ D\nhttps://e/ E\n`
  )
  if (refused.effect?.type !== 'Look') throw Error('no look')
  const next = decide(refused.state, looked(refused.effect.job, saved))
  expect(fmtEffect(next)).toBe('Prompt Read')
})

test('decide(): turning off manual sync, once applied, writes back as any sync does, so a save since merges', () => {
  const look = newLook(text, `${text}https://d/ D\n`, {isStill: true})
  const approval = {hash: look.file.stamp.hash, closingTabIDs: []}
  const given = {...newSynced(text), manualSyncOnly: true}
  const job: Job = {type: 'EndManualSync', approval}
  const {state, effect} = decide(given, looked(job, look))
  if (effect?.type !== 'Apply') throw Error('nothing to apply')
  const {effect: next} = decide(state, {
    type: 'Applied',
    effect,
    applied: {
      doc: effect.doc,
      // retitled, so there's something to write.
      snap: newLook(`${text.replace('B', 'B2')}https://d/ D\n`, '').snap,
      failures: [],
      urlsByTabID: new Map()
    },
    at: 6
  })
  expect(next).toMatchObject({type: 'Write', job: {type: 'Check'}})
})

test("decide(): in manual sync, a window closed as Read File… applied isn't written, as Chromium may be quitting", () => {
  const {effect, state} = newManualRead()
  const applied = decide(state, {
    type: 'Applied',
    effect,
    applied: {
      doc: newDoc('https://d/ D\n'),
      snap: newLook('https://d/ D2\n', '').snap,
      failures: [],
      urlsByTabID: new Map()
    },
    at: 6
  })
  // which waits while a window may be closing (see `Sync`).
  expect(applied.effect).toMatchObject({type: 'Write', job: {type: 'Check'}})
})

test("decide(): a save right after Restore… wrote the file asks before it closes a tab the question didn't list", () => {
  const {effect, state} = newRestore()
  const {hash} = newLook('', effect.text).file.stamp
  const stamp = {lastModified: 1, size: effect.text.length, hash}
  const written = decide(state, {type: 'Written', effect, stamp})
  if (written.effect?.type !== 'Look') throw Error('no look')
  const {job} = written.effect
  const saved = newLook(
    `${text}https://mine/ M\n`,
    `${effect.text}https://e/ E\n`,
    {isStill: true}
  )
  const next = decide(written.state, looked(job, saved))
  expect(fmtEffect(next)).toBe('Prompt Edit')
})

test("decide(): a paused edit isn't tried again on your return with no base, or the file would win whole and close a tab opened since", () => {
  const file = `${text}file:///x X\n`
  const started = decide(newSynced(text), {type: 'Startup'}).state
  const unopened = {...newLook(text, file), opensFileURLs: false}
  const paused = decide(started, looked({type: 'Start'}, unopened)).state
  expect(paused.paused).toBe(true)
  // you open the line's tab yourself, and another.
  const look = newLook(`${file}https://c/ C\n`, file, {isStill: true})
  const next = decide(paused, looked({type: 'Return'}, look))
  expect(fmtEffect(next)).toBe('Nothing')
  expect(next.state).toStrictEqual(paused)
})

test("decide(): a tab's URL isn't saved while no tab is known, or the next sync wouldn't wait for Chromium to restore the rest", () => {
  const started = decide(newSynced(text), {type: 'Startup'}).state
  const {state} = decide(started, {type: 'TabURL', tabID: 7, url: 'https://a/'})
  expect(state.urlsByTabID).toBeUndefined()
  const {effect} = decide(state, {type: 'Begin', job: {type: 'Change'}})
  expect(effect).toMatchObject({type: 'Look', settles: true})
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
    {type: 'Written', effect: newWrite().effect, stamp: effect.look.file.stamp},
    {type: 'Refused', effect},
    {type: 'Failed', effect: newWrite().effect, msg: 'disk full'}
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
function looked(job: Readonly<Job>, look: Readonly<Look>): SyncEvent {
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

/** Read File…, approved in manual sync, about to open a tab in the last window. */
function newManualRead(): {state: State; effect: Apply} {
  const look = newLook(text, `${text}https://d/ D\n`, {isStill: true})
  const approval = {hash: look.file.stamp.hash, closingTabIDs: []}
  const given = {...newSynced(text), manualSyncOnly: true}
  const {state, effect} = decide(given, looked({type: 'Read', approval}, look))
  if (effect?.type !== 'Apply') throw Error('nothing to apply')
  return {state, effect}
}

/** a browser start's question, about a file edited while it was closed. */
function newAsked(): {state: State; look: ReadLook} {
  const look = newLook(many, 'https://t0/ T\n', {isStill: true})
  const started = decide(newSynced(many), {type: 'Startup'}).state
  const {state} = decide(started, looked({type: 'Start'}, look))
  if (!state.pendingConfirm) throw Error('nothing asked')
  return {state, look}
}

function newDoc(from: string): Doc {
  const doc = parse(from)
  if (doc.type === 'Failed') throw Error("doesn't parse")
  return doc
}

/** both sides as these texts. */
function newLook(
  browser: string,
  file: string,
  part?: Readonly<Partial<ReadLook['file']>>
): ReadLook {
  const {wins, groups} = FakeBrowser.of(browser)
  return {
    at: 5,
    num: 1,
    refusals: 0,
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
  const given = newSynced(text)
  const approval = {hash: 'Restore 1', closingTabIDs}
  const job: Job = {type: 'Restore', backupID: 1, approval}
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
function newWrite(): {state: State; effect: Write} {
  const look = newLook(`${text}https://c/ C\n`, text)
  const {state, effect} = decide(
    newSynced(text),
    looked({type: 'Change'}, look)
  )
  if (effect?.type !== 'Write') throw Error('nothing to write')
  return {state, effect}
}
