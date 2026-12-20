import type {Status} from './store.ts'

/** messages between the extension's pages and its worker. */
export type Msg =
  /** the options page stored a new file handle. */
  | {type: 'Picked'}
  /** Open File… regained access to the stored file. */
  | {type: 'Regranted'}
  /** a backup's Restore…, which asks first. */
  | {type: 'Restore'; backupID: number}
  /** Clear Backups…, which asks in the prompt window first. */
  | {type: 'ClearBackups'}
  /**
   * syncing by hand: Read File… and Write File…, which ask first (readme:
   * Syncing by Hand).
   */
  | {type: 'Read'}
  | {type: 'Write'}
  /**
   * the Manual syncs only setting unchecked: asks before sync runs on its own
   * again.
   */
  | {type: 'EndByHand'}
  | {
      type: 'ConfirmAnswer'
      hash: string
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
