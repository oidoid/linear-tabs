// what the sync decides, with nothing to await: from what's stored and a fresh
// look at the file and the browser, what to store next, and the one thing to do,
// if any. `Sync` does it, and what came of it is the next event, so whatever
// changed meanwhile is only something to look at again.
import type {ChangeOrigin} from '../core/ask.ts'
import {asksFirst} from '../core/ask.ts'
import type {Closing, Op, Opening} from '../core/diff.ts'
import {countMoves, diff, readClosing, readOpening} from '../core/diff.ts'
import type {Applied, OpFailure} from '../core/execute.ts'
import {listChanges, listTextChanges} from '../core/listing.ts'
import {tabsOf, withURLs} from '../core/match.ts'
import {forgetStaleTabs, merge, readSession} from '../core/merge.ts'
import type {Doc, ParseResult, Snap} from '../core/model.ts'
import {isBlank, parse} from '../core/parse.ts'
import {serialize} from '../core/serialize.ts'
import {mergeThreeWay} from '../core/three-way.ts'
import {isNewTab} from '../core/url.ts'
import {ClosedComments} from './closed-comments.ts'
import {confirmScope} from './confirm-scope.ts'
import type {FileRead, FileText} from './file.ts'
import {fingerprint} from './file.ts'
import type {
  Backup,
  Change,
  Confirmation,
  ConfirmOrigin,
  Problem,
  Stamp,
  Status,
  StoredValues
} from './store.ts'
import {forgetLink, pickFile} from './store.ts'

/** all the sync knows: what's stored, and closed tabs' comments, which aren't. */
export type State = StoredValues & {closedComments: ClosedComments}

/** the linked file as just read. */
export type FileLook = FileRead & {
  name: string
  /** it read the same a moment ago, so no editor is halfway through a save. */
  isStill: boolean
}

/** the browser and the linked file as just seen. */
export type Look = {
  /** epoch millis. */
  at: number
  /**
   * how many a run has taken since it last changed either side, or since its
   * edit was last refused.
   */
  num: number
  /** how many times a run's edit was refused since it last changed either side. */
  refusals: number
  snap: Snap
  /** whether Chromium opens `file:` tabs. */
  opensFileURLs: boolean
  /** newest first, for a button's job. */
  backups: Backup[]
  file: FileLook | undefined
  /** the linked file's, if Chromium dropped access to it. */
  lostFilename: string | undefined
}

/** a look that found the file, which may not be UTF-8. */
export type FoundLook = Look & {file: FileLook}

export type ReadLook = Look & {file: FileLook & FileText}

/** what a run is for, and the answer that began it, if one did. */
export type Job = JobKind & {approval?: Approval | undefined}

/**
 * Apply on a question: the file version or other scope it asked about, and the
 * browser tabs it listed closing. a tab opened since was never asked about, so
 * it asks again. never stored, so if the worker stops, the question still waits.
 */
export type Approval = {hash: string; closingTabIDs: number[]}

type JobKind =
  /**
   * sync on its own. a Change writes the browser's, and leaves a save for your
   * return, since you may still be editing. a Check reads a save. a Return does
   * too, brings a waiting question forward, and tries a paused edit again. a
   * Start does both, whatever it last saw. a Resume is a new worker's first, for
   * whatever a stopped one left.
   */
  | {type: 'Change' | 'Check' | 'Return' | 'Start' | 'Resume'}
  /** Apply on a file change's question, even if manual sync began since. */
  | {type: 'Edit' | 'FirstApply'}
  /** manual sync's buttons, and turning it off. */
  | {type: 'Read' | 'Write' | 'EndManualSync'}
  | {type: 'ClearBackups'}
  | RestoreJob
  /** the browser takes the backup's text, now in the file. */
  | {type: 'Restored'}

type RestoreJob = {type: 'Restore'; backupID: number}

export type SyncEvent =
  | {type: 'Begin'; job: Job}
  /** a page picked or created a file, now linked. */
  | {type: 'Pick'}
  /** the prompt page's Apply or Cancel on the question `confirmScope()` keys. */
  | {type: 'Answer'; key: string; ok: boolean}
  | {type: 'ShowQuestion' | 'Unlink'}
  | {type: 'WinRemoved'; winID: number}
  | {type: 'TabURL'; tabID: number; url: string}
  /** Chromium started, so no tab ID stored means anything now. */
  | {type: 'Startup'}
  | {type: 'Looked'; effect: LookAt; look: Look}
  | {type: 'Applied'; effect: Apply; applied: Applied; at: number}
  | {type: 'Written'; effect: Write; stamp: Stamp}
  /** what the effect was decided on is past, so it never began. */
  | {type: 'Refused'; effect: Apply | Write | Prompt}
  /** a prompt window opened. */
  | {type: 'Opened'; winID: number | undefined}
  /** doing the effect threw, or storing a decision did. */
  | {type: 'Failed'; effect: Effect | undefined; msg: string}

/** which file an effect is for, by `State.pick`, as `decide()` marks it. */
type ForFile = {pick?: number | undefined}

/** sees both sides as they are now. */
export type LookAt = ForFile & {
  type: 'Look'
  job: Job
  /** the look before, if any: waits first, so what's changing can finish. */
  last?: Look
  /** looks no further at a file not saved since this version. */
  known?: Stamp | undefined
  /** waits first for Chromium to restore its tabs. */
  settles?: boolean
}

/** makes the browser match the doc. refused if its tabs changed since. */
export type Apply = ForFile & {
  type: 'Apply'
  job: Job
  look: ReadLook
  doc: Doc
  /** the browser's text, if a conflict or a whole read drops some of it. */
  backup: string | undefined
  /** what's stored again if it's refused. */
  undo: StoredValues
}

/** replaces the file. refused if it was saved since. */
export type Write = ForFile & {
  type: 'Write'
  job: Job
  look: FoundLook
  text: string
  /** the text's, unless it's a backup's. */
  doc: Doc | undefined
  /** the text replaced, unless backups are disabled. */
  backup: string | undefined
  /** what's stored again if it's refused. */
  undo: StoredValues
}

/**
 * shows the question waiting in the prompt window, or a new one. refused if the
 * window was closed since.
 */
export type Prompt = ForFile & {
  type: 'Prompt'
  winID: number | undefined
  reask: Reask
  /** what asked, or none for Show Question. */
  job: Job | undefined
  /** what's stored again if it's refused: the question the window showed. */
  undo: StoredValues
}

export type Effect =
  LookAt | Apply | Write | Prompt | (ForFile & {type: 'ClearBackups'})

