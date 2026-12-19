import type {ListLine} from '../core/listing.ts'
import type {Comment, Line} from '../core/model.ts'

/** what the options page shows about the last sync (readme: Use). */
export type Problem =
  | {
      type: 'Parse'
      line: number
      code: string
      msg: string
      text: string
    }
  /** a failed op or an unexpected error. */
  | {type: 'Failure'; msg: string}

export type Status = {
  fileName: string | undefined
  lastSyncAt: number | undefined
  problems: Problem[]
}

/** what identifies a version of the file without reading it. */
export type Stamp = {
  lastModified: number
  size: number
  hash: string
}

export type Backup = {
  id: number
  savedAt: number
  fileName: string
  text: string
}

/** kept across browser restarts. */
export type LocalValues = {
  handle: FileSystemFileHandle
  stamp: Stamp
  /**
   * the options page's don't ask before large closes (readme: Safety); off
   * unless true.
   */
  dontAskLargeCloses: boolean
  /**
   * the options page's don't ask before large opens (readme: Safety); off
   * unless true.
   */
  dontAskLargeOpens: boolean
  /**
   * a file was just loaded, so its first change to the browser asks (readme:
   * Safety).
   */
  firstApplyPending: boolean
  /** the options page's Disable backups (readme: Safety); off unless true. */
  disableBackups: boolean
  /**
   * the options page's sync only by Read File… and Write File… (readme: Syncing
   * by Hand); off unless true.
   */
  syncByHand: boolean
  status: Status
  /**
   * the file version whose confirmation the user approved, kept across a
   * reload.
   */
  approvedHash: string
}

/** valid for one browser session, since tab IDs are; cleared at startup. */
export type SessionValues = {
  /** a sync was running; set across a worker restart. */
  syncing: boolean
  applying: boolean
  dirty: boolean
  /** first non-title browser change since the last write. */
  changedAt: number
  lastEventAt: number
  lastWriteAt: number
  /** a parse error pauses syncing until the file changes. */
  paused: boolean
  /** the large edit waiting on the prompt page. */
  pendingConfirm: Confirmation
  commentsByTabID: ReadonlyMap<number, Comment[]>
  gapsByWinID: ReadonlyMap<number, Line[]>
}

/** tabs and windows a file edit would close or open, as counts and a list. */
export type Change = {tabs: number; wins: number}

/**
 * changes to the browser beyond opens and closes, listed under Also: a first
 * apply's or a Read's.
 */
export type FirstApply = {
  fileName: string
  moves: number
  pins: number
  groups: number
}

/**
 * what asked (core/ask.ts): a file edit or the first apply after Open
 * File…, whose Cancel unsyncs the file, named for the intro, or a backup's
 * Restore, whose Cancel changes nothing (readme: Safety).
 */
