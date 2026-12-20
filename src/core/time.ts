const weekdays: readonly string[] = [
  'Sun',
  'Mon',
  'Tue',
  'Wed',
  'Thu',
  'Fri',
  'Sat'
]

/**
 * the one time format, in local time: "2026-12-17 Thu 3:30p", "2026-12-07
 * Mon 9a", "12:05a". built by hand, not by Intl, so no locale changes it.
 */
export function formatTime(millis: number): string {
  const date = new Date(millis)
  const day = [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0')
  ].join('-')
  const hours = date.getHours()
  const minutes = date.getMinutes()
  const clock = `${hours % 12 || 12}${minutes ? `:${String(minutes).padStart(2, '0')}` : ''}${hours < 12 ? 'a' : 'p'}`
  return `${day} ${weekdays[date.getDay()]} ${clock}`
}