export type Next = {
  /** stored before the effect begins, so a worker stopped then leaves the truth. */
  state: State
  /** nothing more to do when undefined. */
  effect?: Effect | undefined
}

/**
 * how a question already shown shows again: brought forward, or left where it
 * is. an Update leaves it for a newer file version too, and never answers it.
 */
export type Reask = 'Focus' | 'Check' | 'Update'

/** the changes a question lists. */
type Changes = Pick<
  Confirmation,
  'closing' | 'opening' | 'lines' | 'firstApply'
>

/**
 * looks a run takes at a file that keeps changing, eg saved in pieces, before
 * it goes ahead anyway.
 */
export const maxLooks: number = 4
/**
 * times a run decides its edit again as tabs keep changing under it, eg a page
 * rewriting its URL on a timer, before it applies anyway. counted apart, or
 * they'd use up the looks, and a save in pieces would apply unfinished.
 */
export const maxRefusals: number = 3

const autoJobs: ReadonlySet<Job['type']> = new Set([
  'Change',
  'Check',
  'Return',
  'Start',
  'Resume'
])

const noChanges: Readonly<Changes> = {
  closing: undefined,
  opening: undefined,
  lines: [],
  firstApply: undefined
}

const noClosing: Readonly<Closing> = {tabs: [], wins: []}

/** what to store after an event, and what to do about it. */
export function decide(state: Readonly<State>, ev: Readonly<SyncEvent>): Next {
  // a page picked another file since, so what this saw or did was the last one's.
  const isPast = 'effect' in ev && ev.effect && ev.effect.pick !== state.pick
  const next = isPast ? begin(state, {type: 'Start'}) : step(state, ev)
  const {pick} = next.state
  if (next.effect) return {...next, effect: {...next.effect, pick}}
  const pendingConfirm = endsAnswer(ev)
    ? dropButtonAsk(next.state.pendingConfirm)
    : next.state.pendingConfirm
  // the prompt page closes its window once nothing waits, so the next question
  // opens its own, and isn't cancelled as this one goes.
  const promptWinID = pendingConfirm && next.state.promptWinID
  return {state: {...next.state, pendingConfirm, promptWinID}}
}

/** whether sync runs it on its own, rather than you by a button. */
export function isAuto(job: Readonly<Job>): boolean {
  return autoJobs.has(job.type)
}

/** whether no sync has seen the file since a page picked it. */
export function isNewPick(state: Readonly<StoredValues>): boolean {
  return state.firstApplyPending === true && state.status?.filename == null
}

/** whether a file change asked, not a button: its Cancel unlinks the file. */
export function cancelUnlinks(origin: Readonly<ConfirmOrigin>): boolean {
  return origin.type === 'Edit' || origin.type === 'FirstApply'
}

/** the file version a pending file-side question asks about, if any. */
export function fileAskHash(
  pending: Readonly<Confirmation> | undefined
): string | undefined {
  if (!pending) return
  const {hash, origin} = pending
  const isFileSide =
    cancelUnlinks(origin) ||
    origin.type === 'Read' ||
    origin.type === 'EndManualSync'
  return isFileSide ? hash : undefined
}

/** which manual read's question waits, while a window shows it. */
export function manualReadOrigin(
  state: Readonly<StoredValues>
): 'Read' | 'EndManualSync' | undefined {
  const type = state.pendingConfirm?.origin.type
  return state.promptWinID != null &&
    (type === 'Read' || type === 'EndManualSync')
    ? type
    : undefined
}

/**
 * whether a new question replaces the one waiting. a file edit's or first
 * apply's always does, since the file is safe only while its question waits,
 * and the button's question it drops changed nothing. a button's replaces only
 * a waiting one it asks again, eg as tabs change.
 */
export function replaces(
  next: Readonly<ConfirmOrigin>,
  waiting: Readonly<ConfirmOrigin>
): boolean {
  if (cancelUnlinks(next)) return true
  if (next.type === 'Restore' && waiting.type === 'Restore')
    return next.backupID === waiting.backupID
  return next.type === waiting.type
}

/**
 * whether an answer covers a question asked now: the same file text or other
 * scope, and only the tabs it listed closing, not one opened since. by tab ID,
 * since a page can retitle itself faster than anyone can answer.
 */
export function isApproved(
  approval: Readonly<Approval> | undefined,
  hash: string,
  closing: Readonly<Closing>
): boolean {
  return (
    approval?.hash === hash &&
    closing.tabs.every(tab => approval.closingTabIDs.includes(tab.id))
  )
}

/**
 * whether a read waits for the file to hold still before counting: a parse
 * error, or one that would close tabs, since an editor that truncates, then
 * writes, may be caught between, and a half-written file often parses.
 */
export function needsRecheck(
  result: Readonly<ParseResult>,
  snap: Readonly<Snap>
): boolean {
  return result.type === 'Failed' || readClosing(snap, result).tabs.length > 0
}

/**
 * whether Chromium restarted since the last sync with no start event, as when
 * the extension was off, or none yet, as on a slow start: no tab or window
 * synced then is still open. IDs count on past a restart rather than starting
 * over, and a TabURL saves a tab opened since, so replacing every tab isn't a
 * restart.
 */
export function isNewBrowser(
  synced: Readonly<Pick<StoredValues, 'gapsByWinID' | 'urlsByTabID'>>,
  snap: Readonly<Snap>
): boolean {
  const {gapsByWinID, urlsByTabID} = synced
  return (
    !!urlsByTabID?.size &&
    snap.wins.length > 0 &&
    !snap.wins.some(
      win =>
        gapsByWinID?.has(win.id) ||
        win.tabs.some(tab => urlsByTabID.has(tab.id))
    )
  )
}

/**
 * the status once Chromium drops file access: no file shown, and a problem,
 * so the badge says syncing stopped until Open File… allows it again. a
 * pause's own errors stay, since it does.
 */
export function lostAccessStatus(
  filename: string,
  prev: Readonly<Status> | undefined,
  paused: boolean
): Status {
  return {
    filename: undefined,
    lastSyncAt: prev?.lastSyncAt,
    problems: [
      {type: 'Failure', msg: lostAccessMsg(filename)},
      ...(paused ? withoutLostAccess(filename, prev?.problems ?? []) : [])
    ]
  }
}

/**
 * the browser has all of a version of the file, so nothing said of an older one
 * holds: no pause or question.
 */
