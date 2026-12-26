import type {ListLine} from '../core/listing.ts'
import type {Comment, Line} from '../core/model.ts'
import type {StartKind} from './start.ts'

/** what the options page shows about the last sync. */
export type Problem =
  | {
      type: 'Parse'
      /** 1-based. */
      line: number
      code: string
      msg: string
      text: string
    }
  /** a failed op or an unexpected error. */
  | {type: 'Failure'; msg: string}
  /**
   * a `file:` tab that can't open until "Allow access to file URLs" is on,
   * which pauses syncing, as a parse error does.
   */
  | {type: 'FileURL'; msg: string}

export type Status = {
  filename: string | undefined
  /** epoch millis, as `Date.now()`. */
  lastSyncAt: number | undefined
  problems: Problem[]
}

/** what identifies a version of the file without reading it. */
export type Stamp = {
  /** epoch millis, as `File.lastModified`. */
  lastModified: number
  size: number
  /** SHA-256 of the text, in hex. */
  hash: string
}

export type Backup = {
  /**
   * when it was saved, in epoch millis, but always past the last one's, even if
   * the clock was set back. the oldest versions counted from 1.
   */
  id: number
  /** epoch millis, as `Date.now()`. */
  savedAt: number
  filename: string
  text: string
}

/** every backup's ID, and the backups not known yet, both newest first. */
export type NewBackups = {
  /** any Chromium lost included. */
  ids: number[]
  /** without any Chromium lost. */
  added: Backup[]
}

/** kept across browser restarts. */
export type LocalValues = {
  handle: FileSystemFileHandle
  /**
   * counts the files picked, so what a sync saw of the last one, or did to it,
   * isn't taken for this one's.
   */
  pick: number
  /**
   * the file version last synced, paused on, or asked about: only a save since
   * is read. none when the file is to be read whatever it is.
   */
  stamp: Stamp
  /**
   * the raw text Linear Tabs last wrote or read, which the file and browser
   * agreed on: each side's changes since are merged.
   */
  rawBase: string
  /**
   * the text's both sides last had whole, kept past the browser that had it, so
   * a start can tell whether the file changed while Chromium was closed.
   */
  syncedHash: string
  /**
   * `fingerprint()` of the text being written to the file, stored before the
   * write begins and until the file is next looked at. a worker stopped before
   * storing that it wrote leaves it, so the next knows the text isn't your edit.
   */
  writing: number
  /**
   * the options page's don't ask before a file edit opens or closes more than
   * 10 tabs or a window; off unless true.
   */
  dontAskBigApplies: boolean
  /** a file was just loaded, so its first change to the browser asks. */
  firstApplyPending: boolean
  /** the options page's Disable backups; off unless true. */
  disableBackups: boolean
  /**
   * the options page's Manual syncs only: sync only by Read File… and Write
   * File…; off unless true.
   */
  manualSyncOnly: boolean
  status: Status
  /**
   * an error applying the file pauses syncing until the file changes, or for a
   * `file:` tab that can't open, until the setting is on too. kept across the reload turning it
   * on causes, or a browser change just after would overwrite the file.
   */
  paused: boolean
  /** an answered ask, kept across a reload, until it's applied. */
  approval: Approval
}

/**
 * the file version whose confirmation the user approved, and the browser tabs
 * it listed closing: a tab opened since was never asked about, so it asks
 * again.
 */
export type Approval = {hash: string; closingTabIDs: number[]}

/** valid for one browser session, since tab IDs are; cleared at startup. */
export type SessionValues = {
  /** the big edit waiting on the prompt page. */
  pendingConfirm: Confirmation
  /**
   * a handle a picker just returned, only until the page loads it back, before
   * the file is linked (ui/opts/picker.ts pickStored()).
   */
  picked: FileSystemFileHandle
  /**
   * the prompt window the worker opened, so its X cancels even for a worker
   * that never saw it open.
   */
  promptWinID: number
  commentsByTabID: ReadonlyMap<number, Comment[]>
  gapsByWinID: ReadonlyMap<number, Line[]>
  /** each saved tab's URL when last seen (core/merge.ts Session). */
  urlsByTabID: ReadonlyMap<number, string>
}

/** whatever is stored of the local and session values. */
export type StoredValues = {
  [key in keyof LocalValues | keyof SessionValues]?:
    (LocalValues & SessionValues)[key] | undefined
}

