import type {AskSettings, ChangeOrigin} from '../core/ask.ts'
import {asksFirst} from '../core/ask.ts'
import type {Closing, Opening} from '../core/diff.ts'
import {diff, readClosing, readOpening, readOtherChanges} from '../core/diff.ts'
import type {OpFailure} from '../core/execute.ts'
import {apply} from '../core/execute.ts'
import {listChanges, listTextChanges} from '../core/listing.ts'
import {merge, readSession} from '../core/merge.ts'
import type {Doc, Snap, TabStrip} from '../core/model.ts'
import {parse} from '../core/parse.ts'
import type {Focus} from '../core/schedule.ts'
import {nextFlushAt, readWinner} from '../core/schedule.ts'
import {serialize} from '../core/serialize.ts'
import type {FileText} from './file.ts'
import {hash as hashText} from './file.ts'
import type {
  Change,
  Confirmation,
  Problem,
  Stamp,
  Status,
  Store
} from './store.ts'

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

/** badge, notification, open pages, and the prompt window. */
export type SyncUI = {
  showStatus(status: Status, changed: boolean): Promise<void>
  /**
   * shows the prompt window, or focuses it. a Reask is the same file version
   * read again while its question is pending, and a Check is one that leaves
   * focus alone: either is Closed when no prompt window is open or opening,
   * ie it was closed unanswered.
   */
  askConfirm(
    confirmation: Confirmation,
    kind: ConfirmKind
  ): Promise<'Shown' | 'Closed'>
}

export type ConfirmKind = 'Ask' | 'Reask' | 'Check'

/**
 * whether a read of a file version already asked about focuses its confirm
 * window again, or leaves focus where it is.
 */
type Reask = 'Focus' | 'Check'

/**
 * what started a read: sync on its own, or by hand, Read File… or turning the
 * setting off, with the hash of the file version whose ask was answered.
 */
type ReadBy =
  | 'Auto'
  | {
      origin: 'Read' | 'EndByHand'
      approved: string | undefined
    }

/** how long after restore's last new tab to sync; ten times that at most. */
export const settleMillis: number = 1_000
/**
 * how long to wait before re-reading a file that doesn't parse: many editors
 * save by truncating and then writing, so a read between sees a broken file.
 */
export const parseRecheckMillis: number = 300
/** re-reads of a file still changing, before believing its parse error. */
const maxParseRechecks: number = 3

/**
 * the sync loop: file to browser and browser to file, one at a time
 * (readme: Storage).
 */