function agree(state: Readonly<State>, version: Readonly<FileText>): State {
  const {status} = state
  return {
    ...state,
    stamp: version.stamp,
    rawBase: version.text,
    writing: undefined,
    firstApplyPending: undefined,
    paused: undefined,
    pendingConfirm: dropFileAsk(state.pendingConfirm),
    status: status?.problems.length ? {...status, problems: []} : status
  }
}

/**
 * an answer to the question waiting. one to a question since changed, eg
 * rebuilt closing another tab too, or since answered, eg by a double click or
 * the X, is ignored, so a stale Cancel never unlinks the file. Apply only
 * approves: what asked looks again, and `ask()` acts if that's all it asks now.
 * the question waits until then, so if this worker stops, it can be answered
 * again.
 */
function answer(state: Readonly<State>, key: string, ok: boolean): Next {
  const {pendingConfirm: waiting} = state
  if (!waiting || confirmScope(waiting) !== key) return {state}
  if (!ok) return {state: cancel(state)}
  const {closingTabIDs, hash, origin} = waiting
  const job: Job = {...origin, approval: {hash, closingTabIDs}}
  return {state, effect: {type: 'Look', job}}
}

/**
 * acts, if the job's answer is to this very question, or asks it: in the prompt
 * window open, brought forward unless a Check asks the same again, or a new one.
 * one it can't replace stays instead, and is brought forward.
 */
function ask(
  state: Readonly<State>,
  job: Readonly<Job>,
  asking: {
    readonly question: Readonly<Omit<Confirmation, 'closingTabIDs'>>
    readonly closing: Readonly<Closing>
    readonly act: Next
    /** the file version it's about, if any. */
    readonly stamp?: Stamp
  }
): Next {
  const {act, closing, question, stamp} = asking
  const {approval} = job
  const {pendingConfirm: waiting, promptWinID: winID} = state
  const {hash, origin} = question
  if (isApproved(approval, hash, closing)) return act
  const isAgain =
    job.type === 'Check' &&
    waiting?.origin.type === origin.type &&
    waiting.hash === hash
  // tabs answered for stay so, even ones not closing now, so pages that keep
  // changing their URLs can each ask again only once.
  const answeredTabIDs = approval?.hash === hash ? approval.closingTabIDs : []
  const closingTabIDs = [
    ...new Set([...answeredTabIDs, ...closing.tabs.map(tab => tab.id)])
  ]
  return {
    state:
      waiting && !replaces(origin, waiting.origin)
        ? state
        : {
            ...state,
            ...(stamp && {paused: undefined, stamp}),
            pendingConfirm: {...question, closingTabIDs}
          },
    effect: {
      type: 'Prompt',
      winID,
      reask: isUpdate(state, job) ? 'Update' : isAgain ? 'Check' : 'Focus',
      job,
      undo: {
        paused: state.paused,
        pendingConfirm: waiting,
        stamp: state.stamp
      }
    }
  }
}

/** looks at both sides, unless the job has nothing to do. */
function begin(state: Readonly<State>, job: Readonly<Job>): Next {
  const {pendingConfirm, rawBase, stamp, status, urlsByTabID} = state
  const isManual = state.manualSyncOnly === true
  if (!isAuto(job)) {
    const isMoot =
      !isManual &&
      (job.type === 'Read' ||
        job.type === 'Write' ||
        job.type === 'EndManualSync')
    if (isMoot) return {state}
    return {state, effect: {type: 'Look', job}}
  }
  if (!state.handle) return {state}
  // whatever the job, even in manual sync, which fills a blank file.
  if (isNewPick(state)) return {state, effect: {type: 'Look', job}}
  const isRead = job.type === 'Check' || job.type === 'Return'
  // nothing syncs on its own, but a question about reading the file lists it as
  // it is now, and a start matches its comments.
  if (isManual && (isRead ? !manualReadOrigin(state) : job.type === 'Change'))
    return {state}
  const isWaiting =
    !isManual &&
    ((job.type === 'Return' && state.paused) ||
      fileAskHash(pendingConfirm) != null ||
      // access was lost, and may be back.
      status?.filename == null)
  return {
    state,
    effect: {
      type: 'Look',
      job,
      known: isRead && !isWaiting ? stamp : undefined,
      // nothing's known of this browser's tabs, so it may just have started.
      settles: rawBase == null && urlsByTabID == null
    }
  }
}

/**
 * the question unanswered, as by its window's X: an edit's or first apply's
 * Cancel unlinks the file, and any other changes nothing.
 */
function cancel(state: Readonly<State>): State {
  const {pendingConfirm: waiting} = state
  return waiting && cancelUnlinks(waiting.origin)
    ? unlink(state)
    : {...state, pendingConfirm: undefined}
}

/**
 * asks to delete every backup, by their IDs, so an answer to an older list, eg
 * before another was saved, asks again.
 */
function clearBackups(
  state: Readonly<State>,
  job: Readonly<Job>,
  backups: readonly Backup[]
): Next {
  if (!backups.length) return {state}
  return ask(state, job, {
    question: {
      ...noChanges,
      hash: `ClearBackups ${backups.map(({id}) => id).join(' ')}`,
      origin: {type: 'ClearBackups', count: backups.length}
    },
    closing: noClosing,
    act: {
      state: {
        ...state,
        // nothing comes of the effect to decide on, so the question, and the
        // window that closes as nothing waits, go here (see `decide()`).
        pendingConfirm: undefined,
        promptWinID: undefined,
        closedComments: new ClosedComments()
      },
      effect: {type: 'ClearBackups'}
    }
  })
}

/**
 * a change's size for asking: a blank window alone doesn't ask (core/ask.ts).
 */
function countChange(change: Readonly<Closing> | Readonly<Opening>): Change {
  return {
    tabs: change.tabs.length,
    wins: change.wins.filter(win => !win.blank).length
  }
}

function countTabs(doc: Readonly<Doc>): number {
  return doc.wins.flatMap(tabsOf).length
}

function describeFailure(failure: Readonly<OpFailure>): string {
  const op = failure.op
  const url = readOpenedURL(op)
  return `${op.type}${url ? ` ${url}` : ''}: ${failure.msg}`
}

/**
 * forgets a button's question once its answer led to nothing more, whether it's
 * done, moot, or failed, since the button is there to press again. a file
 * change's waits until the file applies or pauses, since until then only its
 * question keeps tabs it never listed from closing.
 */
function dropButtonAsk(
  pending: Confirmation | undefined
): Confirmation | undefined {
  return pending && cancelUnlinks(pending.origin) ? pending : undefined
}

/**
 * forgets a file-side question once a file version applies or pauses: it's
 * moot, and its Cancel would unlink the file just synced.
 */
