import type {AskSettings, ChangeOrigin} from '../core/ask.ts'
import {asksFirst} from '../core/ask.ts'
import type {Closing, Op, Opening} from '../core/diff.ts'
import {
  countMoves,
  diff,
  isSameTabs,
  readClosing,
  readOpening
} from '../core/diff.ts'
import type {Applied, OpFailure} from '../core/execute.ts'
import {apply} from '../core/execute.ts'
import {listChanges, listTextChanges} from '../core/listing.ts'
import {withURLs} from '../core/match.ts'
import {forgetStaleTabs, merge, readSession} from '../core/merge.ts'
import type {Doc, ParseResult, Snap, Tab, TabStrip} from '../core/model.ts'
import {isBlank, parse} from '../core/parse.ts'
import {serialize} from '../core/serialize.ts'
import {mergeThreeWay} from '../core/three-way.ts'
import {isNewTab, parseURL} from '../core/url.ts'
import {ClosedComments} from './closed-comments.ts'
import {confirmScope} from './confirm-scope.ts'
import type {FileText} from './file.ts'
import {hash as hashText} from './file.ts'
import type {
  Approval,
  Change,
  Confirmation,
  ConfirmOrigin,
  LocalValues,
  Problem,
  SessionValues,
  Stamp,
  Status,
  Store
} from './store.ts'
import {Throttle} from './throttle.ts'

/** the synced file, over a `FileSystemFileHandle` at runtime. */
export type SyncFile = {
  name: string
  hasAccess(): Promise<boolean>
  /** a cheap stat: whether the file may differ from the stamp. */
  readChanged(stamp: Stamp | undefined): Promise<boolean>
  readText(): Promise<FileText>
  writeText(text: string): Promise<Stamp>
}

export type SyncStore = Pick<
  Store,
  | 'getLocal'
  | 'setLocal'
  | 'getSession'
  | 'setSession'
  | 'addBackup'
  | 'getBackup'
  | 'newestBackup'
  | 'queryBackups'
  | 'clearBackups'
>

/**
 * badge, open pages, and the prompt window, which shows the pending question.
 * open pages render again after either prompt call.
 */
export type SyncUI = {
  showStatus(stat: Status): Promise<void>
  /** opens a prompt window, and returns its ID. */
  openPrompt(): Promise<number | undefined>
  /**
   * shows the prompt window again, brought forward or left where it is; false
   * when it's gone, eg closed by its X.
   */
  showPrompt(winID: number, reask: Reask): Promise<boolean>
  /** has open pages read the pending question again. */
  refreshPages(): Promise<void>
}

/**
 * whether a read of a file version already asked about focuses its confirm
 * window again, or leaves focus where it is. an Update leaves it for a newer
 * version too, and never closes or answers the question.
 */
export type Reask = 'Focus' | 'Check' | 'Update'

/**
 * what started a read: sync on its own, or manually, by Read File… or turning the
 * setting off, with the hash of the file version whose ask was answered.
 */
type ReadBy =
  | 'Auto'
  | {
      origin: 'Read' | 'EndManualSync'
      approved: Approval | undefined
    }

/**
 * whether a read merges the browser's changes since the last sync, or the
 * file wins whole, as after Restore.
 */
type Sides = 'Merge' | 'FileWins'

/**
 * what Unlink File does with a stored value: keeps a setting, and deletes a
 * value about the linked file, local or session. a session value is never a
 * setting.
 */
type StoredKind<Key> = Key extends keyof SessionValues
  ? 'Session'
  : 'Setting' | 'Link'

/** how long after restore's last new tab to sync; ten times that at most. */
export const settleMillis: number = 1_000
/**
 * how long to wait before re-reading a file that doesn't parse: many editors
 * save by truncating and then writing, so a read between sees a broken file.
 */
export const parseRecheckMillis: number = 300
/**
 * times a read starts over when tabs keep changing under it, eg a page
 * rewriting its URL on a timer, before it applies anyway.
 */
const maxRestarts: number = 3
/** re-reads of a file still changing, before believing its parse error. */
const maxParseRechecks: number = 3

/** asks about applying the file to the browser, rather than a button's. */
const fileSideOrigins: ReadonlySet<ConfirmOrigin['type']> = new Set([
  'Edit',
  'FirstApply',
  'Read',
  'EndManualSync'
])

export const noWinID: typeof chrome.windows.WINDOW_ID_NONE = -1

/** every stored value's kind. a new key won't compile until it's here. */
const storedKinds: {
  readonly [key in keyof LocalValues | keyof SessionValues]-?: StoredKind<key>
} = {
  handle: 'Link',
  stamp: 'Link',
  rawBase: 'Link',
  syncedHash: 'Link',
  dontAskBigApplies: 'Setting',
  firstApplyPending: 'Link',
  disableBackups: 'Setting',
  manualSyncOnly: 'Setting',
  status: 'Link',
  paused: 'Link',
  approval: 'Link',
  syncing: 'Session',
  applying: 'Session',
  dirty: 'Session',
  lastEventAt: 'Session',
  lastWriteAt: 'Session',
  pendingConfirm: 'Session',
  picked: 'Session',
  promptWinID: 'Session',
  commentsByTabID: 'Session',
  gapsByWinID: 'Session',
  urlsByTabID: 'Session'
}

/** the local values Unlink File deletes: all but the settings. */
const linkLocalKeys = Object.keys(storedKinds).filter(
  key => storedKinds[key as keyof typeof storedKinds] === 'Link'
) as (keyof LocalValues)[]

/** the session values, which Unlink File deletes too. */
const sessionKeys = Object.keys(storedKinds).filter(
  key => storedKinds[key as keyof typeof storedKinds] === 'Session'
) as (keyof SessionValues)[]

/** the sync loop: file to browser and browser to file, one at a time. */
export class Sync {
  readonly #store: SyncStore
  readonly #strip: TabStrip
  readonly #ui: SyncUI
  readonly #openFile: () => Promise<SyncFile | undefined>
  readonly #parseRecheckMillis: number
  readonly #settleMillis: number
  readonly #lock: Lock = new Lock()
  /** when browser changes are written. */
  readonly #throttle: Throttle
  /** in memory only, never stored. */
  readonly #closedComments: ClosedComments = new ClosedComments()
  /** the focused window, or -1 for none; undefined until an event says. */
  #focusedWinID: number | undefined
  /**
   * the last file version asked about, so `checkFile()` passes over it with
   * a stat while its question waits, rather than reading it each poll.
   */
  #askedStamp: Stamp | undefined
  /**
   * the stored stamp, kept in step by `#writeStamp()`, so a poll's
   * `checkFile()` reads no store. it can't go stale, since nothing but this
   * worker writes the stamp. undefined until first read.
   */
  #stamp: {val: Stamp | undefined} | undefined
  /** the last tab's, or this worker's start, since it may have missed some. */
  #lastCreatedAt: number = Date.now()
  /** start() ran, so resume() has nothing to finish. */
  #started: boolean = false
  /**
   * this worker ran sync work, which redoes any sync a stopped worker left:
   * a file never marked read is read again.
   */
  #worked: boolean = false
  /**
   * how many starts are waiting for session restore to settle: until none
   * is, nothing reads or writes, so a half-restored browser never
   * overwrites the file.
   */
  #settling: number = 0
  /** `#checkBrowser()` ran. */
  #checkedBrowser: boolean = false
  /** runtime.onStartup fired: this worker came up with the browser. */
  #browserStarted: boolean = false

  constructor(
    store: SyncStore,
    strip: Readonly<TabStrip>,
    ui: Readonly<SyncUI>,
    openFile: () => Promise<SyncFile | undefined>,
    recheckMillis: number = parseRecheckMillis,
    /** short in tests, so they don't wait for a real restore. */
    restoreSettleMillis: number = settleMillis
  ) {
    this.#store = store
    this.#strip = strip
    this.#ui = ui
    this.#openFile = openFile
    this.#parseRecheckMillis = recheckMillis
    this.#settleMillis = restoreSettleMillis
    this.#throttle = new Throttle(store, async () => await this.flush())
  }

  /** file to browser if the file changed, or always when forced. */
  async readFromFile(
    force: 'Force' | 'IfChanged',
    reask: Reask = 'Focus',
    by: Readonly<ReadBy> = 'Auto'
  ): Promise<void> {
    await this.#locked(async () => await this.#readFile(force, reask, by))
  }