export type ConfirmOrigin =
  | {type: 'Edit' | 'FirstApply'; fileName: string}
  | {
      type: 'Restore'
      backupID: number
      savedAt: number
      fileName: string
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
   * syncing by hand: Read File… makes the browser match the file, and turning
   * the setting off does too before sync runs on its own again. Cancel changes
   * nothing and keeps the file linked.
   */
  | {type: 'Read' | 'EndByHand'; fileName: string}
  /**
   * Write File… writes the browser to the file; its lines are the file's text
   * diff. Cancel changes nothing.
   */
  | {
      type: 'Write'
      fileName: string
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
  /** when the file was just loaded, which lists every change. */
  firstApply: FirstApply | undefined
  origin: ConfirmOrigin
}

/** most backups kept; the oldest is dropped first. */
export const maxBackups: number = 50
const dbName: string = 'linear-tabs'
const dbVersion: number = 2

/** the part of `IDBDatabase` an upgrade uses, so tests can fake it. */
export type UpgradingDB = {
  objectStoreNames: {contains(name: string): boolean}
  createObjectStore(
    name: string,
    opts?: {keyPath: string; autoIncrement: boolean}
  ): unknown
  deleteObjectStore(name: string): void
}

/**
 * creates the stores a new database lacks. version 2 renamed a backup's key
 * from `backupID` to `id`, so an older backups store is recreated, dropping its
 * backups rather than migrating them.
 */
export function upgradeDB(db: UpgradingDB, oldVersion: number): void {
  if (!db.objectStoreNames.contains('local')) db.createObjectStore('local')
  if (!db.objectStoreNames.contains('session')) db.createObjectStore('session')
  if (oldVersion < 2) {
    if (db.objectStoreNames.contains('backups')) db.deleteObjectStore('backups')
    db.createObjectStore('backups', {keyPath: 'id', autoIncrement: true})
  }
}

/** IndexedDB, shared by the worker and the extension's pages. */
export class Store {
  readonly #db: Promise<IDBDatabase>

  constructor(db: Promise<IDBDatabase>) {
    this.#db = db
  }

  /** opens without waiting, so the worker can register listeners first. */
  static open(): Store {
    const req = indexedDB.open(dbName, dbVersion)
    req.addEventListener('upgradeneeded', ev =>
      upgradeDB(req.result, ev.oldVersion)
    )
    return new Store(done(req))
  }

  async getLocal<K extends keyof LocalValues>(
    key: K
  ): Promise<LocalValues[K] | undefined> {
    return await done((await this.#tx('local', 'readonly')).get(key))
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

  async getSession<K extends keyof SessionValues>(
    key: K
  ): Promise<SessionValues[K] | undefined> {
    return await done((await this.#tx('session', 'readonly')).get(key))
  }

  async setSession<K extends keyof SessionValues>(
    key: K,
    val: SessionValues[K] | undefined
  ): Promise<void> {
    const store = await this.#tx('session', 'readwrite')
    if (val === undefined) await done(store.delete(key))
    else await done(store.put(val, key))
  }

  async clearSession(): Promise<void> {
    await done((await this.#tx('session', 'readwrite')).clear())
  }

  async addBackup(fileName: string, text: string): Promise<void> {
    const store = await this.#tx('backups', 'readwrite')
    store.add({savedAt: Date.now(), fileName, text})
    const keys = await done<IDBValidKey[]>(store.getAllKeys())
    for (const key of keysToPrune(keys)) store.delete(key)
    await new Promise<void>((resolve, reject) => {
      store.transaction.addEventListener('complete', () => resolve())
      store.transaction.addEventListener('error', () =>
        reject(store.transaction.error ?? Error('IndexedDB write failed'))
      )
    })
  }

  /** deletes every backup, eg when backups are disabled. */
  async clearBackups(): Promise<void> {
    await done((await this.#tx('backups', 'readwrite')).clear())
  }

  /** newest first. */
  async queryBackups(): Promise<Backup[]> {
    const backups: Backup[] = await done(
      (await this.#tx('backups', 'readonly')).getAll()
    )
    return backups.reverse()
  }

  /** the latest backup, without reading the others. */
  async newestBackup(): Promise<Backup | undefined> {
    const cursor = await done<IDBCursorWithValue | null>(
      (await this.#tx('backups', 'readonly')).openCursor(null, 'prev')
    )
    return (cursor?.value as Backup | undefined) ?? undefined
  }

  async getBackup(backupID: number): Promise<Backup | undefined> {
    return await done((await this.#tx('backups', 'readonly')).get(backupID))
  }

  async #tx(
    name: 'local' | 'session' | 'backups',
    mode: IDBTransactionMode
  ): Promise<IDBObjectStore> {
    return (await this.#db).transaction(name, mode).objectStore(name)
  }
}

/**
 * the oldest backups' keys past the newest maxBackups, in key order, oldest
 * first.
 */
export function keysToPrune<T>(keys: readonly T[]): T[] {
  return keys.slice(0, Math.max(0, keys.length - maxBackups))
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