function dropFileAsk(
  pending: Confirmation | undefined
): Confirmation | undefined {
  return fileAskHash(pending) == null ? pending : undefined
}

/**
 * whether what came of an answer's work is in. not of its Prompt, which asks
 * anew.
 */
function endsAnswer(ev: Readonly<SyncEvent>): boolean {
  const effect = 'effect' in ev ? ev.effect : undefined
  return (
    effect != null &&
    effect.type !== 'Prompt' &&
    'job' in effect &&
    effect.job.approval != null
  )
}

/**
 * `forgetBase()`, before a change an answer began, if one did. cut short, what's
 * left asks again, however small, since nothing tells a tab opened since from
 * one the question listed. in manual sync, nothing goes on by itself, and a
 * blank file always asks.
 */
function forgetAskedBase(
  state: Readonly<State>,
  job: Readonly<Job>,
  text: string
): State {
  const asks = job.approval && !state.manualSyncOnly && !isBlank(text)
  return {...forgetBase(state), ...(asks && {firstApplyPending: true})}
}

/** neither side is known to have what the other last did. */
function forgetBase(state: Readonly<State>): State {
  return {
    ...state,
    paused: undefined,
    rawBase: undefined,
    stamp: undefined,
    syncedHash: undefined
  }
}

/** no tab ID stored means anything now. */
function forgetBrowser(state: Readonly<State>): State {
  return {
    ...forgetWins(state),
    // so the file is read whatever it is.
    stamp: undefined,
    closedComments: new ClosedComments()
  }
}

/**
 * no window left isn't every tab closed: Chromium may be quitting, or running
 * on, eg for a site's popup or an incognito window. the file keeps that window's
 * tabs, and the next to open is a browser start.
 */
function forgetWins(state: Readonly<State>): State {
  return {
    ...state,
    rawBase: undefined,
    paused: undefined,
    commentsByTabID: undefined,
    gapsByWinID: undefined,
    urlsByTabID: undefined
  }
}

/** whether it only has manual sync's question list the file as it is now. */
function isUpdate(state: Readonly<State>, job: Readonly<Job>): boolean {
  return state.manualSyncOnly === true && isAuto(job)
}

/** what a question lists of the browser coming to match a doc. */
function listChange(
  snap: Readonly<Snap>,
  doc: Readonly<Doc>,
  filename: string
): Changes {
  return {
    // the question names every side that changes, not just the big one.
    closing: toChange(readClosing(snap, doc)),
    opening: toChange(readOpening(snap, doc)),
    lines: listChanges(snap, doc),
    firstApply: {filename, moves: countMoves(snap, doc)}
  }
}

function lostAccessMsg(filename: string): string {
  return `Chromium dropped access to ${filename}. Open File… to allow it again.`
}

/**
 * manual sync's start: matches the file's comments and gaps to the browser,
 * changing neither, so a later Write File… keeps them even for a tab that has
 * since changed URL.
 */
function match(state: Readonly<State>, look: Readonly<ReadLook>): State {
  const doc = readDoc(look.file.text)
  return doc ? {...state, ...readSession(doc, look.snap, new Map())} : state
}

/**
 * the file's doc with the browser's changes since the last sync merged in,
 * and the browser's text to back up when a conflict dropped one of them.
 * with no base, the file wins whole, and any tab it closes but a new tab
 * counts as dropped, since you may have opened it since the browser started.
 */
function mergeBrowser(
  state: Readonly<State>,
  fileDoc: Readonly<Doc>,
  snap: Readonly<Snap>
): {doc: Doc; lost: string | undefined} {
  // no window left isn't every tab closed (see `forgetWins()`).
  const baseDoc = snap.wins.length ? readDoc(state.rawBase) : undefined
  if (!baseDoc)
    return {doc: fileDoc, lost: readLost(state, fileDoc, snap, undefined)}
  const browser = mergeText(state, snap, baseDoc)
  const {doc, isLossy} = mergeDocs(baseDoc, fileDoc, browser.doc)
  // if the merge ever doesn't parse, the file wins whole.
  return {
    doc: doc ?? fileDoc,
    lost: !doc || isLossy ? browser.text : undefined
  }
}

/**
 * merges each side's changes since base, in the file's line endings and final
 * newline. lossy when a conflict dropped a browser change. the merge keeps to
 * what parses, so doc is undefined only if it ever doesn't.
 */
function mergeDocs(
  base: Readonly<Doc>,
  file: Readonly<Doc>,
  browser: Readonly<Doc>
): {doc: Doc | undefined; isLossy: boolean} {
  const {lines, lost} = mergeThreeWay(
    readLines(base, file),
    readLines(file, file),
    readLines(browser, file)
  )
  const doc = readDoc(lines.map(ln => `${ln}\n`).join(''))
  return {
    doc: doc && {...doc, eol: file.eol, eof: file.eof},
    isLossy: lost.length > 0
  }
}

/** what the browser would write, given the file's doc. */
function mergeText(
  state: Readonly<State>,
  snap: Readonly<Snap>,
  prev: Readonly<Doc> | undefined
): {doc: Doc; text: string} {
  const {closedComments, commentsByTabID, gapsByWinID} = state
  const doc = merge(
    prev,
    snap,
    closedComments.putBack(prev, snap, commentsByTabID ?? new Map()),
    gapsByWinID ?? new Map()
  )
  return {doc, text: serialize(doc)}
}

/** the last sync time stays, since a pause or an error stopped this one. */
function notSynced(state: Readonly<State>, problems: Problem[]): Status {
  const {status} = state
  return {
    filename: status?.filename,
    lastSyncAt: status?.lastSyncAt,
    problems
  }
}

/** the browser took the edit, or what it could of it. */
function onApplied(
  asked: Readonly<State>,
  effect: Readonly<Apply>,
  since: {readonly applied: Readonly<Applied>; readonly at: number}
): Next {
  // not before, or a worker stopped first would leave it off, its question
  // unanswered.
  const given =
    effect.job.type === 'EndManualSync'
      ? {...asked, manualSyncOnly: false}
      : asked
  const {doc, failures, snap, urlsByTabID} = since.applied
  const look = {...effect.look, at: since.at, num: 0, refusals: 0, snap}
  const {file} = look
  const state = {...given, ...readSession(doc, snap, urlsByTabID)}
  if (!failures.length) {
    // what's left is to write what only the browser had. on its own, whatever
    // the job, so it waits if a window just closed. in manual sync, nothing
    // would write it later, so there it only waits if one of the edit's tabs
    // closed too.
    const isWhole = countTabs(doc) === countTabs(effect.doc)
    const job: Job =
      given.manualSyncOnly && isWhole ? effect.job : {type: 'Check'}
    return toFile({...state, rawBase: file.text}, job, look, doc)
  }
  const problems: Problem[] = failures.map(failure => ({
    type: 'Failure',
    msg: describeFailure(failure)
  }))
  const paused = pause(
    {
      ...state,
      firstApplyPending: undefined,
      rawBase: readAppliedText(doc, file.text, since.applied)
    },
    file,
    problems
  )
  if (!state.manualSyncOnly) return {state: paused}
  // in manual sync, there's nothing to pause.
  const status = {filename: file.name, lastSyncAt: look.at, problems}
  return {state: {...paused, paused: undefined, status}}
}

