import {ctxLines} from '../../core/listing.ts'
import type {DiffLine} from '../../core/text-diff.ts'
import {collapseDiff, diffLines, lineEndingsNote} from '../../core/text-diff.ts'

/**
 * a backup's Diff: how its text differs from the backup before it, collapsed
 * like the confirm's diff; [] when the texts match, one note when only their
 * line endings differ, and undefined for the oldest, which has nothing to
 * compare with. backups are newest first.
 */
export function backupDiffLines(
  backups: readonly {readonly text: string}[],
  i: number
): DiffLine[] | undefined {
  const prev = backups[i + 1]
  if (!prev) return
  const lines = diffLines(prev.text, backups[i]!.text)
  if (lines.every(line => line.mark === ' '))
    return prev.text === backups[i]!.text ? [] : [lineEndingsNote]
  return collapseDiff(lines, ctxLines)
}
