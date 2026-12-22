import type {Status} from './store.ts'

/** messages between the extension's pages and its worker. */
export type Msg =
  /** the options page stored a new file handle. */
  | {type: 'Picked'}
  /** Open File… picked the linked file again, regaining access. */
  | {type: 'Regranted'}
  /** Unlink File, which forgets the file without asking. */
  | {type: 'Unlink'}
  /** a backup's Restore…, which asks first. */
  | {type: 'Restore'; backupID: number}
  /** Clear Backups…, which asks in the prompt window first. */
  | {type: 'ClearBackups'}
  /**
   * in manual sync: Read File… and Write File…, which ask first (readme:
   * Manual Sync).
   */
  | {type: 'Read'}
  | {type: 'Write'}
  /**
   * the Manual syncs only setting unchecked: asks before sync runs on its own
   * again.
   */
  | {type: 'EndManualSync'}
  /** Show Question, on the dialog blocking the options page. */
  | {type: 'ShowQuestion'}
  | {
      type: 'ConfirmAnswer'
      /**
       * the question answered, as `confirmScope()` keys it, so an answer to
       * one since changed, eg closing another tab, is ignored.
       */
      key: string
      ok: boolean
    }
  /** from the worker, after every sync. */
  | {type: 'Status'; status: Status}

export async function sendMsg(msg: Readonly<Msg>): Promise<void> {
  try {
    await browser.runtime.sendMessage(msg)
  } catch {
    // no page is open to receive it.
  }
}

/** narrows a message from `runtime.onMessage`, which is untyped. */
export function isMsg(val: unknown): val is Msg {
  return (
    typeof val === 'object' &&
    val != null &&
    'type' in val &&
    typeof val.type === 'string'
  )
}