  /**
   * Read File…, in manual sync: makes the browser match the file, always
   * asking first, even when nothing would change (readme: Manual Sync).
   */
  async read(): Promise<void> {
    if (!(await this.#manualSync())) return
    await this.readFromFile('Force', 'Focus', {
      origin: 'Read',
      approved: undefined
    })
  }

  /**
   * Write File…, in manual sync: writes the browser to the file, after a
   * backup, always asking first with the lines it would add and drop.
   */
  async write(): Promise<void> {
    if (!(await this.#manualSync())) return
    await this.#locked(async () => await this.#write(undefined))
  }

  /**
   * turning off manual sync: the file wins, so this asks when the browser would
   * change, and the setting turns off only once it's applied; Cancel keeps
   * manual sync on. with no file linked, it just turns off.
   */
  async endManualSync(): Promise<void> {
    if (!(await this.#manualSync())) return
    const file = await this.#openFile()
    if (!file || !(await file.hasAccess()))
      return await this.#store.setLocal('manualSyncOnly', false)
    await this.readFromFile('Force', 'Focus', {
      origin: 'EndManualSync',
      approved: undefined
    })
  }

  /**
   * Unlink File: forgets the file, back to the state before any was picked.
   * the file, the backups, and the settings stay.
   */
  async unlinkFile(): Promise<void> {
    await this.#locked(async () => await this.#unlink())
  }

  /**
   * Open File…'s regained access: merges, as a reload does, so browser and
   * file changes since access was lost both count. lost since the browser
   * started, there's no base, so it's a browser start (see
   * `#browserWins()`). in manual sync, only matches comments again and
   * clears the lost access error, since no sync follows to replace it.
   */
  async regranted(): Promise<void> {
    if (await this.#manualSync())
      return await this.#locked(async () => {
        await this.#matchFile(undefined)
        await this.#clearLostAccess()
      })
    await this.readFromFile('Force')
  }

  /**
   * a file was picked or created: copy the browser into it if it's blank.
   * in manual sync, a file that isn't blank is only linked, and nothing
   * syncs until Read File… or Write File… (readme: Manual Sync).
   */
  async switchFile(): Promise<void> {
    await this.#locked(async () => await this.#switchFile())
  }

  /** `switchFile()`, for a caller holding the lock. */
  async #switchFile(): Promise<void> {
    this.#closedComments.clear()
    // the last file's pause and question don't carry over: a pause would
    // keep browser changes from ever reaching the new file, and Cancel on
    // the old question would unlink the new one.
    for (const key of [
      'commentsByTabID',
      'gapsByWinID',
      'urlsByTabID',
      'pendingConfirm'
    ] as const)
      await this.#store.setSession(key, undefined)
    await this.#store.setLocal('paused', undefined)
    // the last file's text is no base for this one's.
    await this.#store.setLocal('rawBase', undefined)
    await this.#store.setLocal('syncedHash', undefined)
    const file = await this.#accessFile()
    if (!file) return
    const current = await file.readText()
    // a new file starts its own asks: an old answer can't apply to it.
    await this.#store.setLocal('approval', undefined)
    const blank = isBlank(current.text)
    // a blank file, as Create File… makes, has nothing to lose, so it's
    // filled even in manual sync.
    if (!blank && (await this.#manualSync())) {
      await this.#store.setLocal('firstApplyPending', false)
      await this.#writeStamp(undefined)
      await this.#matchFile(current)
      return await this.#report('Linked', [])
    }
    if (!blank) {
      await this.#store.setLocal('firstApplyPending', true)
      return await this.#fromFile(file, current)
    }
    // marked synced before the write, so if it fails or the worker stops, the
    // blank file isn't read as an edit closing every tab, and the next sync
    // takes the browser (see `#browserWins()`). the hash is first, since the
    // stamp alone would leave a start reading the blank file.
    await this.#store.setLocal('syncedHash', current.stamp.hash)
    await this.#writeStamp(current.stamp)
    // only now, so a worker stopped before then switches again.
    await this.#store.setLocal('firstApplyPending', false)
    await this.#toFile(file, undefined, current, new Map(), new Map())
    // the last file's errors, if any, are gone with it.
    await this.#report('Synced', [])
  }

  /**
   * whether the page stored a newly picked file that `#switchFile()` hasn't
   * seen: its message comes a moment later, or never, if the page closed first.
   * until then, the stored state is the last file's, so reading the new one as
   * an edit to it would close tabs without asking. once seen, the file is asked
   * about, paused, or applied.
   */
  async #awaitsSwitch(): Promise<boolean> {
    return (
      (await this.#store.getLocal('firstApplyPending')) === true &&
      (await this.#store.getSession('pendingConfirm'))?.origin.type !==
        'FirstApply' &&
      !(await this.#store.getLocal('approval')) &&
      !(await this.#store.getLocal('paused'))
    )
  }

  /**
   * a backup's Restore always asks first, whatever its size, since it's a
   * deliberate rollback; nothing is written until it's approved.
   */
  async restore(backupID: number): Promise<void> {
    await this.#locked(async () => await this.#askRestore(backupID, undefined))
  }

  /**
   * asks to restore a backup, or restores it when the answer in covers every
   * tab it would close: one opened since the question was never listed, so the
   * answer asks again instead. by tab ID, since a page can retitle itself
   * faster than anyone can answer.
   */
  async #askRestore(
    backupID: number,
    /** the tabs the answered question listed closing. */
    answeredTabIDs: readonly number[] | undefined
  ): Promise<void> {
    const backup = await this.#store.getBackup(backupID)
    const file = await this.#accessFile()
    if (!backup || !file) return
    const parsed = parse(backup.text)
    const doc = parsed.type === 'Doc' ? parsed : undefined
    const snap = await this.#strip.querySnap()
    const ops = doc ? diff(snap, doc) : []
    const refusedURLs = await this.#readRefusedURLs(ops)
    if (refusedURLs.length) {
      const stat = await this.#store.getLocal('status')
      return await this.#report('NotSynced', [
        // a pause's own errors stay, since it does.
        ...(stat?.problems.filter(problem => problem.type !== 'Failure') ?? []),
        ...refusedURLs.map(url => ({
          type: 'Failure' as const,
          msg:
            `Can't restore the backup, since ${url} can't open until "Allow ` +
            'access to file URLs" is on. Turn it on with Open Extension ' +
            'Details, then restore again.'
        }))
      ])
    }
    const closing = doc && readClosing(snap, doc)
    const opening = doc && readOpening(snap, doc)
    const closingTabIDs = readTabIDs(closing)
    const covered =
      answeredTabIDs != null &&
      closingTabIDs.every(id => answeredTabIDs.includes(id))
    // tabs answered for stay so, even ones not closing now, so pages that
    // keep changing their URLs can each ask again only once.
    const askedTabIDs = [
      ...new Set([...(answeredTabIDs ?? []), ...closingTabIDs])
    ]
    if (
      covered ||
      !asksFirst(
        'Restore',
        {
          closing: countChange(closing),
          opening: countChange(opening),
          ops: ops.length
        },
        await this.#askSettings()
      )
    )
      return await this.#writeBackup(backupID, askedTabIDs)
    const confirmation: Confirmation = {
      hash: await hashText(backup.text),
      closing: closing && toChange(closing),
      opening: opening && toChange(opening),
      lines: doc ? listChanges(snap, doc) : [],
      firstApply: doc && {
        filename: file.name,
        moves: countMoves(snap, doc)
      },
      origin: {
        type: 'Restore',
        backupID,
        savedAt: backup.savedAt,
        filename: file.name,
        parses: doc != null,
        backsUp: (await this.#store.getLocal('disableBackups')) !== true
      },
      closingTabIDs: askedTabIDs
    }
    await this.#ask(confirmation, 'Focus')
  }

  /**
   * Clear Backups… always asks first, since deleting can't be undone; Cancel
   * or the X deletes nothing and keeps the file linked.
   */
  async clearBackups(): Promise<void> {
    await this.#locked(async () => await this.#askClear(undefined))
  }

  /** deletes every backup, and forgets closed tabs' comments with them. */
  async #clearBackups(): Promise<void> {
    this.#closedComments.clear()
    await this.#store.clearBackups()
  }

  /**
   * asks to delete every backup, or deletes them when the answer to that
   * same list is in: a backup saved since the question was never listed, so
   * the answer asks again instead.
   */
  async #askClear(answeredHash: string | undefined): Promise<void> {
    const backups = await this.#store.queryBackups()
    if (!backups.length) return
    const none = {tabs: 0, wins: 0}
    if (
      !asksFirst(
        'ClearBackups',
        {closing: none, opening: none, ops: 0},
        await this.#askSettings()
      )
    )
      return await this.#clearBackups()
    // by the backups' IDs, so an answer to an older list is ignored.
    const hash = await hashText(
      `ClearBackups ${backups.map(backup => backup.id).join(' ')}`
    )
    if (hash === answeredHash) return await this.#clearBackups()
    const confirmation: Confirmation = {
      hash,
      closing: undefined,
      opening: undefined,
      lines: [],
      firstApply: undefined,
      origin: {type: 'ClearBackups', count: backups.length},
      closingTabIDs: []
    }
    await this.#ask(confirmation, 'Focus')
  }

  /**
   * the prompt page's Apply or Cancel, naming the question it showed by its
   * key, `confirmScope()`. an answer to a question since changed, eg rebuilt
   * closing another tab too, or since answered, eg by a double click or the
   * X, is ignored, so a stale Cancel never unlinks the file.
   */
  async answer(key: string, ok: boolean): Promise<void> {
    await this.#locked(async () => {
      const pending = await this.#store.getSession('pendingConfirm')
      if (!pending || confirmScope(pending) !== key) return
      if (!ok) return await this.#cancel(pending)
      await this.#store.setSession('pendingConfirm', undefined)
      const {hash, origin} = pending
      const approval: Approval = {hash, closingTabIDs: pending.closingTabIDs}
      if (origin.type === 'Read' || origin.type === 'EndManualSync')
        return await this.#readFile('Force', 'Focus', {
          origin: origin.type,
          approved: approval
        })
      if (origin.type === 'Write') return await this.#write(hash)
      if (origin.type === 'Restore')
        return await this.#askRestore(origin.backupID, pending.closingTabIDs)
      if (origin.type === 'ClearBackups') return await this.#askClear(hash)
      await this.#store.setLocal('approval', approval)
      await this.#readFile('Force', 'Focus', 'Auto')
    })
  }

