/** what started a change to the browser or the saved backups. */
export type ChangeOrigin =
  /**
   * the user editing the file: asks only past the thresholds they turned on,
   * or if closing tabs for a file left blank.
   */
  | 'Edit'
  /** the first change after Open File…, a button: always asks. */
  | 'FirstApply'
  /** a backup's Restore, a button: always asks. */
  | 'Restore'
  /** Clear Backups…, a button: always asks, since it can't be undone. */
  | 'ClearBackups'
  /**
   * Read File…, in manual sync: always asks, even when nothing would change.
   */
  | 'Read'
  /**
   * Write File…, in manual sync: always asks, showing the file's lines it adds
   * and drops.
   */
  | 'Write'
  /**
   * turning off manual sync: the file wins, so it asks when the browser
   * would change.
   */
  | 'EndManualSync'

/** every origin, so a test can pin each one's policy. */
export const changeOrigins: readonly ChangeOrigin[] = [
  'Edit',
  'FirstApply',
  'Restore',
  'ClearBackups',
  'Read',
  'Write',
  'EndManualSync'
]

/**
 * a file edit closing or opening more tabs than this asks, unless the don't-ask
 * setting is on.
 */
const bigEditTabs: number = 10

export type ChangeSize = {
  closing: {tabs: number; wins: number}
  opening: {tabs: number; wins: number}
  /** every op the change makes, moves and regroups included. */
  ops: number
  /** whether the file it came from is empty or only whitespace. */
  isFileBlank: boolean
}

export type AskSettings = {dontAskBigApplies: boolean}

/**
 * the one policy for asking first: the don't-ask setting covers only the
 * user's own file edits; a change a button started always asks, whatever its
 * size or the setting, since the user can't see it coming in their editor.
 * FirstApply and EndManualSync ask only when there's something to do: a file
 * matching the browser just links. Restore, Read, and Write ask even then:
 * a rollback, or a manual sync, is deliberate, and its answer is the sync.
 * an edit that leaves the file blank asks before closing any tab, whatever the
 * setting, since a failed save looks the same as deleting every line.
 */
export function asksFirst(
  origin: ChangeOrigin,
  size: Readonly<ChangeSize>,
  settings: Readonly<AskSettings>
): boolean {
  switch (origin) {
    case 'Restore':
    case 'ClearBackups':
    case 'Read':
    case 'Write':
      return true
    case 'FirstApply':
    case 'EndManualSync':
      return size.ops > 0
    case 'Edit':
      return (
        (size.isFileBlank && size.closing.tabs > 0) ||
        (!settings.dontAskBigApplies &&
          (isBig(size.closing) || isBig(size.opening)))
      )
  }
}

function isBig(change: {
  readonly tabs: number
  readonly wins: number
}): boolean {
  return change.tabs > bigEditTabs || change.wins > 0
}