/**
 * what Unlink File does with a stored value: keeps a setting, and deletes a
 * value about the linked file, local or session. a session value is never a
 * setting.
 */
type StoredKind<Key> = Key extends keyof SessionValues
  ? 'Session'
  : 'Setting' | 'Link'

/** tabs and windows a file edit would open or close, as counts and a list. */
export type Change = {tabs: number; wins: number}

/**
 * what a first apply's, a Read's, or a Restore's question counts under Also.
 */
export type FirstApply = {
  filename: string
  /** existing tabs that change place, a moved group's included. */
  moves: number
}

/**
 * what asked (core/ask.ts): a file edit or the first apply after Open
 * File…, whose Cancel unsyncs the file, named for the intro, or a backup's
 * Restore, whose Cancel changes nothing.
 */
export type ConfirmOrigin =
  | {type: 'Edit' | 'FirstApply'; filename: string}
  | {
      type: 'Restore'
      backupID: number
      /** the backup's, in epoch millis. */
      savedAt: number
      filename: string
      /**
       * the backup doesn't parse, so it has no diff, and syncing pauses after.
       */
      parses: boolean
      /**
       * whether the file's current text is backed up first: not when backups
       * are off.
       */
      backsUp: boolean
    }
  /** deletes every saved backup; the file and browser don't change. */
  | {type: 'ClearBackups'; count: number}
  /**
   * in manual sync: Read File… makes the browser match the file, and turning
   * the setting off does too before sync runs on its own again. Cancel changes
   * nothing and keeps the file linked.
   */
  | {type: 'Read' | 'EndManualSync'; filename: string}
  /**
   * Write File… writes the browser to the file; its lines are the file's text
   * diff. Cancel changes nothing.
   */
  | {
      type: 'Write'
      filename: string
      /**
       * whether the file's current text is backed up first: not when backups
       * are off.
       */
      backsUp: boolean
    }

/** an edit waiting for an answer. */
export type Confirmation = {
  hash: string
  /** only if closing asks. */
  closing: Change | undefined
  /** only if opening asks. */
  opening: Change | undefined
  /** every change, as one diff in the file's order. */
  lines: ListLine[]
  /** when a button asked, eg Open File…, which counts every change. */
  firstApply: FirstApply | undefined
  origin: ConfirmOrigin
  /**
   * the browser tabs listed as closing, which an approval may close, with any
   * listed by the question this one replaced on Apply.
   */
  closingTabIDs: number[]
  /**
   * for a file's question, the tabs it listed closing when first asked, before
   * any reread while it waits.
   */
  firstTabIDs?: number[]
}

/** the newest backups, kept however old. */
export const maxNewestBackups: number = 50
/** past the newest, the first backup each hour is kept for a day. */
export const maxHourlyBackups: number = 24
/** past those, the first backup each day is kept until `maxBackupDays`. */
export const maxDailyBackups: number = 26
export const maxBackupDays: number = 27
const dayMillis: number = 24 * 60 * 60 * 1_000
const dbName: string = 'linear-tabs'
const dbVersion: number = 1

/** every stored value's kind. a new key won't compile until it's here. */
const storedKinds: {
  readonly [key in keyof StoredValues]-?: StoredKind<key>
} = {
  handle: 'Link',
  pick: 'Link',
  stamp: 'Link',
  rawBase: 'Link',
  syncedHash: 'Link',
  writing: 'Link',
  dontAskBigApplies: 'Setting',
  firstApplyPending: 'Link',
  disableBackups: 'Setting',
  manualSyncOnly: 'Setting',
  status: 'Link',
  paused: 'Link',
  approval: 'Link',
  pendingConfirm: 'Session',
  picked: 'Session',
  promptWinID: 'Session',
  commentsByTabID: 'Session',
  gapsByWinID: 'Session',
  urlsByTabID: 'Session'
}

const storedKeys = Object.keys(storedKinds) as (keyof StoredValues)[]

/** the part of `IDBDatabase` an upgrade uses, so tests can fake it. */
export type UpgradingDB = {
  createObjectStore(
    name: string,
    opts?: {keyPath: string; autoIncrement: boolean}
  ): unknown
}

