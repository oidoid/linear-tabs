/**
 * a `.tabs` text in short, for a test about which tab is where rather than how
 * a line is written: `a G:b | pin:c :d` is a tab and one in group G, then a
 * second window's pinned tab and one in an unnamed group. each tab is
 * `https://<name>/`, titled its name in capitals.
 */
export function strip(strings: TemplateStringsArray): string {
  return (
    strings
      .join('')
      .split(' | ')
      .map(win => winText(win.split(' ')))
      .join('\n')
      // an unnamed group that starts the file has no blank line above it.
      .replace(/^\n/, '')
  )
}

function winText(items: readonly string[]): string {
  let text = ''
  let last: string | undefined
  for (const item of items) {
    const [name = '', group] = item.split(':').toReversed()
    if (group != null && group !== last) text += `${group}\n`
    last = group
    text += `${group == null ? '' : '  '}https://${name}/ ${name.toUpperCase()}\n`
  }
  return text
}