export class Sync {
  readonly #store: SyncStore
  readonly #strip: TabStrip
  readonly #ui: SyncUI
  readonly #openFile: () => Promise<SyncFile | undefined>
  readonly #parseRecheckMillis: number
  readonly #settleMillis: number
  #lock: Promise<void> = Promise.resolve()
  #timer: ReturnType<typeof setTimeout> | undefined
  /** the focused window, or -1 for none; undefined until an event says. */
  #focusedWinID: number | undefined
  #lastCreatedAt = 0
  /** start() ran, so resume() has nothing to finish. */
  #started = false
  /**
   * this worker ran sync work, which redoes any sync a stopped worker left:
   * a file never marked read is read again.
   */
  #worked = false
  /**
   * how many starts are waiting for session restore to settle: until none
   * is, nothing reads or writes, so a half-restored browser never
   * overwrites the file (readme: Which Side Wins).
   */
  #settling = 0
  /** runtime.onStartup fired: this worker came up with the browser. */
  #browserStarted = false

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
  }

  /** file to browser if the file changed, or always when forced. */
  async readFromFile(
    force: 'Force' | 'IfChanged',
    reask: Reask = 'Focus',
    by: Readonly<ReadBy> = 'Auto'
  ): Promise<void> {
    await this.#locked(async () => {
      const file = await this.#accessFile()
      if (!file) return
      if (
        force === 'IfChanged' &&
        !(await file.readChanged(await this.#store.getLocal('stamp')))
      )
        return
      await this.#fromFile(file, await file.readText(), reask, by)
    })
  }

  /**
   * Read File…, syncing by hand: makes the browser match the file, always
   * asking first, even when nothing would change (readme: Syncing by Hand).
   */
  async read(): Promise<void> {
    if (!(await this.#byHand())) return
    await this.readFromFile('Force', 'Focus', {
      origin: 'Read',
      approved: undefined
    })
  }

  /**
   * Write File…, syncing by hand: writes the browser to the file, after a
   * backup, always asking first with the lines it would add and drop.
   */
  async write(): Promise<void> {
    if (!(await this.#byHand())) return
    await this.#locked(async () => await this.#write(undefined))
  }

  /**
   * turning off syncing by hand: the file wins, as at a browser start, so
   * this asks when the browser would change, and the setting turns off only
   * once it's applied; Cancel keeps syncing by hand. with no file linked, it
   * just turns off.
   */
  async endByHand(): Promise<void> {
    if (!(await this.#byHand())) return
    const file = await this.#openFile()
    if (!file || !(await file.hasAccess()))
      return await this.#store.setLocal('syncByHand', false)
    await this.readFromFile('Force', 'Focus', {
      origin: 'EndByHand',
      approved: undefined
    })
  }

  /**
   * Open File…'s regained access: syncs, or by hand only matches comments
   * again.
   */
  async regranted(): Promise<void> {
    if (await this.#byHand())
      return await this.#locked(async () => await this.#matchFile())
    await this.readFromFile('Force')
  }

  /**
   * a file was picked or created: copy the browser into it if it's blank.
   * syncing by hand, a file that isn't blank is only linked, and nothing
   * syncs until Read File… or Write File… (readme: Syncing by Hand).
   */
  async switchFile(): Promise<void> {
    await this.#locked(async () => {
      // the last file's pause and question don't carry over: a pause would
      // keep browser changes from ever reaching the new file, and Cancel on
      // the old question would unlink the new one.
      for (const key of [
        'commentsByTabID',
        'gapsByWinID',
        'paused',
        'pendingConfirm'
      ] as const)
        await this.#store.setSession(key, undefined)
      const file = await this.#accessFile()
      if (!file) return
      const current = await file.readText()
      // a new file starts its own asks: an old answer can't apply to it.
      await this.#store.setLocal('approvedHash', undefined)
      const blank = /^\s*$/.test(current.text)
      // a blank file, as Create File… makes, has nothing to lose, so it's
      // filled even by hand.
      if (!blank && (await this.#byHand())) {
        await this.#store.setLocal('firstApplyPending', false)
        await this.#store.setLocal('stamp', undefined)
        await this.#matchFile(current)
        return await this.#report('Linked', [])
      }
      await this.#store.setLocal('firstApplyPending', !blank)
      if (!blank) return await this.#fromFile(file, current)
      await this.#toFile(file, undefined, current, new Map(), new Map())
      // the last file's errors, if any, are gone with it.
      await this.#report('Synced', [])
    })
  }

  /**
   * a backup's Restore always asks first, whatever its size, since it's a
   * deliberate rollback; nothing is written until it's approved (readme:
   * Safety).
   */
  async restore(backupID: number): Promise<void> {
    await this.#locked(async () => {
      const backup = await this.#store.getBackup(backupID)
      const file = await this.#accessFile()
      if (!backup || !file) return
      const parsed = parse(backup.text)
      const doc = parsed.type === 'Doc' ? parsed : undefined
      const snap = await this.#strip.querySnap()
      const closing = doc && readClosing(snap, doc)
      const opening = doc && readOpening(snap, doc)
      if (
        !asksFirst(
          'Restore',
          {
            closing: countChange(closing),
            opening: countChange(opening),
            ops: doc ? diff(snap, doc).length : 0
          },
          await this.#askSettings()
        )
      )
        return await this.#writeBackup(backupID)
      const confirmation: Confirmation = {
        hash: await hashText(backup.text),
        closing: closing && toChange(closing),
        opening: opening && toChange(opening),
        lines: doc ? listChanges(snap, doc) : [],
        firstApply: undefined,
        origin: {
          type: 'Restore',
          backupID,
          savedAt: backup.savedAt,
          fileName: file.name,
          parses: doc != null,
          backsUp: (await this.#store.getLocal('disableBackups')) !== true
        }
      }
      const pending = await this.#store.getSession('pendingConfirm')
      const kind =
        pending?.origin.type === 'Restore' && pending.hash === confirmation.hash
          ? 'Reask'
          : 'Ask'
      await this.#store.setSession('pendingConfirm', confirmation)
      // gone unanswered, as by its X: a cancel, which keeps the file.
      if ((await this.#ui.askConfirm(confirmation, kind)) === 'Closed')
        await this.#store.setSession('pendingConfirm', undefined)
    })
  }

  /**
   * Clear Backups… always asks first, since deleting can't be undone; Cancel
   * or the X deletes nothing and keeps the file linked (readme: Safety).
   */
  async clearBackups(): Promise<void> {
    await this.#locked(async () => {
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
        return await this.#store.clearBackups()
      const confirmation: Confirmation = {
        // by the backups' IDs, so an answer to an older list is ignored.
        hash: await hashText(
          `ClearBackups ${backups.map(backup => backup.id).join(' ')}`
        ),
        closing: undefined,
        opening: undefined,
        lines: [],
        firstApply: undefined,
        origin: {type: 'ClearBackups', count: backups.length}
      }
      const pending = await this.#store.getSession('pendingConfirm')
      const kind =
        pending?.origin.type === 'ClearBackups' &&
        pending.hash === confirmation.hash
          ? 'Reask'
          : 'Ask'
      await this.#store.setSession('pendingConfirm', confirmation)
      if ((await this.#ui.askConfirm(confirmation, kind)) === 'Closed')
        await this.#store.setSession('pendingConfirm', undefined)
    })
  }

  /**
   * a file edit's Cancel forgets the file, so nothing is applied or written; a
   * Restore's or Clear Backups…' changes nothing and keeps it (readme: Safety).
   */
  async answerConfirm(hash: string, ok: boolean): Promise<void> {
    const pending = await this.#store.getSession('pendingConfirm')
    // a prompt page left from an earlier question, or answered already, eg
    // by a second click before its window closed: a second Cancel would
    // otherwise unlink the file.
    if (pending?.hash !== hash) return
    await this.#store.setSession('pendingConfirm', undefined)
    const origin = pending.origin
    // by hand, Cancel changes nothing and keeps the file linked.
    if (origin.type === 'Read' || origin.type === 'EndByHand') {
      if (ok)
        await this.readFromFile('Force', 'Focus', {
          origin: origin.type,
          approved: hash
        })
      return
    }
    if (origin.type === 'Write') {
      if (ok) await this.#locked(async () => await this.#write(hash))
      return
    }
    if (origin.type === 'Restore') {
      if (ok)
        await this.#locked(async () => await this.#writeBackup(origin.backupID))
      return
    }
    if (origin.type === 'ClearBackups') {
      if (ok) await this.#locked(async () => await this.#store.clearBackups())
      return
    }
    if (!ok) return await this.#locked(async () => await this.#unlink())
    await this.#store.setLocal('approvedHash', hash)
    await this.readFromFile('Force')
  }

  /**
   * after a reload, the file wins only if it changed since Linear Tabs last
   * read or wrote it, by its modified time and size; otherwise the browser
   * may hold a change from just before the reload, within the write gap, so
   * the browser is written. a file still waiting on its first apply, or one
   * with parse errors, reads as usual.
   */
  async #reload(): Promise<void> {
    const file = await this.#accessFile()
    if (!file) return
    const current = await file.readText()
    const stamp = await this.#store.getLocal('stamp')
    const parsed = parse(current.text)
    if (
      stamp?.lastModified !== current.stamp.lastModified ||
      stamp.size !== current.stamp.size ||
      parsed.type === 'Failed' ||
      (await this.#store.getLocal('firstApplyPending')) === true
    )
      return await this.#fromFile(file, current)
    // the session's comments and gaps were cleared; tab IDs outlive a reload,
    // so the file's are matched to the browser again.
    const session = readSession(parsed, await this.#strip.querySnap())
    await this.#toFile(
      file,
      parsed,
      current,
      session.commentsByTabID,
      session.gapsByWinID
    )
    await this.#report('Synced', [])
  }

  /**
   * an approved Restore: backs up the file's text, then writes the backup's and
   * applies it.
   */
  async #writeBackup(backupID: number): Promise<void> {
    const backup = await this.#store.getBackup(backupID)
    const file = await this.#accessFile()
    if (!backup || !file) return
    await this.#backup(file.name, (await file.readText()).text)
    await file.writeText(backup.text)
    const current = await file.readText()
    // already approved, so applying it doesn't ask again.
    await this.#store.setLocal('approvedHash', current.stamp.hash)
    await this.#fromFile(file, current)
  }

  async #askSettings(): Promise<AskSettings> {
    return {
      dontAskLargeCloses:
        (await this.#store.getLocal('dontAskLargeCloses')) === true,
      dontAskLargeOpens:
        (await this.#store.getLocal('dontAskLargeOpens')) === true
    }
  }

  /** the prompt window closed unanswered, as by its X: a cancel. */
  async onPromptClosed(): Promise<void> {
    const pending = await this.#store.getSession('pendingConfirm')
    if (pending) await this.answerConfirm(pending.hash, false)
  }

  /**
   * a browser change; titles only get written, never win (readme: Which Side
   * Wins). syncing by hand, nothing is written until Write File….
   */
  async onBrowserEvent(kind: 'Structure' | 'Title'): Promise<void> {
    if (await this.#store.getSession('applying')) return
    if (await this.#byHand()) return
    const now = Date.now()
    await this.#store.setSession('dirty', true)
    await this.#store.setSession('lastEventAt', now)
    if (
      kind === 'Structure' &&
      (await this.#store.getSession('changedAt')) == null
    )
      await this.#store.setSession('changedAt', now)
    await this.#schedule('Kept')
  }

  onTabCreated(): void {
    this.#lastCreatedAt = Date.now()
  }

  /**
   * losing focus writes now; any window gaining it checks the file, even one
   * focused already or another Chromium window's, since some window managers,
   * eg GNOME on Wayland, never report losing focus to another app. the check
   * is a stat unless the file changed (readme: File Access).
   */
  async onFocusChanged(winID: number): Promise<void> {
    const prev = this.#focusedWinID
    this.#focusedWinID = winID
    // by hand, focus neither reads nor writes (readme: Syncing by Hand).
    if (this.#settling > 0 || (await this.#byHand())) return
    if (winID === noWinID) return await this.#schedule('Lost')
    // a pending confirm is brought back on returning from another app, but
    // not on moving between Chromium windows, as showing a closing line does.
    await this.readFromFile(
      'IfChanged',
      prev == null || prev === noWinID ? 'Focus' : 'Check'
    )
  }

  /**
   * the worker's first run: at browser startup the file wins, once session
   * restore settles, since a nearly empty browser must never overwrite it. at
   * a reload the newer side wins (readme: Which Side Wins). a browser start
   * may also report an update, so a reload waits the same settle, and the
   * start wins if it's reported too. syncing by hand, nothing syncs: the
   * file's comments are only matched to the browser again, so a later Write
   * File… keeps them.
   */
  async start(
    kind: 'Startup' | 'Reload' | 'Install',
    cleared: Promise<void>
  ): Promise<void> {
    this.#started = true
    // onStartup can fire beside an onInstalled chrome_update, also a Startup.
    if (kind === 'Startup' && this.#browserStarted) return
    if (kind === 'Startup') this.#browserStarted = true
    await cleared
    const byHand = await this.#byHand()
    if (kind === 'Install' && !byHand) return await this.readFromFile('Force')
    await this.#settle()
    if (kind === 'Reload' && this.#browserStarted) return
    if (byHand) return await this.#locked(async () => await this.#matchFile())
    if (kind === 'Reload')
      return await this.#locked(async () => await this.#reload())
    await this.readFromFile('Force')
  }

  /** waits until session restore stops opening tabs, or the most to wait. */
  async #settle(): Promise<void> {
    const startedAt = Date.now()
    this.#lastCreatedAt = startedAt
    this.#settling++
    try {
      for (;;) {
        const now = Date.now()
        if (
          now - this.#lastCreatedAt >= this.#settleMillis ||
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
   * finishes work a stopped worker left: a sync or a write. by hand, an
   * interrupted Read File… or Write File… is left for the user to press again.
   */
  async resume(): Promise<void> {
    if (this.#started) return
    if (await this.#byHand()) {
      await this.#store.setSession('applying', false)
      return
    }
    if (!this.#worked && (await this.#store.getSession('syncing'))) {
      await this.#store.setSession('applying', false)
      return await this.readFromFile('Force')
    }
    if (await this.#store.getSession('dirty')) await this.#schedule('Kept')
  }

  /**
   * browser to file, unless the file changed later (readme: Which Side Wins).
   */
  async flush(): Promise<void> {
    clearTimeout(this.#timer)
    this.#timer = undefined
    // the startup read writes whatever changed meanwhile.
    if (this.#settling > 0) return
    await this.#locked(async () => {
      if (await this.#byHand()) return
      if (!(await this.#store.getSession('dirty'))) return
      const file = await this.#accessFile()
      if (!file) return
      const current = await file.readText()
      const stamp = await this.#store.getLocal('stamp')
      const changed = current.stamp.hash !== stamp?.hash
      // a file edit waiting on the prompt window stays until it's answered
      // (readme: Safety), whatever the browser did.
      const held = (await this.#store.getSession('pendingConfirm'))?.hash
      if (changed && held === current.stamp.hash) return
      const changedAt = await this.#store.getSession('changedAt')
      if (
        changed &&
        readWinner(current.stamp.lastModified, changedAt) === 'File'
      )
        return await this.#fromFile(file, current)
      // paused by a parse error: the fix will be newer, so it wins.
      if (!changed && (await this.#store.getSession('paused'))) return
      const parsed = parse(current.text)
      await this.#toFile(
        file,
        parsed.type === 'Doc' ? parsed : undefined,
        current,
        (await this.#store.getSession('commentsByTabID')) ?? new Map(),
        (await this.#store.getSession('gapsByWinID')) ?? new Map()
      )
      await this.#report('Synced', [])
    })
  }

  async #schedule(focus: Focus): Promise<void> {
    const now = Date.now()
    const at = nextFlushAt(
      now,
      await this.#store.getSession('lastWriteAt'),
      (await this.#store.getSession('dirty'))
        ? await this.#store.getSession('lastEventAt')
        : undefined,
      focus
    )
    if (at == null) return
    if (at <= now) return await this.flush()
    clearTimeout(this.#timer)
    this.#timer = setTimeout(() => void this.flush(), at - now)
  }

  /** runs work one at a time, recording it so a restarted worker can finish. */
  async #locked(work: () => Promise<void>): Promise<void> {
    this.#worked = true
    const run = this.#lock.then(async () => {
      await this.#store.setSession('syncing', true)
      try {
        await work()
      } catch (err) {
        await this.#report('NotSynced', [
          {
            type: 'Failure',
            msg: err instanceof Error ? err.message : String(err)
          }
        ])
      } finally {
        await this.#store.setSession('applying', false)
        await this.#store.setSession('syncing', false)
      }
    })
    this.#lock = run
    await run
  }

  async #accessFile(): Promise<SyncFile | undefined> {
    const file = await this.#openFile()
    if (!file) return
    if (await file.hasAccess()) return file
    // Chromium dropped the grant, eg on a restart: show no file, but keep the
    // handle, so Open File… can ask to allow it again in one click.
    const prev = await this.#store.getLocal('status')
    const status: Status = {
      fileName: undefined,
      lastSyncAt: prev?.lastSyncAt,
      problems: []
    }
    await this.#store.setLocal('status', status)
    await this.#ui.showStatus(status, true)
    return undefined
  }

  async #byHand(): Promise<boolean> {
    return (await this.#store.getLocal('syncByHand')) === true
  }

  /**
   * matches the file's comments and gaps to the browser without changing
   * either, as syncing by hand does at start and on linking a file, so the
   * next Write File… keeps them even for a tab that has since changed URL.
   */
  async #matchFile(read?: Readonly<FileText>): Promise<void> {
    const file = await this.#accessFile()
    if (!file) return
    const parsed = parse((read ?? (await file.readText())).text)
    if (parsed.type === 'Failed') return
    const session = readSession(parsed, await this.#strip.querySnap())
    await this.#store.setSession('commentsByTabID', session.commentsByTabID)
    await this.#store.setSession('gapsByWinID', session.gapsByWinID)
  }

  /**
   * Write File…: asks with the file lines the write would drop and add, then on
   * approval of the same file text and browser, approved being that ask's
   * hash, backs up the file and writes it; anything changed since asks again.
   */
  async #write(approved: string | undefined): Promise<void> {
    const file = await this.#accessFile()
    if (!file) return
    const current = await file.readText()
    const parsed = parse(current.text)
    const snap = await this.#strip.querySnap()
    const doc = merge(
      parsed.type === 'Doc' ? parsed : undefined,
      snap,
      (await this.#store.getSession('commentsByTabID')) ?? new Map(),
      (await this.#store.getSession('gapsByWinID')) ?? new Map()
    )
    const text = serialize(doc)
    const hash = await hashText(`Write\n${current.stamp.hash}\n${text}`)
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
          fileName: file.name,
          backsUp: (await this.#store.getLocal('disableBackups')) !== true
        }
      }
      const pending = await this.#store.getSession('pendingConfirm')
      const kind =
        pending?.origin.type === 'Write' && pending.hash === hash
          ? 'Reask'
          : 'Ask'
      await this.#store.setSession('pendingConfirm', confirmation)
      if ((await this.#ui.askConfirm(confirmation, kind)) === 'Closed')
        await this.#store.setSession('pendingConfirm', undefined)
      return
    }
    if (text === current.text)
      await this.#store.setLocal('stamp', current.stamp)
    else {
      await this.#backup(file.name, current.text)
      await this.#store.setLocal('stamp', await file.writeText(text))
      await this.#store.setSession('lastWriteAt', Date.now())
    }
    await this.#store.setSession('paused', false)
    await this.#wrote(doc, snap)
    await this.#report('Synced', [])
  }

  /** file to browser (readme: .tabs ↔ Browser Sync). */
  async #fromFile(
    file: Readonly<SyncFile>,
    current: Readonly<FileText>,
    reask: Reask = 'Focus',
    by: Readonly<ReadBy> = 'Auto'
  ): Promise<void> {
    let result = parse(current.text)
    // a parse error counts only once a re-read shows the same text.
    for (let i = 0; result.type === 'Failed' && i < maxParseRechecks; i++) {
      await new Promise(resolve =>
        setTimeout(resolve, this.#parseRecheckMillis)
      )
      const again = await file.readText()
      if (again.stamp.hash === current.stamp.hash) break
      current = again
      result = parse(current.text)
    }
    if (result.type === 'Failed') {
      await this.#store.setLocal('stamp', current.stamp)
      await this.#store.setSession('paused', true)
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
    await this.#store.setSession('paused', false)
    const doc = result
    const snap = await this.#strip.querySnap()
    const closing = readClosing(snap, doc)
    const opening = readOpening(snap, doc)
    const ops = diff(snap, doc)
    // a newly loaded file's first change came from Open File…, a button.
    const origin: ChangeOrigin =
      by !== 'Auto'
        ? by.origin
        : (await this.#store.getLocal('firstApplyPending')) === true
          ? 'FirstApply'
          : 'Edit'
    // by hand, an answer counts only for the read it answered.
    const approved =
      by === 'Auto' ? await this.#store.getLocal('approvedHash') : by.approved
    if (
      asksFirst(
        origin,
        {
          closing: countChange(closing),
          opening: countChange(opening),
          ops: ops.length
        },
        await this.#askSettings()
      ) &&
      approved !== current.stamp.hash
    ) {
      // the stamp isn't saved, so nothing else reads the file as done.
      const confirmation: Confirmation = {
        hash: current.stamp.hash,
        // the question names every side that changes, not just the large one.
        closing: toChange(closing),
        opening: toChange(opening),
        lines: listChanges(snap, doc),
        firstApply:
          origin === 'Edit'
            ? undefined
            : {fileName: file.name, ...readOtherChanges(snap, doc, ops)},
        origin: {type: origin, fileName: file.name}
      }
      // a read racing the prompt window's X, eg on refocus, finds it still
      // pending; with no window left, that's the cancel the X meant.
      const pending = await this.#store.getSession('pendingConfirm')
      const kind: ConfirmKind =
        pending?.origin.type === origin && pending.hash === confirmation.hash
          ? reask === 'Focus'
            ? 'Reask'
            : 'Check'
          : 'Ask'
      await this.#store.setSession('pendingConfirm', confirmation)
      if ((await this.#ui.askConfirm(confirmation, kind)) !== 'Closed') return
      // by hand, an unanswered ask changes nothing and keeps the file.
      if (by === 'Auto') await this.#unlink()
      else await this.#store.setSession('pendingConfirm', undefined)
      return
    }
    if (origin === 'EndByHand') await this.#store.setLocal('syncByHand', false)
    await this.#store.setLocal('firstApplyPending', false)
    await this.#store.setSession('applying', true)
    let failures: OpFailure[]
    try {
      failures = await apply(doc, this.#strip)
    } finally {
      await this.#store.setSession('applying', false)
    }
    if (failures.length) {
      // the browser doesn't match the file, so writing the browser would
      // undo the edit: the file stays as written, and read.
      await this.#store.setLocal('stamp', current.stamp)
      await this.#wrote(doc, await this.#strip.querySnap())
    } else {
      const session = readSession(doc, await this.#strip.querySnap())
      await this.#toFile(
        file,
        doc,
        current,
        session.commentsByTabID,
        session.gapsByWinID,
        by
      )
    }
    await this.#report(
      'Synced',
      failures.map(failure => ({
        type: 'Failure',
        msg: describeFailure(failure)
      }))
    )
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
     * a read by hand that a newer save interrupts asks again about the save.
     */
    by: ReadBy = 'Auto'
  ): Promise<void> {
    const snap = await this.#strip.querySnap()
    const doc = merge(prev, snap, commentsByTabID, gapsByWinID)
    const text = serialize(doc)
    // a save since the read is seen by the next check, never marked read here.
    if (text === read.text) await this.#store.setLocal('stamp', read.stamp)
    else {
      // a stat, just before the write, narrows the gap a save can land in.
      if (await file.readChanged(read.stamp))
        return await this.#fromFile(file, await file.readText(), 'Focus', by)
      await this.#backup(file.name, read.text)
      await this.#store.setLocal('stamp', await file.writeText(text))
      await this.#store.setSession('lastWriteAt', Date.now())
    }
    await this.#wrote(doc, snap)
  }

  /**
   * after a write: remembers comments and gaps by browser ID, and nothing is
   * left to write.
   */
  async #wrote(doc: Readonly<Doc>, snap: Readonly<Snap>): Promise<void> {
    const session = readSession(doc, snap)
    await this.#store.setSession('commentsByTabID', session.commentsByTabID)
    await this.#store.setSession('gapsByWinID', session.gapsByWinID)
    await this.#store.setSession('dirty', false)
    await this.#store.setSession('changedAt', undefined)
    await this.#store.setSession('lastEventAt', undefined)
  }

  /** forgets the file and its state; the options page shows no file. */
  async #unlink(): Promise<void> {
    for (const key of [
      'handle',
      'stamp',
      'firstApplyPending',
      'approvedHash'
    ] as const)
      await this.#store.setLocal(key, undefined)
    for (const key of [
      'pendingConfirm',
      'dirty',
      'paused',
      'commentsByTabID',
      'gapsByWinID'
    ] as const)
      await this.#store.setSession(key, undefined)
    const status: Status = {
      fileName: undefined,
      lastSyncAt: undefined,
      problems: []
    }
    await this.#store.setLocal('status', status)
    await this.#ui.showStatus(status, true)
  }

  /**
   * keeps the file's text before a write, unless backups are disabled or the
   * newest backup already holds the same text.
   */
  async #backup(fileName: string, text: string): Promise<void> {
    if ((await this.#store.getLocal('disableBackups')) === true) return
    if ((await this.#store.newestBackup())?.text === text) return
    await this.#store.addBackup(fileName, text)
  }

  /**
   * records the outcome for the options page and badge. the last sync time
   * moves only when a sync happened, not when a pause or error stopped it,
   * and a file only linked, by hand, has none yet.
   */
  async #report(
    outcome: 'Synced' | 'NotSynced' | 'Linked',
    problems: readonly Problem[]
  ): Promise<void> {
    const prev = await this.#store.getLocal('status')
    const file = await this.#openFile()
    const status: Status = {
      fileName: file?.name,
      lastSyncAt:
        outcome === 'Synced'
          ? Date.now()
          : outcome === 'Linked'
            ? undefined
            : prev?.lastSyncAt,
      problems: [...problems]
    }
    await this.#store.setLocal('status', status)
    await this.#ui.showStatus(
      status,
      JSON.stringify(prev?.problems ?? []) !== JSON.stringify(problems)
    )
  }
}

export const noWinID: typeof chrome.windows.WINDOW_ID_NONE = -1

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
  const url =
    op.type === 'CreateTab'
      ? op.url
      : op.type === 'CreateWin' && op.seed.type === 'Open'
        ? op.seed.url
        : undefined
  if (url?.startsWith('file:'))
    return (
      `couldn't open ${url}: turn on "Allow access to file URLs" in Linear ` +
      `Tabs' extension settings (${failure.msg})`
    )
  return `${op.type}${url ? ` ${url}` : ''}: ${failure.msg}`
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