/** creates a new database's stores. */
export function upgradeDB(db: UpgradingDB): void {
  db.createObjectStore('local')
  db.createObjectStore('session')
  db.createObjectStore('backups', {keyPath: 'id', autoIncrement: true})
}

/** IndexedDB, shared by the worker and the extension's pages. */
export class Store {
  /** opens without waiting, so the worker can register listeners first. */
  static open(): Store {
    return new Store(
      new Connection(async () => {
        const req = indexedDB.open(dbName, dbVersion)
        req.addEventListener('upgradeneeded', () => upgradeDB(req.result))
        return await done(req)
      })
    )
  }

  readonly #db: Connection<IDBDatabase>

  constructor(db: Connection<IDBDatabase>) {
    this.#db = db
  }

  async getLocal<K extends keyof LocalValues>(
    key: K
  ): Promise<LocalValues[K] | undefined> {
    return await read((await this.#tx('local', 'readonly')).get(key))
  }

  /** stores a value, or deletes it when undefined. */
  async setLocal<K extends keyof LocalValues>(
    key: K,
    val: LocalValues[K] | undefined
  ): Promise<void> {
    const store = await this.#tx('local', 'readwrite')
    if (val === undefined) await done(store.delete(key))
    else await done(store.put(val, key))
  }

  /**
   * takes a step from what's stored, and stores what it changed, in one
   * transaction: nothing it decided on can be old, and a worker stopped meanwhile
   * leaves all of the change or none. returns the step, and the keys it changed.
   * `picked` is left out of both, since reading it would hold the picked file
   * (see `pickStored()`). values Chromium lost are deleted first, and the step
   * is taken without them.
   */
  async update<Ret extends {state: StoredValues}>(
    step: (vals: StoredValues) => Ret
  ): Promise<Ret & {changed: (keyof StoredValues)[]}> {
    const lost: (keyof StoredValues)[] = []
    const ret = await this.#update(step, lost)
    if (ret) return ret
    await this.#forgetLost(lost)
    const again = await this.#update(step, [])
    if (!again) throw Error('Chromium lost what Linear Tabs stored')
    return again
  }

  /**
   * deletes lost values. in its own transaction, since Chromium never commits
   * one that read a lost value. without the last synced text, nothing tells a
   * tab you opened from a line you deleted, so if the file changed too, it asks
   * before closing any. a lost question is asked again from the file.
   */
  async #forgetLost(lost: readonly (keyof StoredValues)[]): Promise<void> {
    const tx = (await this.#db.get()).transaction(
      ['local', 'session'],
      'readwrite'
    )
    for (const key of lost) tx.objectStore(storeName(key)).delete(key)
    const local = tx.objectStore('local')
    if (lost.includes('rawBase')) local.put(true, 'firstApplyPending')
    if (lost.includes('pendingConfirm')) local.delete('stamp')
    await committed(tx)
  }

  /** `update()`, or nothing if Chromium lost any value, each added to lost. */
  async #update<Ret extends {state: StoredValues}>(
    step: (vals: StoredValues) => Ret,
    lost: (keyof StoredValues)[]
  ): Promise<(Ret & {changed: (keyof StoredValues)[]}) | undefined> {
    const tx = (await this.#db.get()).transaction(
      ['local', 'session'],
      'readwrite'
    )
    const entries = await Promise.all(
      storedKeys
        .filter(key => key !== 'picked')
        .map(async (key): Promise<[key: string, val: unknown]> => [
          key,
          await read(tx.objectStore(storeName(key)).get(key), () =>
            lost.push(key)
          )
        ])
    )
    if (lost.length) return void tx.abort()
    const vals = Object.fromEntries(entries) as StoredValues
    let ret: Ret & {changed: (keyof StoredValues)[]}
    try {
      const next = step(vals)
      ret = {...next, changed: readChangedKeys(vals, next.state)}
      for (const key of ret.changed) {
        const store = tx.objectStore(storeName(key))
        const val = ret.state[key]
        if (val === undefined) store.delete(key)
        else store.put(val, key)
      }
    } catch (err) {
      tx.abort()
      throw err
    }
    await committed(tx)
    return ret
  }

  /**
   * links a newly picked file, so a sync before the worker hears of it never
   * takes it for an edit to the last one.
   */
  async linkFile(handle: FileSystemFileHandle): Promise<void> {
    await this.update(vals => ({state: pickFile(vals, handle)}))
  }