/** what a job does about the file and browser as they are now. */
function onLooked(
  given: Readonly<State>,
  job: Readonly<Job>,
  look: Readonly<Look>
): Next {
  if (job.type === 'ClearBackups') return clearBackups(given, job, look.backups)
  if (job.type === 'Resume') return resume(given, look)
  const {file, lostFilename, snap} = look
  const {paused, status} = given
  const isManual = given.manualSyncOnly === true
  // even while the file can't be read, or its question waits.
  if (job.type === 'Change' && !isManual && !snap.wins.length) {
    // an edit none of whose lines opened closed that window itself, and if the
    // next one counted as a start, trying the edit again would close it too.
    const isUnopened = paused && given.rawBase != null && isBlank(given.rawBase)
    return {state: isUnopened ? given : forgetWins(given)}
  }
  if (!file) {
    if (lostFilename == null)
      return {
        state:
          job.type === 'EndManualSync'
            ? {...given, manualSyncOnly: false}
            : given
      }
    // manual sync stays on, or the file would change your tabs unasked later.
    const lost = lostAccessStatus(lostFilename, status, paused === true)
    return {state: {...given, status: lost}}
  }
  const {text} = file
  if (text == null) {
    if (job.type !== 'Restore') return {state: given}
    // a question about the text lost would hold this one back, and can't apply.
    const pendingConfirm = dropFileAsk(given.pendingConfirm)
    return restore({...given, pendingConfirm}, job, {...look, file})
  }
  const read: ReadLook = {...look, file: {...file, text}}
  let state = recallWrite(given, read.file)
  if (isNewPick(state)) return pick(state, read)
  if (status?.filename == null) {
    // access is back, so its error goes.
    const problems = withoutLostAccess(file.name, status?.problems ?? [])
    const known = {...notSynced(given, problems), filename: file.name}
    state = {...state, status: known}
  }
  switch (job.type) {
    case 'Change':
      return isManual ? {state} : sync(state, job, read)
    case 'Start':
      return isManual ? {state: match(state, read)} : sync(state, job, read)
    case 'Check':
    case 'Return':
      if (!isManual) return sync(state, job, read)
      return manualReadOrigin(state) ? readFile(state, job, read) : {state}
    case 'Edit':
    case 'FirstApply':
      return sync(state, job, read)
    case 'Read':
    case 'EndManualSync':
    case 'Restored':
      return readFile(state, job, read)
    case 'Write':
      return writeFile(state, job, read)
    case 'Restore':
      return restore(state, job, read)
  }
}

/** an effect that came too late: looks again, and decides anew. */
function onRefused(
  given: Readonly<State>,
  effect: Readonly<Apply> | Readonly<Write> | Readonly<Prompt>
): Next {
  const state: State = {...given, ...effect.undo}
  if (effect.type === 'Write') {
    const {job, look} = effect
    // a save landing as the browser is written is read at once, and merged.
    const isMerged = job.type === 'Change' || job.type === 'Restored'
    const next: Job = isMerged ? {type: 'Check'} : job
    return {state, effect: {type: 'Look', job: next, last: look}}
  }
  if (effect.type === 'Apply') {
    const {job, look} = effect
    // the file's looks start over, since it may have been saved again meanwhile.
    const last = {...look, num: 0, refusals: look.refusals + 1}
    return {state, effect: {type: 'Look', job, last}}
  }
  const {job} = effect
  const closed: State = {...state, promptWinID: undefined}
  if (!job) return {state: closed, effect: show(closed)}
  // Apply came before its X.
  if (job.approval) return {state: closed, effect: {type: 'Look', job}}
  // closed by its X, which cancels what it showed, and a click racing it.
  const isCancelled = state.pendingConfirm && !isAuto(job)
  return {
    state: cancel(closed),
    effect: isCancelled ? undefined : {type: 'Look', job}
  }
}

function onWritten(
  state: Readonly<State>,
  effect: Readonly<Write>,
  stamp: Readonly<Stamp>
): Next {
  const {doc, job, look, text} = effect
  if (doc) return {state: synced(state, {doc, look, text}, stamp)}
  // a rollback: the browser's changes since go, as the question listed, so
  // whoever reads the file next takes it whole. already approved, so that
  // doesn't ask again.
  const closingTabIDs = job.approval?.closingTabIDs ?? []
  const approval = {hash: stamp.hash, closingTabIDs}
  // the file's errors went with its text. its name is kept, or a file no sync
  // could read since it was picked would count as just picked, and ask again.
  const status = {...notSynced(state, []), filename: look.file.name}
  return {
    state: {
      ...forgetAskedBase(state, job, text),
      pendingConfirm: undefined,
      status
    },
    effect: {type: 'Look', job: {type: 'Restored', approval}}
  }
}

/**
 * stops at this version, changing neither side, until it's saved again. what's
 * wrong is always said along with it.
 */
function pause(
  state: Readonly<State>,
  file: Readonly<FileLook>,
  problems: Problem[]
): State {
  return {
    ...state,
    stamp: file.stamp,
    paused: true,
    pendingConfirm: dropFileAsk(state.pendingConfirm),
    status: notSynced(state, problems)
  }
}

/** a file's first look since a page picked it. */
function pick(given: Readonly<State>, look: Readonly<ReadLook>): Next {
  const {file, snap} = look
  // quitting right after. the next window to open looks at it again.
  if (!snap.wins.length) return {state: given}
  const state: State = {
    ...given,
    status: {filename: file.name, lastSyncAt: undefined, problems: []},
    closedComments: new ClosedComments()
  }
  const job: Job = {type: 'Start'}
  if (isBlank(file.text)) {
    // as Create File… makes, with nothing to lose, so it's filled even in manual
    // sync, or by the next browser change or start if that fails.
    const {hash} = file.stamp
    const blank = {...state, stamp: file.stamp, syncedHash: hash}
    const next = toFile(blank, job, look, undefined)
    if (next.effect?.type !== 'Write') return next
    // if it changes first, it's looked at again as just picked.
    const {firstApplyPending, stamp, status, syncedHash} = given
    const undo = {
      ...next.effect.undo,
      firstApplyPending,
      stamp,
      status,
      syncedHash
    }
    return {...next, effect: {...next.effect, undo}}
  }
  // nothing syncs until Read File… or Write File….
  if (state.manualSyncOnly)
    return {state: {...match(state, look), firstApplyPending: undefined}}
  return sync(state, job, look)
}

