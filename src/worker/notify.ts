import type {Status} from './store.ts'

/**
 * the toolbar badge: the count of problems, parse errors and failed ops alike.
 */
export function badgeText(status: Readonly<Status>): string {
  return status.problems.length ? String(status.problems.length) : ''
}

/** what to do with the status notification after a sync reports. */
export type Notification =
  {type: 'Show'; title: string; msg: string} | {type: 'Clear'} | {type: 'Keep'}

/**
 * a changed status with problems shows them; one without clears the last
 * notification, so a fixed error doesn't linger in the system tray.
 */
export function notification(
  status: Readonly<Status>,
  changed: boolean
): Notification {
  if (!changed) return {type: 'Keep'}
  const problems = status.problems
  if (!problems.length) return {type: 'Clear'}
  const noun = problems.length === 1 ? 'error' : 'errors'
  const count = `${problems.length} ${noun}`
  const [first] = problems
  const msg =
    first?.type === 'Parse'
      ? `${count}, first at line ${first.line}.`
      : `${count} syncing.`
  return {type: 'Show', title: status.filename ?? 'Linear Tabs', msg}
}