  async getSession<K extends keyof SessionValues>(
    key: K
  ): Promise<SessionValues[K] | undefined> {
    return await read((await this.#tx('session', 'readonly')).get(key))
  }

  async setSession<K extends keyof SessionValues>(
    key: K,
    val: SessionValues[K] | undefined
  ): Promise<void> {
    const store = await this.#tx('session', 'readwrite')
    if (val === undefined) await done(store.delete(key))
    else await done(store.put(val, key))
  }

  /**
   * tab IDs are valid for one browser session, so the session store is too. a
   * browser start also forgets what the last browser agreed on, in the same
   * transaction, or a worker stopped here would leave tabs that look closed.
   */
  async clearSession(kind: StartKind): Promise<void> {
    const tx = (await this.#db.get()).transaction(
      ['local', 'session'],
      'readwrite'
    )
    tx.objectStore('session').clear()
    if (kind === 'Startup')
      for (const key of ['stamp', 'rawBase'] satisfies (keyof LocalValues)[])
        tx.objectStore('local').delete(key)
    await committed(tx)
  }

  async addBackup(filename: string, text: string): Promise<void> {
    const store = await this.#tx('backups', 'readwrite')
    const ids = await done<number[]>(store.getAllKeys())
    const savedAt = Date.now()
    // the time as the ID tells each one's age without reading its text.
    const id = Math.max(savedAt, (ids.at(-1) ?? 0) + 1)
    store.add({id, savedAt, filename, text})
    for (const old of idsToPrune([...ids, id])) store.delete(old)
    await committed(store.transaction)
  }

  /** deletes every backup, eg when backups are disabled. */
  async clearBackups(): Promise<void> {
    await done((await this.#tx('backups', 'readwrite')).clear())
  }

  /** newest first, without any Chromium lost. */
  async queryBackups(): Promise<Backup[]> {
    return (await this.queryNewBackups(new Set())).added
  }

  /** reads every backup's ID, but only the unknown ones' texts. */
  async queryNewBackups(known: ReadonlySet<number>): Promise<NewBackups> {
    const store = await this.#tx('backups', 'readonly')
    const ids = (await done<number[]>(store.getAllKeys())).reverse()
    // each on its own, since `getAll()` fails if any is lost.
    const added = await Promise.all(
      ids
        .filter(id => !known.has(id))
        .map(async id => await read<Backup>(store.get(id)))
    )
    return {ids, added: added.filter(backup => backup != null)}
  }

  /** the latest backup, without reading the others; none if it's lost. */
  async newestBackup(): Promise<Backup | undefined> {
    const cursor = await read<IDBCursorWithValue | null>(
      (await this.#tx('backups', 'readonly')).openCursor(null, 'prev')
    )
    return (cursor?.value as Backup | undefined) ?? undefined
  }

  async #tx(
    name: 'local' | 'session' | 'backups',
    mode: IDBTransactionMode
  ): Promise<IDBObjectStore> {
    return (await this.#db.get()).transaction(name, mode).objectStore(name)
  }
}

/** back to before any file was picked, as Unlink File does: only settings. */
export function forgetLink(vals: Readonly<StoredValues>): StoredValues {
  return Object.fromEntries(
    storedKeys
      .filter(key => storedKinds[key] === 'Setting')
      .map(key => [key, vals[key]])
  )
}

/**
 * a file just picked: nothing known about the last one holds. its pause would
 * keep browser changes from ever reaching this one, its text is no base for this
 * one's, and Cancel on its question would unlink this one. the prompt window
 * stays, for this one's question.
 */
export function pickFile(
  vals: Readonly<StoredValues>,
  handle: FileSystemFileHandle | undefined
): StoredValues {
  return {
    ...forgetLink(vals),
    handle,
    pick: (vals.pick ?? 0) + 1,
    promptWinID: vals.promptWinID,
    firstApplyPending: true
  }
}

/** the keys whose value next replaces, not one it kept from prev. */
export function readChangedKeys(
  prev: Readonly<StoredValues>,
  next: Readonly<StoredValues>
): (keyof StoredValues)[] {
  return storedKeys.filter(key => key !== 'picked' && prev[key] !== next[key])
}

export function storeName(key: keyof StoredValues): 'local' | 'session' {
  return storedKinds[key] === 'Session' ? 'session' : 'local'
}

/**
 * which backups to delete once the last of ids is added: fewer are kept the
 * older they get. ages count from the last, not the clock, so setting the clock
 * back deletes nothing more. an ID counted from 1 reads as 1970, so it goes
 * once it isn't among the newest.
 * @arg ids Every backup's, ascending.
 */
export function idsToPrune(ids: readonly number[]): number[] {
  const now = ids.at(-1) ?? 0
  const older = ids.slice(0, -maxNewestBackups)
  // local hours and days. each can start partway through one, so there can be
  // one more than fits.
  const hourly = firstOfEach(
    older.filter(id => now - id <= dayMillis),
    id => new Date(id).setMinutes(0, 0, 0)
  ).slice(-maxHourlyBackups)
  const daily = firstOfEach(
    older.filter(
      id => now - id > dayMillis && now - id <= maxBackupDays * dayMillis
    ),
    id => new Date(id).setHours(0, 0, 0, 0)
  ).slice(-maxDailyBackups)
  const kept = new Set([...hourly, ...daily])
  return older.filter(id => !kept.has(id))
}

/** the part of `IDBTransaction` a write waits on, so tests can fake it. */
export type Committing = {
  addEventListener(
    type: 'complete' | 'error' | 'abort',
    listener: () => void
  ): void
  error: DOMException | null
}

/**
 * a transaction's commit. a write of several requests is saved only once the
 * transaction completes, not when any one request succeeds; an error or an
 * abort, eg over quota, rejects.
 */
export function committed(tx: Readonly<Committing>): Promise<void> {
  return new Promise((resolve, reject) => {
    const fail = (): void => reject(tx.error ?? Error('IndexedDB write failed'))
    tx.addEventListener('complete', () => resolve())
    tx.addEventListener('error', fail)
    tx.addEventListener('abort', fail)
  })
}

/**
 * the first ID in each period, eg an hour: what the file held before that
 * period's changes. later ones never change the pick.
 */
function firstOfEach(
  ids: readonly number[],
  startOf: (id: number) => number
): number[] {
  return ids.filter((id, i) => !i || startOf(id) !== startOf(ids[i - 1]!))
}

/** IndexedDB requests are untyped, so the caller names the result. */
function done<T>(req: IDBRequest): Promise<T> {
  return new Promise((resolve, reject) => {
    req.addEventListener('success', () => resolve(req.result as T))
    req.addEventListener('error', () =>
      reject(req.error ?? Error('IndexedDB request failed'))
    )
  })
}

/**
 * a stored value, or undefined if Chromium lost it: it keeps each over 64 KiB in
 * a file of its own, which can go missing. any other error may pass, so it
 * rejects.
 */
function read<T>(req: IDBRequest, onLost?: () => void): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    req.addEventListener('success', () => resolve(req.result as T))
    req.addEventListener('error', ev => {
      if (req.error?.name !== 'NotReadableError')
        return reject(req.error ?? Error('IndexedDB request failed'))
      ev.preventDefault() // or the transaction aborts before its other reads.
      onLost?.()
      resolve(undefined)
    })
  })
}

/** what `Connection` needs of a database. */
export type Closable = {
  addEventListener(type: 'close' | 'versionchange', listener: () => void): void
  close(): void
}

/**
 * a database connection, opened on first use and again after it closes:
 * the browser closes it when the extension's data is cleared, and it's
 * closed here when another page or worker upgrades or deletes the database.
 * otherwise every later call throws until the worker stops.
 */
export class Connection<DB extends Closable> {
  readonly #open: () => Promise<DB>
  #db: Promise<DB> | undefined

  constructor(open: () => Promise<DB>) {
    this.#open = open
  }

  async get(): Promise<DB> {
    this.#db ??= this.#connect()
    return await this.#db
  }

  async #connect(): Promise<DB> {
    let db: DB
    try {
      db = await this.#open()
    } catch (err) {
      // a failed open is tried again on the next call.
      this.#db = undefined
      throw err
    }
    const opened = this.#db
    const drop = (): void => {
      if (this.#db === opened) this.#db = undefined
    }
    db.addEventListener('close', drop)
    db.addEventListener('versionchange', () => {
      db.close()
      drop()
    })
    return db
  }
}