/**
 * the file's text, but for what didn't apply, as the browser has it: what's
 * left to do still counts as the file's change, and a tab opened by hand
 * meanwhile as yours.
 */
function readAppliedText(
  doc: Readonly<Doc>,
  text: string,
  applied: Readonly<Pick<Applied, 'snap' | 'urlsByTabID'>>
): string {
  const {snap, urlsByTabID} = applied
  const wins = snap.wins.map(win => ({
    ...win,
    tabs: win.tabs.filter(tab => urlsByTabID.has(tab.id))
  }))
  const took = withURLs({...snap, wins}, urlsByTabID)
  const {commentsByTabID, gapsByWinID} = readSession(doc, took, new Map())
  const tookDoc = merge(doc, took, commentsByTabID, gapsByWinID)
  // it parsed to be applied.
  const base = mergeDocs(doc, readDoc(text)!, tookDoc)
  return serialize(base.doc ?? tookDoc)
}

/** what `forgetAskedBase()` changes, to store again if it needn't have. */
function readBase(state: Readonly<State>): StoredValues {
  const {firstApplyPending, paused, rawBase, stamp, syncedHash} = state
  return {firstApplyPending, paused, rawBase, stamp, syncedHash}
}

/** text's doc, or none if it doesn't parse. */
function readDoc(text: string | undefined): Doc | undefined {
  const result = text == null ? undefined : parse(text)
  return result?.type === 'Doc' ? result : undefined
}

/**
 * file to browser, once the file holds still and any question is answered, with
 * the browser's changes since the last sync merged in, then browser to file.
 */
function readFile(
  given: Readonly<State>,
  job: Readonly<Job>,
  look: Readonly<ReadLook>
): Next {
  const {file, snap} = look
  const {hash, lastModified} = file.stamp
  const {approval} = job
  const {pendingConfirm: waiting, stamp} = given
  const isAnswered = approval?.hash === hash
  const isAsked = fileAskHash(waiting) === hash
  // by its time too, since a save of the same text tries a paused edit again.
  const isSeen = stamp?.hash === hash && stamp.lastModified === lastModified
  const result = parse(file.text)
  // text already answered for is whole, and rechecking would leave a tab more
  // time to open after Apply. a waiting question's next save updates it again.
  if (
    !isUpdate(given, job) &&
    !isAnswered &&
    !isSeen &&
    !file.isStill &&
    look.num < maxLooks &&
    needsRecheck(result, snap)
  )
    return {state: given, effect: {type: 'Look', job, last: look}}
  if (result.type === 'Failed') {
    // eg saved mid-edit: the question keeps its list until a save parses, and
    // Apply before then reports the error.
    if (isUpdate(given, job)) return {state: {...given, stamp: file.stamp}}
    const lines = file.text.split(/\r?\n/)
    const problems: Problem[] = result.errors.map(err => ({
      type: 'Parse',
      ...err,
      text: lines[err.line - 1] ?? ''
    }))
    return {state: pause(given, file, problems)}
  }
  const state: State = {
    ...given,
    closedComments: given.closedComments.onRead(readDoc(given.rawBase), result)
  }
  const origin: ChangeOrigin =
    job.type === 'Read' || job.type === 'EndManualSync'
      ? job.type
      : ((isUpdate(state, job) ? manualReadOrigin(state) : undefined) ??
        // a picked file's first change came from Open File…, a button.
        (state.firstApplyPending && job.type !== 'Restored'
          ? 'FirstApply'
          : 'Edit'))
  // a Restore… just backed up the text it replaced, so a browser that matched
  // it reads the same, comments and all, and isn't backed up twice.
  const prevText =
    job.type === 'Restored' ? look.backups[0]?.text : state.rawBase
  // a button's read takes the file whole.
  const {doc, lost} =
    origin === 'Edit' && job.type !== 'Restored'
      ? mergeBrowser(state, result, snap)
      : {doc: result, lost: readLost(state, result, snap, readDoc(prevText))}
  const ops = diff(snap, doc)
  // a pause no edit would fix, eg by a move refused while you dragged a tab, is
  // tried again on returning, unless that opens a tab. a line that can't open
  // waits for a save instead, since trying it on each return could open it, eg
  // in another app, over and over.
  if (
    job.type === 'Return' &&
    isSeen &&
    !isAsked &&
    (state.rawBase == null || ops.some(op => readOpenedURL(op) != null))
  )
    return {state: given}
  const refusedURLs = readRefusedURLs(ops, look)
  if (refusedURLs.length) {
    const problems: Problem[] = refusedURLs.map(url => ({
      type: 'FileURL',
      msg:
        `Can't open ${url} until "Allow access to file URLs" is on. Turn ` +
        'it on with Open Extension Details, or remove the line.'
    }))
    return {state: pause(state, file, problems)}
  }
  const act: Next = ops.length
    ? {
        // the tabs opened so far would merge as your own and open twice.
        state: forgetAskedBase(state, job, file.text),
        effect: {
          type: 'Apply',
          job,
          look,
          doc,
          backup: state.disableBackups ? undefined : lost,
          undo: readBase(state)
        }
      }
    : toFile(
        {
          ...state,
          ...(job.type === 'EndManualSync' && {manualSyncOnly: false}),
          ...readSession(doc, snap, new Map()),
          rawBase: file.text
        },
        job,
        look,
        doc
      )
  const closing = readClosing(snap, doc)
  const closingTabIDs = closing.tabs.map(tab => tab.id)
  // by the first list, not the last, or reading the file twice would close a tab
  // opened since without an answer. so would a save just after a Restore….
  const firstTabIDs =
    (isAsked
      ? waiting?.firstTabIDs
      : job.type === 'Restored'
        ? approval?.closingTabIDs
        : undefined) ?? closingTabIDs
  const asks =
    // an answer that missed a tab asks again, however little is left to do.
    isAnswered ||
    // nor is a save that leaves nothing to change an answer.
    isUpdate(state, job) ||
    closingTabIDs.some(id => !firstTabIDs.includes(id)) ||
    asksFirst(
      origin,
      {
        closing: countChange(closing),
        opening: countChange(readOpening(snap, doc)),
        ops: ops.length,
        isFileBlank: isBlank(file.text)
      },
      {dontAskBigApplies: state.dontAskBigApplies === true}
    )
  if (!asks) return act
  const changes = listChange(snap, doc, file.name)
  return ask(state, job, {
    question: {
      ...changes,
      hash,
      firstApply: origin === 'Edit' ? undefined : changes.firstApply,
      origin: {type: origin, filename: file.name},
      firstTabIDs
    },
    closing,
    act,
    stamp: file.stamp
  })
}