  /**
   * an approved Restore: backs up the file's text, then writes the backup's and
   * applies it.
   */
  async #writeBackup(
    backupID: number,
    closingTabIDs: readonly number[]
  ): Promise<void> {
    const backup = await this.#store.getBackup(backupID)
    const file = await this.#accessFile()
    if (!backup || !file) return
    await this.#backup(file.name, (await file.readText()).text)
    await file.writeText(backup.text)
    const current = await file.readText()
    // already approved, so applying it doesn't ask again.
    await this.#store.setLocal('approval', {
      hash: current.stamp.hash,
      closingTabIDs: [...closingTabIDs]
    })
    // a rollback: the browser's changes since go, as Restore listed.
    await this.#fromFile(file, current, 'Focus', 'Auto', 'FileWins')
  }

  async #askSettings(): Promise<AskSettings> {
    return {
      dontAskBigApplies:
        (await this.#store.getLocal('dontAskBigApplies')) === true
    }
  }

  /**
   * stores the question and shows it: in a new prompt window, or the one
   * open, brought forward unless a Check read the same question again. one it
   * can't replace stays instead, and is brought forward. a window gone while a
   * question waits was closed by its X, so this cancels that question instead,
   * and asks nothing until the next read, unless a file's question took over a
   * button's: a browser start may not read again until a tab changes.
   */
  async #ask(
    confirmation: Readonly<Confirmation>,
    reask: Reask
  ): Promise<void> {
    const pending = await this.#store.getSession('pendingConfirm')
    const winID = await this.#store.getSession('promptWinID')
    if (!pending || replaces(confirmation.origin, pending.origin))
      await this.#store.setSession('pendingConfirm', confirmation)
    if (winID != null) {
      const same =
        pending?.origin.type === confirmation.origin.type &&
        pending.hash === confirmation.hash
      const show = same || reask === 'Update' ? reask : 'Focus'
      if (await this.#ui.showPrompt(winID, show)) return
      // forgotten before opening another, so if that fails, the gone
      // window's close event cancels nothing.
      await this.#store.setSession('promptWinID', undefined)
      if (pending) {
        await this.#cancel(pending)
        if (
          !cancelUnlinks(confirmation.origin) ||
          cancelUnlinks(pending.origin)
        )
          return
        await this.#store.setSession('pendingConfirm', confirmation)
      }
    }
    await this.#store.setSession('promptWinID', await this.#ui.openPrompt())
  }

  /**
   * the options page's Show Question: brings the waiting question's window
   * forward, or opens another if it's gone, so the question can always be
   * answered. with none waiting, has the page catch up.
   */
  async showQuestion(): Promise<void> {
    await this.#locked(async () => {
      if (!(await this.#store.getSession('pendingConfirm')))
        return await this.#ui.refreshPages()
      const winID = await this.#store.getSession('promptWinID')
      if (winID != null && (await this.#ui.showPrompt(winID, 'Focus'))) return
      // forgotten first, as in #ask().
      await this.#store.setSession('promptWinID', undefined)
      await this.#store.setSession('promptWinID', await this.#ui.openPrompt())
    })
  }

  /**
   * the question unanswered, as by its window's X: an edit's or first apply's
   * Cancel unlinks the file, and any other changes nothing.
   */
  async #cancel(confirmation: Readonly<Confirmation>): Promise<void> {
    if (cancelUnlinks(confirmation.origin)) return await this.#unlink()
    await this.#store.setSession('pendingConfirm', undefined)
    await this.#ui.refreshPages()
  }

  /**
   * a window closed: the prompt window's X cancels its question, even for a
   * worker that never saw it open. returns whether it was the prompt window.
   */
  async onWinRemoved(winID: number): Promise<boolean> {
    // a store read, not the lock, for each window closing.
    if ((await this.#store.getSession('promptWinID')) !== winID) return false
    await this.#lock.run(async () => {
      // an ask may have found it gone and cancelled first.
      if ((await this.#store.getSession('promptWinID')) !== winID) return
      await this.#store.setSession('promptWinID', undefined)
      const pending = await this.#store.getSession('pendingConfirm')
      if (pending) await this.#cancel(pending)
    })
    return true
  }

  /**
   * a browser change. in manual sync, nothing is written until Write File….
   * with no file linked, nothing is pending either, since there's nowhere to
   * write it and the next pick takes the browser whole.
   */
  async onBrowserEvent(): Promise<void> {
    if (await this.#store.getSession('applying')) return
    if (await this.#manualSync()) return
    if (!(await this.#openFile())) return
    await this.#throttle.onChange()
  }

  /**
   * a tab's new URL, saved at once, since a worker stopped before writing it
   * would otherwise see the tab as another at resume().
   */
  async onTabURL(tabID: number, url: string): Promise<void> {
    const parsed = parseURL(url)
    if (parsed == null) return
    await this.#lock.run(async () => {
      await this.#checkBrowser()
      const urls = await this.#store.getSession('urlsByTabID')
      if (urls)
        await this.#store.setSession(
          'urlsByTabID',
          new Map(urls).set(tabID, parsed)
        )
    })
  }

  onTabCreated(): void {
    this.#lastCreatedAt = Date.now()
  }

  /**
   * a window is closing, maybe since Chromium is quitting: until none has for a
   * while, nothing syncs on its own, so the file keeps the window's lines if the
   * rest close too.
   */
  onWinClosing(): void {
    this.#throttle.onWinClosing()
  }

  /**
   * losing focus writes now; any window gaining it checks the file, even one
   * focused already, as when an event trails the poll that saw the change
   * (see `FocusPoll`), or another Chromium window's. the check is a stat
   * unless the file changed (readme: File Access).
   */
  async onFocusChanged(winID: number): Promise<void> {
    const prev = this.#focusedWinID
    this.#focusedWinID = winID
    if (this.#settling > 0) return
    // in manual sync, focus only updates a question about reading the file.
    if (await this.#manualSync()) {
      const file = winID === noWinID ? undefined : await this.autoSyncFile()
      if (file) await this.checkFile(file)
      return
    }
    if (winID === noWinID) return await this.#throttle.onFocusLost()
    // a read merges and writes the browser too. the poll reads a save later.
    if (this.#throttle.isHeld()) return
    // a pending confirm is brought back on returning from another app, but
    // not on moving between Chromium windows, as showing a closing line does.
    const returned = prev == null || prev === noWinID
    await this.readFromFile('IfChanged', returned ? 'Focus' : 'Check')
    if (returned) await this.#finishPaused()
  }

  /**
   * the file sync runs on by itself now, which `FocusPoll` polls with: linked
   * and allowed, outside manual sync unless a question about reading the file
   * waits, whose list `checkFile()` keeps current. lost access is reported, as
   * a read would, since nothing may read again until Open File….
   */
  async autoSyncFile(): Promise<SyncFile | undefined> {
    if ((await this.#manualSync()) && !(await this.#manualReadOrigin())) return
    const file = await this.#openFile()
    if (!file) return
    if (await file.hasAccess()) return file
    await this.#locked(async () => void (await this.#accessFile()))
    return undefined
  }

  /**
   * reads the file if a save landed since the last sync, as `FocusPoll` asks
   * while Chromium has focus, with the file `autoSyncFile()` just found: a
   * stat and no store writes unless it changed. a version waiting on the
   * prompt window is passed over, but a newer save is read.
   */
  async checkFile(file: Readonly<SyncFile>): Promise<void> {
    if (this.#settling > 0 || this.#throttle.isHeld()) return
    if (!(await readChangedQuietly(file, await this.#readStamp()))) return
    const asked = this.#askedStamp
    if (
      asked &&
      !(await readChangedQuietly(file, asked)) &&
      (await this.#holds(asked.hash))
    )
      return
    // manual sync may have begun since autoSyncFile() found the file. checked
    // only once the file changed, since a store read each poll costs CPU.
    if (await this.#manualSync()) return await this.#updateQuestion()
    // 'Check', since a pending question already shows: polls don't focus it.
    await this.readFromFile('IfChanged', 'Check')
  }

  /**
   * the worker's first run: at browser startup, once session restore settles,
   * so a half-restored browser never overwrites the file, the browser wins if
   * the file hasn't changed since the last sync, and the file if it has. a
   * reload merges. a browser start may also report an update, so a reload
   * waits the same settle, and the start wins if it's reported too. in manual
   * sync, nothing syncs: the file's comments are only matched to the browser
   * again, so a later Write File… keeps them.
   */
  async start(
    kind: 'Startup' | 'Reload' | 'Install',
    cleared: Promise<void>
  ): Promise<void> {
    this.#started = true
    // onStartup can fire beside an onInstalled chrome_update, also a Startup.
    if (kind === 'Startup' && this.#browserStarted) return
    if (kind === 'Startup') this.#browserStarted = true
    // settling from the first moment, before any await: a focus change while
    // the session store clears would otherwise write the half-restored
    // browser.
    this.#settling++
    let manualSync: boolean
    try {
      await cleared
      // before the wait, so whatever syncs first knows it's a browser start, eg
      // Open File… regaining access, or the next worker if this one is stopped.
      if (kind === 'Startup') await this.#forgetBrowser()
      // a page restored with the browser may show the last session's question.
      await this.#ui.refreshPages()
      manualSync = await this.#manualSync()
      if (kind !== 'Install' || manualSync) {
        this.#lastCreatedAt = Date.now()
        await this.#settle()
      }
    } finally {
      this.#settling--
    }
    if (kind === 'Install' && !manualSync)
      return await this.readFromFile('Force')
    if (kind === 'Reload' && this.#browserStarted) return
    await this.#readAtStart()
  }

  /** a start's sync: a read, or in manual sync, only matching comments. */
  async #readAtStart(): Promise<void> {
    if (await this.#manualSync())
      return await this.#locked(async () => await this.#matchFile(undefined))
    await this.readFromFile('Force')
  }

  /** a call, since a field read twice across an await looks constant. */
  #hasStarted(): boolean {
    return this.#started
  }

  /**
   * waits until session restore stops opening tabs, and Chromium isn't quitting
   * again already, or the most to wait.
   */
  async #settle(): Promise<void> {
    const startedAt = Date.now()
    this.#settling++
    try {
      for (;;) {
        const now = Date.now()
        if (
          (now - this.#lastCreatedAt >= this.#settleMillis &&
            !this.#throttle.isHeld()) ||
          now - startedAt >= this.#settleMillis * 10
        )
          break
        await new Promise(resolve => setTimeout(resolve, this.#settleMillis))
      }
    } finally {
      this.#settling--
    }
  }

  /**
   * finishes work a stopped worker left: a sync or a write. in manual sync, an
   * interrupted Read File… or Write File… is left for the user to press again.
   */
  async resume(): Promise<void> {
    if (this.#started) return
    // no start event clears the session when the extension is re-enabled,
    // even past a browser restart, so tab IDs may now be other tabs'.
    await this.#lock.run(async () => {
      await this.#checkBrowser()
      const urlsByTabID = await this.#store.getSession('urlsByTabID')
      const kept = forgetStaleTabs(
        {
          commentsByTabID:
            (await this.#store.getSession('commentsByTabID')) ?? new Map(),
          urlsByTabID: urlsByTabID ?? new Map()
        },
        await this.#strip.querySnap()
      )
      await this.#store.setSession('commentsByTabID', kept.commentsByTabID)
      // left unset until a sync or match sets it: `#awaitsStart()` reads that.
      if (urlsByTabID)
        await this.#store.setSession('urlsByTabID', kept.urlsByTabID)
    })
    if ((await this.#awaitsStart()) && !(await this.#keepsFile())) {
      this.#lastCreatedAt = Date.now()
      await this.#settle()
      // a late onStartup reads by itself.
      if (this.#hasStarted()) return
      // asked again, since eg Open File… may have synced meanwhile.
      if (await this.#awaitsStart()) return await this.#readAtStart()
    }
    const allowed = await this.#fileURLsAllowed()
    if (await this.#manualSync()) {
      await this.#store.setSession('applying', false)
      // the refused Read File… is left to press again too.
      if (allowed) await this.#locked(async () => await this.#unpause())
      return
    }
    if (allowed) return await this.readFromFile('Force')
    const dirty = await this.#throttle.isDirty()
    if (!this.#worked && (await this.#store.getSession('syncing'))) {
      const applying = (await this.#store.getSession('applying')) === true
      await this.#store.setSession('applying', false)
      if (readsOnResume(applying, dirty))
        return await this.readFromFile('Force')
    }
    if (dirty) await this.#throttle.schedule()
  }

  /**
   * whether the setting that paused syncing is on now. turning it on reloads
   * the extension, but Chromium reports no start.
   */
  async #fileURLsAllowed(): Promise<boolean> {
    const stat = await this.#store.getLocal('status')
    return (
      (stat?.problems.some(problem => problem.type === 'FileURL') ?? false) &&
      (await this.#strip.opensFileURLs())
    )
  }

  async #unpause(): Promise<void> {
    await this.#store.setLocal('paused', undefined)
    // turning the setting on can drop access too, whose error then stays.
    if (await this.#accessFile()) await this.#report('NotSynced', [])
  }

  /**
   * browser to file, unless the file changed since the last sync, which
   * leaves the merge to the next focus.
   */
  async flush(): Promise<void> {
    this.#throttle.onFlush()
    // the startup read writes whatever changed meanwhile.
    if (this.#settling > 0) return
    await this.#locked(async () => {
      // a start began while this waited on the lock.
      if (this.#settling > 0) return
      if (await this.#manualSync()) return
      if (!(await this.#throttle.isDirty())) return
      const {changes} = this.#throttle
      const snap = await this.#strip.querySnap()
      // first, since closing the last window counts even when nothing could be
      // written now, eg while a question waits.
      if (!snap.wins.length) return await this.#forgetWins(changes)
      // after the snapshot, which is what's written, so no window can close
      // unseen between them. not awaited, since its flush waits on this lock.
      if (this.#throttle.isHeld()) return void this.#throttle.schedule()
      if (await this.#awaitsSwitch()) return await this.#switchFile()
      const file = await this.#accessFile()
      if (!file) return
      const current = await file.readText()
      const stamp = await this.#store.getLocal('stamp')
      const changed = current.stamp.hash !== stamp?.hash
      // a file version waiting on the prompt window stays until it's
      // answered, whatever the browser did, even one unchanged since the last
      // write, as when the same file is picked again.
      if (await this.#holds(current.stamp.hash)) return
      // a save is never overwritten, nor read here: an edit takes effect when
      // you return to the browser, not on any browser event, eg a title change,
      // while you're still editing.
      if (changed) return
      // the fix, or turning the setting on, merges in the browser's changes.
      if (await this.#store.getLocal('paused')) return
      // not synced since the browser started, so its restore may be half done.
      if ((await this.#store.getLocal('rawBase')) == null)
        return await this.#fromFile(file, current)
      const parsed = parse(current.text)
      await this.#toFile(
        file,
        parsed.type === 'Doc' ? parsed : undefined,
        current,
        (await this.#store.getSession('commentsByTabID')) ?? new Map(),
        (await this.#store.getSession('gapsByWinID')) ?? new Map(),
        'Auto',
        {snap, changes}
      )
      await this.#report('Synced', [])
    })
  }

  /**
   * forgets a file-side question once a file version applies or pauses, this
   * version's too: it's moot, and its Cancel would unlink the file just synced.
   */
  async #dropFileAsk(): Promise<void> {
    if (fileAskHash(await this.#store.getSession('pendingConfirm')) != null)
      await this.#store.setSession('pendingConfirm', undefined)
  }

  /** whether a file-side question about this file version waits. */
  async #holds(hash: string): Promise<boolean> {
    return fileAskHash(await this.#store.getSession('pendingConfirm')) === hash
  }

  /** which manual read's question waits, while a window shows it. */
  async #manualReadOrigin(): Promise<'Read' | 'EndManualSync' | undefined> {
    const type = (await this.#store.getSession('pendingConfirm'))?.origin.type
    if (type !== 'Read' && type !== 'EndManualSync') return
    if ((await this.#store.getSession('promptWinID')) != null) return type
    return undefined
  }

  /** has a waiting manual read's question, if any, list the file as it is now. */
  async #updateQuestion(): Promise<void> {
    await this.#locked(async () => {
      const origin = await this.#manualReadOrigin()
      if (!origin) return
      const by = {origin, approved: undefined}
      await this.#readFile('Force', 'Update', by)
    })
  }

  /** runs work one at a time, recording it so a restarted worker can finish. */
  async #locked(work: () => Promise<void>): Promise<void> {
    this.#worked = true
    await this.#lock.run(async () => {
      try {
        await this.#checkBrowser()
        await this.#store.setSession('syncing', true)
        await work()
      } catch (err) {
        await this.#report('NotSynced', [
          {
            type: 'Failure',
            msg: err instanceof Error ? err.message : String(err)
          }
        ])
      } finally {
        // deleted rather than false, so idle storage matches a fresh install.
        await this.#store.setSession('applying', undefined)
        await this.#store.setSession('syncing', undefined)
      }
    })
  }

  /** `readFromFile()`, for a caller holding the lock. */
  async #readFile(
    force: 'Force' | 'IfChanged',
    reask: Reask,
    by: Readonly<ReadBy>
  ): Promise<void> {
    if (by === 'Auto' && (await this.#awaitsSwitch()))
      return await this.#switchFile()
    const file = await this.#accessFile()
    if (!file) return
    if (
      force === 'IfChanged' &&
      !(await file.readChanged(await this.#store.getLocal('stamp')))
    )
      return
    await this.#fromFile(file, await file.readText(), reask, by)
  }

  async #accessFile(): Promise<SyncFile | undefined> {
    const file = await this.#openFile()
    if (!file) return
    if (await file.hasAccess()) return file
    // Chromium dropped the grant, eg on a restart: keep the handle, so Open
    // File… can ask to allow it again in one click.
    const stat = lostAccessStatus(
      file.name,
      await this.#store.getLocal('status'),
      (await this.#store.getLocal('paused')) === true
    )
    await this.#store.setLocal('status', stat)
    await this.#ui.showStatus(stat)
    return undefined
  }

  /** drops only the lost access error, once access is back. */
  async #clearLostAccess(): Promise<void> {
    const file = await this.#accessFile()
    if (!file) return
    const stat = await this.#store.getLocal('status')
    await this.#report(
      'NotSynced',
      withoutLostAccess(file.name, stat?.problems ?? [])
    )
  }

  async #manualSync(): Promise<boolean> {
    return (await this.#store.getLocal('manualSyncOnly')) === true
  }

  /** the stored stamp, read from the store at most once per worker. */
  async #readStamp(): Promise<Stamp | undefined> {
    if (this.#stamp) return this.#stamp.val
    const val = await this.#store.getLocal('stamp')
    // a write meanwhile is newer than this read.
    this.#stamp ??= {val}
    return this.#stamp.val
  }

  async #writeStamp(stamp: Readonly<Stamp> | undefined): Promise<void> {
    await this.#store.setLocal('stamp', stamp)
    this.#stamp = {val: stamp}
  }

  /**
   * matches the file's comments and gaps to the browser without changing
   * either, as manual sync does at start and on linking a file, so the
   * next Write File… keeps them even for a tab that has since changed URL.
   * read is the file as just read, or undefined to read it here.
   */
  async #matchFile(read: Readonly<FileText> | undefined): Promise<void> {
    const file = await this.#accessFile()
    if (!file) return
    const parsed = parse((read ?? (await file.readText())).text)
    if (parsed.type === 'Failed') return
    const session = readSession(
      parsed,
      await this.#strip.querySnap(),
      new Map()
    )
    await this.#store.setSession('commentsByTabID', session.commentsByTabID)
    await this.#store.setSession('gapsByWinID', session.gapsByWinID)
    await this.#store.setSession('urlsByTabID', session.urlsByTabID)
  }

  /**
   * Write File…: asks with the file lines the write would drop and add, then on
   * approval of the same file text and browser, approved being that ask's
   * hash, backs up the file and writes it; anything changed since asks again,
   * but for titles, which a page can change faster than anyone can answer.
   */
  async #write(approved: string | undefined): Promise<void> {
    const file = await this.#accessFile()
    if (!file) return
    const current = await file.readText()
    const parsed = parse(current.text)
    const prev = parsed.type === 'Doc' ? parsed : undefined
    const {changes} = this.#throttle
    const snap = await this.#strip.querySnap()
    const doc = merge(
      prev,
      snap,
      this.#closedComments.putBack(
        prev,
        snap,
        (await this.#store.getSession('commentsByTabID')) ?? new Map()
      ),
      (await this.#store.getSession('gapsByWinID')) ?? new Map()
    )
    const text = serialize(doc)
    const hash = await hashText(
      `Write\n${current.stamp.hash}\n${writeScope(doc)}`
    )
    const none = {tabs: 0, wins: 0}
    if (
      asksFirst(
        'Write',
        {closing: none, opening: none, ops: 0},
        await this.#askSettings()
      ) &&
      approved !== hash
    ) {
      const confirmation: Confirmation = {
        hash,
        closing: undefined,
        opening: undefined,
        lines: listTextChanges(current.text, text),
        firstApply: undefined,
        origin: {
          type: 'Write',
          filename: file.name,
          backsUp: (await this.#store.getLocal('disableBackups')) !== true
        },
        closingTabIDs: []
      }
      return await this.#ask(confirmation, 'Focus')
    }
    if (text === current.text) await this.#synced(current.stamp, text)
    else {
      await this.#backup(file.name, current.text)
      await this.#synced(await file.writeText(text), text)
      if (prev) this.#closedComments.onWrite(prev, doc)
      await this.#throttle.onWrite()
    }
    await this.#store.setLocal('paused', undefined)
    await this.#wrote(doc, snap, changes, new Map())
    await this.#report('Synced', [])
  }

  /**
   * file to browser (readme: .tabs ↔ Browser Sync), with the browser's
   * changes since the last sync merged in.
   */
  async #fromFile(
    file: Readonly<SyncFile>,
    current: Readonly<FileText>,
    reask: Reask = 'Focus',
    by: Readonly<ReadBy> = 'Auto',
    sides: Sides = 'Merge',
    /** times this read started over, since a tab changed after its merge. */
    restarts: number = 0
  ): Promise<void> {
    // so a later read, eg the answer to this one's question, takes the file
    // whole too, until a sync sets a new base.
    if (sides === 'FileWins') await this.#store.setLocal('rawBase', undefined)
    // in manual sync, an answer counts only for the read it answered.
    const approval =
      by === 'Auto' ? await this.#store.getLocal('approval') : by.approved
    let result = parse(current.text)
    if (
      result.type === 'Doc' &&
      sides === 'Merge' &&
      by === 'Auto' &&
      (await this.#browserWins(current.stamp.hash))
    ) {
      // a new worker or window may be here before Chromium's restore is done.
      await this.#settle()
      await this.#store.setLocal('paused', undefined)
      // eg an edit that asked, then was undone.
      await this.#dropFileAsk()
      // no IDs are known, so comments and gaps come from matching the file.
      await this.#toFile(file, result, current, new Map(), new Map())
      return await this.#report('Synced', [])
    }
    // a parse error, or a read that would close tabs, counts only once the
    // file holds still: an editor that truncates, then writes, may be caught
    // between, and an empty or half-written file often parses. text already
    // answered for is whole, which leaves a tab less time to open after Apply.
    for (let i = 0; i < maxParseRechecks; i++) {
      if (approval?.hash === current.stamp.hash) break
      if (!needsRecheck(result, await this.#strip.querySnap())) break
      await new Promise(resolve =>
        setTimeout(resolve, this.#parseRecheckMillis)
      )
      if (!(await file.readChanged(current.stamp))) break
      current = await file.readText()
      result = parse(current.text)
    }
    if (result.type === 'Failed') {
      // eg saved mid-edit: the question keeps its list until a save parses,
      // and Apply before then reports the error. stamped, so each poll
      // doesn't read it again.
      if (reask === 'Update') return await this.#writeStamp(current.stamp)
      await this.#dropFileAsk()
      await this.#writeStamp(current.stamp)
      await this.#store.setLocal('paused', true)
      const lines = current.text.split(/\r?\n/)
      return await this.#report(
        'NotSynced',
        result.errors.map(err => ({
          type: 'Parse',
          ...err,
          text: lines[err.line - 1] ?? ''
        }))
      )
    }
    this.#closedComments.onRead(await this.#readBase(), result)
    const snap = await this.#strip.querySnap()
    const firstApply =
      (await this.#store.getLocal('firstApplyPending')) === true
    // a button's read, or a file just loaded, takes the file whole.
    const {doc, lost} =
      sides === 'Merge' && by === 'Auto' && !firstApply
        ? await this.#mergeBrowser(result, snap)
        : {doc: result, lost: undefined}
    const closing = readClosing(snap, doc)
    const opening = readOpening(snap, doc)
    const ops = diff(snap, doc)
    const refusedURLs = await this.#readRefusedURLs(ops)
    if (refusedURLs.length) {
      await this.#dropFileAsk()
      await this.#writeStamp(current.stamp)
      await this.#store.setLocal('paused', true)
      return await this.#report(
        'NotSynced',
        refusedURLs.map(url => ({
          type: 'FileURL',
          msg:
            `Can't open ${url} until "Allow access to file URLs" is on. Turn ` +
            'it on with Open Extension Details, or remove the line.'
        }))
      )
    }
    await this.#store.setLocal('paused', undefined)
    // a newly loaded file's first change came from Open File…, a button.
    const origin: ChangeOrigin =
      by !== 'Auto' ? by.origin : firstApply ? 'FirstApply' : 'Edit'
    // an answer covers only the tabs it listed closing, not one opened since.
    const approved = isApproved(approval, current.stamp.hash, closing)
    const answeredTabIDs =
      approval?.hash === current.stamp.hash ? approval.closingTabIDs : undefined
    // by the first list, not the last, or reading the file twice would close a
    // tab opened since without an answer.
    const pending = await this.#store.getSession('pendingConfirm')
    const firstTabIDs =
      (fileAskHash(pending) === current.stamp.hash
        ? pending?.firstTabIDs
        : undefined) ?? readTabIDs(closing)
    if (
      !approved &&
      // an answer that missed a tab asks again, however little is left to do,
      // and a question that did stays up.
      (answeredTabIDs ||
        // eg a save that leaves nothing to change, which isn't an answer.
        reask === 'Update' ||
        closing.tabs.some(tab => !firstTabIDs.includes(tab.id)) ||
        asksFirst(
          origin,
          {
            closing: countChange(closing),
            opening: countChange(opening),
            ops: ops.length
          },
          await this.#askSettings()
        ))
    ) {
      // the stamp isn't saved, so nothing else reads the file as done.
      const confirmation: Confirmation = {
        hash: current.stamp.hash,
        // the question names every side that changes, not just the big one.
        closing: toChange(closing),
        opening: toChange(opening),
        lines: listChanges(snap, doc),
        firstApply:
          origin === 'Edit'
            ? undefined
            : {filename: file.name, moves: countMoves(snap, doc)},
        origin: {type: origin, filename: file.name},
        // with those answered for, as in #askRestore().
        closingTabIDs: [
          ...new Set([...(answeredTabIDs ?? []), ...readTabIDs(closing)])
        ],
        firstTabIDs
      }
      this.#askedStamp = current.stamp
      return await this.#ask(confirmation, reask)
    }
    await this.#store.setSession('applying', true)
    // cut short, eg by a reload, the tabs opened so far would merge as the
    // browser's own changes and open twice. with no base or synced hash, the
    // next read takes the file whole instead, and only the rest open. before the
    // last look at the browser, so nothing comes between it and the apply.
    const rawBase = await this.#store.getLocal('rawBase')
    const syncedHash = await this.#store.getLocal('syncedHash')
    if (ops.length) {
      await this.#store.setLocal('rawBase', undefined)
      await this.#store.setLocal('syncedHash', undefined)
    }
    let applied: Applied | undefined
    try {
      // at the limit, applies anyway: tabs opened or sent elsewhere since snap
      // are kept, and only one closed since opens again.
      if (
        restarts >= maxRestarts ||
        isSameTabs(snap, await this.#strip.querySnap())
      ) {
        // the browser's side of a conflict the file won.
        if (lost != null) await this.#backup(file.name, lost)
        // first, so a worker stopped while applying finishes on resume.
        if (origin === 'EndManualSync')
          await this.#store.setLocal('manualSyncOnly', false)
        applied = await apply(doc, this.#strip, snap)
        // the rest wait for the apply, so a worker stopped meanwhile doesn't ask
        // again.
        // eg an edit whose question waits shrinking under the limit, or Apply
        // landing while a refocus read asked again.
        await this.#dropFileAsk()
        // only its own: another file may have been picked meanwhile.
        if (firstApply) await this.#store.setLocal('firstApplyPending', false)
        // used up: the same text later, eg by undo, is a new edit, so it asks.
        await this.#store.setLocal('approval', undefined)
      } else {
        await this.#store.setLocal('rawBase', rawBase)
        await this.#store.setLocal('syncedHash', syncedHash)
      }
    } finally {
      await this.#store.setSession('applying', false)
    }
    // a tab changed since the merge, which applying would undo: merge again.
    if (!applied)
      return await this.#fromFile(file, current, reask, by, sides, restarts + 1)
    const {failures, urlsByTabID} = applied
    const applySnap = await this.#strip.querySnap()
    if (failures.length) {
      // the browser doesn't match the file, so writing the browser would
      // undo the edit: the file stays as written, and read, until the error's
      // resolved, but not synced, so the next browser start tries it again. the
      // base is the file less what didn't apply, so that still counts as the
      // file's change, and what the file lacks, eg a tab opened since the last
      // write, as the browser's. doc has both, so each side undoes one.
      await this.#writeStamp(current.stamp)
      const appliedDoc = readAppliedDoc(doc, applySnap, urlsByTabID)
      const base = mergeDocs(doc, result, appliedDoc)
      await this.#store.setLocal('rawBase', serialize(base.doc ?? appliedDoc))
      const {changes} = this.#throttle
      await this.#wrote(doc, applySnap, changes, urlsByTabID)
      // in manual sync, there's nothing to pause.
      const pauses = !(await this.#manualSync())
      if (pauses) await this.#store.setLocal('paused', true)
      await this.#report(
        pauses ? 'NotSynced' : 'Synced',
        failures.map(failure => ({
          type: 'Failure',
          msg: describeFailure(failure)
        }))
      )
    } else {
      const session = readSession(doc, applySnap, urlsByTabID)
      // the browser holds this text now, so a save landing before the write
      // merges against it, and a redirected tab isn't opened again.
      await this.#store.setLocal('rawBase', current.text)
      await this.#store.setSession('commentsByTabID', session.commentsByTabID)
      await this.#store.setSession('gapsByWinID', session.gapsByWinID)
      await this.#toFile(
        file,
        doc,
        current,
        session.commentsByTabID,
        session.gapsByWinID,
        by
      )
      await this.#report('Synced', [])
    }
  }

  /**
   * a pause no edit would fix, eg by a move refused while you dragged a tab:
   * finishes the edit, unless that opens a tab. a line that can't open waits
   * for a save instead, since trying it on each return could open it, eg in
   * another app, over and over.
   */
  async #finishPaused(): Promise<void> {
    if (!(await this.#store.getLocal('paused'))) return
    await this.#locked(async () => {
      // a browser start may have begun meanwhile. it forgets the base, and reads
      // the file itself once Chromium's restore settles.
      if (this.#settling > 0) return
      if ((await this.#store.getLocal('rawBase')) == null) return
      const file = await this.#accessFile()
      if (!file) return
      const current = await file.readText()
      const result = parse(current.text)
      if (result.type === 'Failed') return
      const snap = await this.#strip.querySnap()
      const {doc} = await this.#mergeBrowser(result, snap)
      if (diff(snap, doc).some(op => readOpenedURL(op) != null)) return
      await this.#fromFile(file, current)
    })
  }

  /**
   * the `file:` URLs that ops would open and Chromium would refuse. asked first,
   * since by the time it refuses, the rest has applied.
   */
  async #readRefusedURLs(ops: readonly Op[]): Promise<string[]> {
    const urls = readFileURLs(ops)
    return urls.length && !(await this.#strip.opensFileURLs()) ? urls : []
  }

  /**
   * writes the browser into the file if the text changed since the read
   * (readme: .tabs ↔ Browser Sync). an editor's save landing after the read is
   * newer, so it's read and applied instead of overwritten.
   */
  async #toFile(
    file: Readonly<SyncFile>,
    prev: Readonly<Doc> | undefined,
    read: Readonly<FileText>,
    commentsByTabID: Parameters<typeof merge>[2],
    gapsByWinID: Parameters<typeof merge>[3],
    /**
     * a manual read that a newer save interrupts asks again about the save.
     */
    by: ReadBy = 'Auto',
    /** the browser as the caller saw it, and the count read before. */
    seen?: {readonly snap: Readonly<Snap>; readonly changes: number}
  ): Promise<void> {
    const changes = seen?.changes ?? this.#throttle.changes
    const snap = seen?.snap ?? (await this.#strip.querySnap())
    // closed since the caller checked.
    if (!snap.wins.length) return await this.#forgetWins(changes)
    const doc = merge(
      prev,
      snap,
      this.#closedComments.putBack(prev, snap, commentsByTabID),
      gapsByWinID
    )
    const text = serialize(doc)
    // a save since the read is seen by the next check, never marked read here.
    if (text === read.text) await this.#synced(read.stamp, text)
    else {
      await this.#backup(file.name, read.text)
      // a stat after the backup, just before the write, narrows the gap a save
      // can land in.
      if (await file.readChanged(read.stamp))
        return await this.#fromFile(file, await file.readText(), 'Focus', by)
      await this.#synced(await file.writeText(text), text)
      const replaced = parse(read.text)
      if (replaced.type === 'Doc') this.#closedComments.onWrite(replaced, doc)
      await this.#throttle.onWrite()
    }
    await this.#wrote(doc, snap, changes, new Map())
  }

  /**
   * after a write: remembers comments and gaps by browser ID, and nothing is
   * left to write unless a browser change landed after the snapshot, changes
   * being the count read before it.
   */
  async #wrote(
    doc: Readonly<Doc>,
    snap: Readonly<Snap>,
    changes: number,
    appliedURLsByTabID: ReadonlyMap<number, string>
  ): Promise<void> {
    const session = readSession(doc, snap, appliedURLsByTabID)
    await this.#store.setSession('commentsByTabID', session.commentsByTabID)
    await this.#store.setSession('gapsByWinID', session.gapsByWinID)
    await this.#store.setSession('urlsByTabID', session.urlsByTabID)
    await this.#throttle.onSynced(changes)
  }

  /**
   * the file and browser agree on text: its stamp, so an unchanged file
   * isn't read again, the raw text, as the next merge's base, and its hash, for
   * the next browser start.
   */
  async #synced(stamp: Readonly<Stamp>, rawText: string): Promise<void> {
    await this.#writeStamp(stamp)
    await this.#store.setLocal('syncedHash', stamp.hash)
    await this.#store.setLocal('rawBase', rawText)
  }

  /** the text the file and browser last agreed on. */
  async #readBase(): Promise<Doc | undefined> {
    const rawBase = await this.#store.getLocal('rawBase')
    const base = rawBase == null ? undefined : parse(rawBase)
    return base?.type === 'Doc' ? base : undefined
  }

  /**
   * the file's doc with the browser's changes since the last sync merged in,
   * and the browser's text to back up when a conflict dropped one of them.
   * with no base, the file wins whole, and any tab it closes but a new tab
   * counts as dropped, since you may have opened it since the browser started.
   */
  async #mergeBrowser(
    fileDoc: Readonly<Doc>,
    snap: Readonly<Snap>
  ): Promise<{doc: Doc; lost: string | undefined}> {
    // no window left isn't every tab closed (see `#keepsFile()`).
    const baseDoc = snap.wins.length ? await this.#readBase() : undefined
    if (!baseDoc) {
      const closing = readClosing(snap, fileDoc)
      return {
        doc: fileDoc,
        lost: closing.tabs.some(tab => !isNewTab(tab.url))
          ? serialize(merge(undefined, snap, new Map(), new Map()))
          : undefined
      }
    }
    const browserDoc = merge(
      baseDoc,
      snap,
      this.#closedComments.putBack(
        baseDoc,
        snap,
        (await this.#store.getSession('commentsByTabID')) ?? new Map()
      ),
      (await this.#store.getSession('gapsByWinID')) ?? new Map()
    )
    const {doc, lost} = mergeDocs(baseDoc, fileDoc, browserDoc)
    // if the merge ever doesn't parse, the file wins whole.
    return {
      doc: doc ?? fileDoc,
      lost: !doc || lost ? serialize(browserDoc) : undefined
    }
  }

  /**
   * whether the first sync since the browser started, which has no base, takes
   * the browser: the file hasn't changed since the last sync, so nobody asked
   * for its tabs, and Chromium's setting chose what to open. by `syncedHash`,
   * not the stamp, which marks an edit that only paused as read too.
   */
  async #browserWins(hash: string): Promise<boolean> {
    return (
      (await this.#store.getLocal('rawBase')) == null &&
      (await this.#store.getLocal('syncedHash')) === hash
    )
  }

  /**
   * whether the last window closed with Chromium still running, eg for a site's
   * popup or an incognito window. the file then keeps that window's tabs, as
   * when Chromium quits, and the next window to open is a browser start.
   */
  async #keepsFile(): Promise<boolean> {
    const {changes} = this.#throttle
    if ((await this.#strip.querySnap()).wins.length) return false
    await this.#forgetWins(changes)
    return true
  }

  /**
   * forgets the base and every closed tab and window, but not the file.
   * changes is the count read before the snapshot with no windows, so one
   * opened since is still written.
   */
  async #forgetWins(changes: number): Promise<void> {
    for (const key of [
      'commentsByTabID',
      'gapsByWinID',
      'urlsByTabID'
    ] as const)
      await this.#store.setSession(key, undefined)
    await this.#store.setLocal('rawBase', undefined)
    // or the next window's start would wait for the file to be saved.
    await this.#store.setLocal('paused', undefined)
    await this.#throttle.onSynced(changes)
  }

  /**
   * whether a browser start never got to the file, eg its worker was stopped,
   * or a file was only half applied. a file's question or a pause means it did.
   * manual sync keeps no base, so there it's whether the file's comments were
   * matched.
   */
  async #awaitsStart(): Promise<boolean> {
    if (!(await this.#openFile())) return false
    if (await this.#manualSync())
      return (await this.#store.getSession('urlsByTabID')) == null
    return (
      (await this.#store.getLocal('rawBase')) == null &&
      fileAskHash(await this.#store.getSession('pendingConfirm')) == null &&
      !(await this.#store.getLocal('paused'))
    )
  }

  /**
   * once per worker, before any other work: forgets what a browser start does,
   * for one no event reported, eg so a question whose window went with the last
   * session isn't taken for cancelled, which would unlink the file.
   */
  async #checkBrowser(): Promise<void> {
    if (this.#checkedBrowser || this.#started) return
    this.#checkedBrowser = true
    const urlsByTabID = await this.#store.getSession('urlsByTabID')
    const gapsByWinID = await this.#store.getSession('gapsByWinID')
    if (!urlsByTabID || !gapsByWinID) return
    const snap = await this.#strip.querySnap()
    if (!isNewBrowser({urlsByTabID, gapsByWinID}, snap)) return
    for (const key of sessionKeys) await this.#store.setSession(key, undefined)
    await this.#forgetBrowser()
    await this.#ui.refreshPages()
  }

  /**
   * forgets the last session's browser: its text, no base for this one's
   * tabs, a pause, so it's read again, and an answer left unused, whose tab IDs
   * mean nothing now.
   */
  async #forgetBrowser(): Promise<void> {
    this.#closedComments.clear()
    await this.#store.setLocal('rawBase', undefined)
    await this.#store.setLocal('paused', undefined)
    await this.#store.setLocal('approval', undefined)
  }

  /** forgets the file and its state; the options page shows no file. */
  async #unlink(): Promise<void> {
    this.#closedComments.clear()
    for (const key of linkLocalKeys) await this.#store.setLocal(key, undefined)
    for (const key of sessionKeys) await this.#store.setSession(key, undefined)
    // clears the badge; the status isn't stored, as at
    // install.
    await this.#ui.showStatus({
      filename: undefined,
      lastSyncAt: undefined,
      problems: []
    })
  }

  /**
   * keeps the file's text before a write, unless backups are disabled or the
   * newest backup already holds the same text.
   */
  async #backup(filename: string, text: string): Promise<void> {
    if ((await this.#store.getLocal('disableBackups')) === true) return
    if ((await this.#store.newestBackup())?.text === text) return
    await this.#store.addBackup(filename, text)
  }

  /**
   * records the outcome for the options page and badge. the last sync time
   * moves only when a sync happened, not when a pause or error stopped it,
   * and a file only linked, in manual sync, has none yet.
   */
  async #report(
    outcome: 'Synced' | 'NotSynced' | 'Linked',
    problems: readonly Problem[]
  ): Promise<void> {
    const prev = await this.#store.getLocal('status')
    const file = await this.#openFile()
    const stat: Status = {
      filename: file?.name,
      lastSyncAt:
        outcome === 'Synced'
          ? Date.now()
          : outcome === 'Linked'
            ? undefined
            : prev?.lastSyncAt,
      problems: [...problems]
    }
    await this.#store.setLocal('status', stat)
    await this.#ui.showStatus(stat)
  }
}

function readTabIDs(closing: Readonly<Closing> | undefined): number[] {
  return closing?.tabs.map(tab => tab.id) ?? []
}

/** a side's counts, or undefined when it changes nothing. */
function toChange(
  change: Readonly<Closing> | Readonly<Opening>
): Change | undefined {
  const {length: tabs} = change.tabs
  const {length: wins} = change.wins
  return tabs || wins ? {tabs, wins} : undefined
}

function describeFailure(failure: Readonly<OpFailure>): string {
  const op = failure.op
  const url = readOpenedURL(op)
  return `${op.type}${url ? ` ${url}` : ''}: ${failure.msg}`
}

/**
 * the doc as the browser holds it once an edit partly applied: without the tabs
 * that didn't open, or any opened by hand meanwhile. urlsByTabID is `apply()`'s.
 */
function readAppliedDoc(
  doc: Readonly<Doc>,
  snap: Readonly<Snap>,
  urlsByTabID: ReadonlyMap<number, string>
): Doc {
  const applied = withURLs(
    {
      ...snap,
      wins: snap.wins.map(win => ({
        ...win,
        tabs: win.tabs.filter(tab => urlsByTabID.has(tab.id))
      }))
    },
    urlsByTabID
  )
  const session = readSession(doc, applied, new Map())
  return merge(doc, applied, session.commentsByTabID, session.gapsByWinID)
}

/** the `file:` URLs that ops would open. */
function readFileURLs(ops: readonly Op[]): string[] {
  return ops
    .map(readOpenedURL)
    .filter(url => url != null)
    .filter(url => url.startsWith('file:'))
}

function readOpenedURL(op: Readonly<Op>): string | undefined {
  if (op.type === 'CreateTab') return op.url
  if (op.type === 'CreateWin' && op.seed.type === 'Open') return op.seed.url
  return undefined
}

/**
 * a change's size for asking: a blank window alone doesn't ask (core/ask.ts),
 * and a backup that doesn't parse changes nothing.
 */
function countChange(
  change: Readonly<Closing> | Readonly<Opening> | undefined
): Change {
  return {
    tabs: change?.tabs.length ?? 0,
    wins: change?.wins.filter(win => !win.blank).length ?? 0
  }
}

/** runs work one at a time, in call order. */
export class Lock {
  #tail: Promise<void> = Promise.resolve()

  /**
   * the tail always resolves, so one failure, eg a report that can't be
   * saved, never skips the work queued after it; this caller still sees it.
   */
  async run(work: () => Promise<void>): Promise<void> {
    const prev = this.#tail
    let release = (): void => {}
    this.#tail = new Promise(resolve => (release = resolve))
    try {
      await prev
      await work()
    } finally {
      release()
    }
  }
}

/** the file version a pending file-side question asks about, if any. */
export function fileAskHash(
  pending: Readonly<Confirmation> | undefined
): string | undefined {
  return pending && fileSideOrigins.has(pending.origin.type)
    ? pending.hash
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

/** whether a file change asked, not a button: its Cancel unlinks the file. */
function cancelUnlinks(origin: Readonly<ConfirmOrigin>): boolean {
  return origin.type === 'Edit' || origin.type === 'FirstApply'
}

/**
 * whether an answer covers this read: the same file text, and only the tabs
 * it listed closing, not one opened since.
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
 * over, and `onTabURL()` saves a tab opened since, so replacing every tab isn't
 * a restart.
 */
export function isNewBrowser(
  synced: {
    readonly urlsByTabID: ReadonlyMap<number, string>
    readonly gapsByWinID: ReadonlyMap<number, unknown>
  },
  snap: Readonly<Snap>
): boolean {
  return (
    synced.urlsByTabID.size > 0 &&
    snap.wins.length > 0 &&
    !snap.wins.some(
      win =>
        synced.gapsByWinID.has(win.id) ||
        win.tabs.some(tab => synced.urlsByTabID.has(tab.id))
    )
  )
}

/**
 * whether a worker stopped mid-sync reads the file again on resume: a
 * half-applied file is, but a stop with a browser change pending was likely
 * a write, which is redone, not reverted.
 */
export function readsOnResume(applying: boolean, dirty: boolean): boolean {
  return applying || !dirty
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

function lostAccessMsg(filename: string): string {
  return `Chromium dropped access to ${filename}. Open File… to allow it again.`
}

function withoutLostAccess(
  filename: string,
  problems: readonly Problem[]
): Problem[] {
  const msg = lostAccessMsg(filename)
  return problems.filter(problem => problem.msg !== msg)
}

/**
 * a stat for `checkFile()`: whether the file may differ from the stamp. a
 * file gone, eg moved, reads as unchanged, since a read on returning to the
 * browser or writing reports it, rather than one every poll.
 */
async function readChangedQuietly(
  file: Readonly<SyncFile>,
  stamp: Readonly<Stamp> | undefined
): Promise<boolean> {
  try {
    return await file.readChanged(stamp)
  } catch {
    return false
  }
}

/**
 * what an answer to Write File… covers, as text to hash: all it would write but
 * titles, so a new title doesn't ask again. only compared, never written: the
 * file gets every tab's newest title.
 */
function writeScope(doc: Readonly<Doc>): string {
  const toURL = (tab: Readonly<Tab>): Tab => ({
    ...tab,
    line: {...tab.line, text: tab.url}
  })
  return serialize({
    ...doc,
    wins: doc.wins.map(win => ({
      ...win,
      nodes: win.nodes.map(node =>
        node.type === 'Tab'
          ? toURL(node)
          : {...node, tabs: node.tabs.map(tab => toURL(tab))}
      )
    }))
  })
}

/**
 * merges each side's changes since base, in the file's line endings and
 * final newline. lost is whether a conflict dropped a browser change. the merge
 * keeps to what parses, so doc is undefined only if it ever doesn't.
 */
function mergeDocs(
  base: Readonly<Doc>,
  file: Readonly<Doc>,
  browser: Readonly<Doc>
): {doc: Doc | undefined; lost: boolean} {
  const {lines, lost} = mergeThreeWay(
    readLines(base, file),
    readLines(file, file),
    readLines(browser, file)
  )
  const result = parse(lines.map(ln => `${ln}\n`).join(''))
  return {
    doc:
      result.type === 'Doc'
        ? {...result, eol: file.eol, eof: file.eof}
        : undefined,
    lost: lost.length > 0
  }
}

/** a doc's lines in another's indent, so both sides' lines compare. */
function readLines(doc: Readonly<Doc>, like: Readonly<Doc>): string[] {
  const text = serialize({...doc, indent: like.indent, eol: '\n'})
  return text ? text.replace(/\n$/, '').split('\n') : []
}
