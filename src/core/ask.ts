/**
 * what started a change to the browser or the saved backups (readme: Safety).
 */
export type ChangeOrigin =
  /**
   * the user editing the file: asks only past the thresholds they turned on.
   */
  | 'Edit'
  /** the first change after Open File…, a button: always asks. */
  | 'FirstApply'
  /** a backup's Restore, a button: always asks. */
  | 'Restore'
  /** Clear Backups…, a button: always asks, since it can't be undone. */
  | 'ClearBackups'
  /**
   * Read File…, syncing by hand: always asks, even when nothing would change.
   */
  | 'Read'
  /**
   * Write File…, syncing by hand: always asks, showing the file's lines it adds
   * and drops.
   */
  | 'Write'
  /**
   * turning off syncing by hand: the file wins, so it asks when the browser
   * would change.
   */
  | 'EndByHand'

/** every origin, so a test can pin each one's policy. */
export const changeOrigins: readonly ChangeOrigin[] = [
  'Edit',
  'FirstApply',
  'Restore',
  'ClearBackups',
  'Read',
  'Write',
  'EndByHand'
]

/**
 * a file edit closing or opening more tabs than this asks, unless its don't-ask
 * setting is on.
 */
const largeEditTabs: number = 10

export type ChangeSize = {
  closing: {tabs: number; wins: number}
  opening: {tabs: number; wins: number}
  /** every op the change makes, moves and regroups included. */
  ops: number
}

export type AskSettings = {
  dontAskLargeCloses: boolean
  dontAskLargeOpens: boolean
}

/**
 * the one policy for asking first: the don't-ask settings cover only the
 * user's own file edits; a change a button started always asks, whatever its
 * size or the settings, since the user can't see it coming in their editor.
 * FirstApply and EndByHand ask only when there's something to do: a file
 * matching the browser just links. Restore, Read, and Write ask even then:
 * a rollback, or a sync by hand, is deliberate, and its answer is the sync.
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
    case 'EndByHand':
      return size.ops > 0
    case 'Edit':
      return (
        (!settings.dontAskLargeCloses && isLarge(size.closing)) ||
        (!settings.dontAskLargeOpens && isLarge(size.opening))
      )
  }
}

function isLarge(change: Readonly<{tabs: number; wins: number}>): boolean {
  return change.tabs > largeEditTabs || change.wins > 0
}
