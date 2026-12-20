import type {Status} from './store.ts'

/**
 * the toolbar badge: the count of problems, parse errors and failed ops alike.
 */
export function badgeText(stat: Readonly<Status>): string {
  return stat.problems.length ? String(stat.problems.length) : ''
}

/** what to do with the status notification after a sync reports. */
export type Notification =
  {type: 'Show'; title: string; msg: string} | {type: 'Clear'} | {type: 'Keep'}

/**
 * a changed status with problems shows them; one without clears the last
 * notification, so a fixed error doesn't linger in the system tray.
 */
export function notification(
  stat: Readonly<Status>,
  changed: boolean
): Notification {
  if (!changed) return {type: 'Keep'}
  const problems = stat.problems
  if (!problems.length) return {type: 'Clear'}
  const noun = problems.length === 1 ? 'error' : 'errors'
  const count = `${problems.length} ${noun}`
  const [first] = problems
  const msg =
    first?.type === 'Parse'
      ? `${count}, first at line ${first.line}.`
      : `${count} syncing.`
  return {type: 'Show', title: stat.filename ?? 'Linear Tabs', msg}
}