/** a doc's lines in another's indent, so both sides' lines compare. */
function readLines(doc: Readonly<Doc>, like: Readonly<Doc>): string[] {
  const text = serialize({...doc, indent: like.indent, eol: '\n'})
  return text ? text.replace(/\n$/, '').split('\n') : []
}

/**
 * the browser's text to back up before it takes a doc whole, if that closes any
 * tab but a new tab.
 */
function readLost(
  state: Readonly<State>,
  doc: Readonly<Doc>,
  snap: Readonly<Snap>,
  prev: Readonly<Doc> | undefined
): string | undefined {
  return readClosing(snap, doc).tabs.some(tab => !isNewTab(tab.url))
    ? mergeText(state, snap, prev).text
    : undefined
}

function readOpenedURL(op: Readonly<Op>): string | undefined {
  if (op.type === 'CreateTab') return op.url
  if (op.type === 'CreateWin' && op.seed.type === 'Open') return op.seed.url
  return undefined
}

/**
 * the `file:` URLs that ops would open and Chromium would refuse. looked for
 * first, since by the time it refuses, the rest has applied.
 */
function readRefusedURLs(ops: readonly Op[], look: Readonly<Look>): string[] {
  if (look.opensFileURLs) return []
  return ops
    .map(readOpenedURL)
    .filter(url => url != null)
    .filter(url => url.startsWith('file:'))
}

/**
 * settles a write a stopped worker began, or one that failed: if the file holds
 * its text, both sides had that, so it's no edit of yours. if not, it never
 * landed, or you saved since, and the file counts as it would have. with no
 * base, eg at a browser start, there's still none (see `toFile()`).
 */
function recallWrite(state: Readonly<State>, file: Readonly<FileText>): State {
  const {rawBase, writing} = state
  if (writing == null) return state
  const settled = {...state, writing: undefined}
  if (fingerprint(file.text) !== writing) return settled
  return {
    ...settled,
    rawBase: rawBase == null ? undefined : file.text,
    syncedHash: file.stamp.hash
  }
}

/** asks to make the file and browser a backup's, whatever they hold now. */
function restore(
  state: Readonly<State>,
  job: Readonly<RestoreJob>,
  look: Readonly<FoundLook>
): Next {
  const {file, snap} = look
  const notUTF8 = file.text == null
  const backup = look.backups.find(({id}) => id === job.backupID)
  if (!backup) return {state}
  const doc = readDoc(backup.text)
  const refusedURLs = doc ? readRefusedURLs(diff(snap, doc), look) : []
  if (refusedURLs.length) {
    const status = notSynced(state, [
      // a pause's own errors stay, since it does.
      ...(state.status?.problems ?? []).filter(({type}) => type !== 'Failure'),
      ...refusedURLs.map(url => ({
        type: 'Failure' as const,
        msg:
          `Can't restore the backup, since ${url} can't open until "Allow ` +
          'access to file URLs" is on. Turn it on with Open Extension ' +
          'Details, then restore again.'
      }))
    ])
    return {state: {...state, status}}
  }
  return ask(state, job, {
    question: {
      ...(doc ? listChange(snap, doc, file.name) : noChanges),
      // what can't be backed up is replaced only as it was when asked about.
      hash: `Restore ${backup.id}${notUTF8 ? ` ${file.stamp.hash}` : ''}`,
      origin: {
        type: 'Restore',
        backupID: backup.id,
        savedAt: backup.savedAt,
        filename: file.name,
        parses: doc != null,
        backsUp: !state.disableBackups,
        notUTF8
      }
    },
    closing: doc ? readClosing(snap, doc) : noClosing,
    act: {
      state,
      effect: {
        type: 'Write',
        job,
        look,
        text: backup.text,
        doc: undefined,
        backup: state.disableBackups ? undefined : file.text,
        undo: {}
      }
    }
  })
}

/** whatever a stopped worker left, which is a browser change at most. */
function resume(given: Readonly<State>, look: Readonly<Look>): Next {
  const {commentsByTabID, manualSyncOnly, status, urlsByTabID} = given
  // turning on the setting a pause waits for reloads the extension, but Chromium
  // reports no start.
  const isAllowed =
    look.opensFileURLs &&
    !!status?.problems.some(problem => problem.type === 'FileURL')
  const state: State = {
    ...given,
    // no start event clears the session when the extension is re-enabled, so
    // tabs may have changed pages, or their IDs may be other tabs' after a crash.
    ...(urlsByTabID &&
      forgetStaleTabs(
        {commentsByTabID: commentsByTabID ?? new Map(), urlsByTabID},
        look.snap
      )),
    // the refused Read File… is left to press again.
    ...(isAllowed &&
      manualSyncOnly && {paused: undefined, status: notSynced(given, [])})
  }
  // in manual sync, a new worker needs no file, so it leaves lost access for a
  // button or a start to say, or a one-time grant would show it over and over.
  if (manualSyncOnly && urlsByTabID && !isAllowed && !look.file) return {state}
  const isStart = manualSyncOnly ? !urlsByTabID : isAllowed
  return onLooked(state, {type: isStart ? 'Start' : 'Change'}, look)
}

function show(state: Readonly<State>): Prompt {
  return {
    type: 'Prompt',
    winID: state.promptWinID,
    reask: 'Focus',
    job: undefined,
    undo: {}
  }
}

/** `decide()`, for an event about the file linked now. */
function step(state: Readonly<State>, ev: Readonly<SyncEvent>): Next {
  switch (ev.type) {
    case 'Begin':
      return begin(state, ev.job)
    case 'Pick': {
      const {closedComments, handle} = state
      const picked = {...pickFile(state, handle), closedComments}
      return begin(picked, {type: 'Start'})
    }
    case 'Answer':
      return answer(state, ev.key, ev.ok)
    case 'ShowQuestion':
      return {state, effect: state.pendingConfirm && show(state)}
    case 'Unlink':
      return {state: unlink(state)}
    case 'WinRemoved':
      // an ask may have found it gone and cancelled first.
      return {
        state:
          ev.winID === state.promptWinID
            ? cancel({...state, promptWinID: undefined})
            : state
      }
    case 'TabURL': {
      const {urlsByTabID: urls} = state
      const urlsByTabID = urls && new Map(urls).set(ev.tabID, ev.url)
      return {state: {...state, urlsByTabID}}
    }
    case 'Startup':
      return {state: forgetBrowser(state)}
    case 'Looked':
      return onLooked(state, ev.effect.job, ev.look)
    case 'Applied':
      return onApplied(state, ev.effect, ev)
    case 'Written':
      return onWritten(state, ev.effect, ev.stamp)
    case 'Refused':
      return onRefused(state, ev.effect)
    case 'Opened':
      return {state: {...state, promptWinID: ev.winID}}
    case 'Failed': {
      const {effect, msg} = ev
      const isResume = effect?.type === 'Look' && effect.job.type === 'Resume'
      // eg the file's gone, which a new worker leaves too (see `resume()`).
      if (isResume && state.manualSyncOnly && state.urlsByTabID) return {state}
      // nothing new, eg as a poll tries a file that isn't UTF-8 again: stored
      // anew, it'd have open pages render on every poll.
      const problems = state.status?.problems ?? []
      if (problems.length === 1 && problems[0]?.msg === msg) return {state}
      const status = notSynced(state, [{type: 'Failure', msg}])
      return {state: {...state, status}}
    }
  }
}

/** whichever way there's something to do (readme: .tabs ↔ Browser Sync). */
function sync(
  state: Readonly<State>,
  job: Readonly<Job>,
  look: Readonly<ReadLook>
): Next {
  const {paused, pendingConfirm, rawBase, syncedHash} = state
  const {stamp: seen} = state
  const {stamp, text} = look.file
  // a new browser agreed on nothing yet, but if the file is as last synced,
  // nobody asked for its tabs, and Chromium's setting chose what to open.
  const base = rawBase ?? (syncedHash === stamp.hash ? text : undefined)
  const isUnread = rawBase == null && !seen
  if (base === text) {
    // read now, even if the write fails, or a save after would count as unread.
    const read = isUnread ? {...state, stamp} : state
    return toFile(read, job, look, readDoc(text))
  }
  // a save waits for your return, as does one that paused or asks. but a stopped
  // worker may have left one unread or half applied, and one seen that did
  // neither was cut short by the last window closing.
  const isWaiting = paused || fileAskHash(pendingConfirm) != null
  const isLeft = isUnread || (!isWaiting && seen?.hash === stamp.hash)
  if (job.type === 'Change' && !isLeft) return {state}
  return readFile(state, job, look)
}

/** the file holds the browser's text, just written or as it was. */
function synced(
  state: Readonly<State>,
  written: Readonly<Pick<Write, 'look' | 'text'>> & {readonly doc: Doc},
  stamp: Readonly<Stamp>
): State {
  const {doc, look, text} = written
  const {closedComments} = state
  const replaced = readDoc(look.file.text)
  return {
    ...agree(state, {text, stamp}),
    // not before the write, since a window that closes until then may be Chromium
    // quitting, and the next start would take the file's edit for undone.
    syncedHash: stamp.hash,
    ...readSession(doc, look.snap, new Map()),
    status: {filename: look.file.name, lastSyncAt: look.at, problems: []},
    closedComments: replaced
      ? closedComments.onWrite(replaced, doc)
      : closedComments
  }
}

/** a side's counts, or undefined when it changes nothing. */
function toChange(
  change: Readonly<Closing> | Readonly<Opening>
): Change | undefined {
  const {length: tabs} = change.tabs
  const {length: wins} = change.wins
  return tabs || wins ? {tabs, wins} : undefined
}

/**
 * browser to file, which has nothing left for the browser to take. an edit just
 * applied is the base already, so if the write fails or is cut short, what's
 * left is the browser's change, never an edit that closes its tabs. a start has
 * no base until it's written, or each line Chromium didn't open would count as a
 * tab you closed.
 */
function toFile(
  given: Readonly<State>,
  job: Readonly<Job>,
  look: Readonly<ReadLook>,
  prev: Readonly<Doc> | undefined
): Next {
  const {file, snap} = look
  const state = agree(given, file)
  if (!snap.wins.length) return {state: forgetWins(state)}
  const {doc, text} = mergeText(state, snap, prev)
  // a save since the look is seen by the next, never marked read here.
  if (text === file.text)
    return {state: synced(state, {doc, look, text}, file.stamp)}
  return {
    // nor is this version until it's written, so if that fails after a read, the
    // next poll tries again.
    state: {
      ...state,
      rawBase: given.rawBase,
      stamp: given.stamp,
      writing: fingerprint(text)
    },
    effect: {
      type: 'Write',
      job,
      look,
      text,
      doc,
      backup: state.disableBackups ? undefined : file.text,
      undo: {
        writing: undefined,
        ...(job.type === 'EndManualSync' && {manualSyncOnly: true})
      }
    }
  }
}

/** Unlink File: the settings stay, as do the file and the backups. */
function unlink(state: Readonly<State>): State {
  return {...forgetLink(state), closedComments: new ClosedComments()}
}

function withoutLostAccess(
  filename: string,
  problems: readonly Problem[]
): Problem[] {
  const msg = lostAccessMsg(filename)
  return problems.filter(problem => problem.msg !== msg)
}

/**
 * Write File…: asks with the file lines the write would drop and add. anything
 * changed since asks again, but for titles, which a page can change faster than
 * anyone can answer.
 */
function writeFile(
  state: Readonly<State>,
  job: Readonly<Job>,
  look: Readonly<ReadLook>
): Next {
  const {file, snap} = look
  const prev = readDoc(file.text)
  const untitled: Snap = {
    ...snap,
    wins: snap.wins.map(win => ({
      ...win,
      tabs: win.tabs.map(tab => ({...tab, title: ''}))
    }))
  }
  const scope = mergeText(state, untitled, prev).text
  return ask(state, job, {
    question: {
      ...noChanges,
      hash: `Write ${file.stamp.hash} ${scope}`,
      lines: listTextChanges(file.text, mergeText(state, snap, prev).text),
      origin: {
        type: 'Write',
        filename: file.name,
        backsUp: !state.disableBackups
      }
    },
    closing: noClosing,
    act: toFile(state, job, look, prev)
  })
}
