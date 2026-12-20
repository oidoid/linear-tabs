import {expect, test} from 'bun:test'

/** a page's script and HTML, as built into public/. */
const pages: readonly {script: string; html: string}[] = [
  {script: 'opts/opts.ts', html: 'opts.html'},
  {script: 'prompt/prompt.ts', html: 'prompt.html'}
]

/**
 * element IDs a script looks up: byID('x'), getElementById('x'), and '#x'
 * selectors.
 */
function lookedUpIDs(script: string): string[] {
  const ids = new Set<string>()
  for (const [, id] of script.matchAll(
    /(?:byID(?:<[^>]*>)?|getElementById)\(\s*'([\w-]+)'/g
  ))
    ids.add(id!)
  for (const [, selector] of script.matchAll(
    /querySelector(?:All)?\(\s*'([^']*)'/g
  ))
    for (const [, id] of selector!.matchAll(/#([\w-]+)/g)) ids.add(id!)
  return [...ids].sort()
}

/** IDs the HTML declares. */
function declaredIDs(html: string): Set<string> {
  return new Set([...html.matchAll(/\bid="([\w-]+)"/g)].map(([, id]) => id!))
}

for (const page of pages)
  test(
    `ids: every element ${page.script} ` + `looks up is in ${page.html}`,
    async () => {
      const script = await Bun.file(
        new URL(page.script, import.meta.url)
      ).text()
      const html = await Bun.file(
        new URL(`../../public/${page.html}`, import.meta.url)
      ).text()
      const ids = lookedUpIDs(script)
      expect(ids.length).toBeGreaterThan(0)
      const declared = declaredIDs(html)
      expect(ids.filter(id => !declared.has(id))).toStrictEqual([])
    }
  )

test('ids: a renamed element is caught', () => {
  const ids = lookedUpIDs(`byID('no-problems'); byID<HTMLInputElement>('x')`)
  const declared = declaredIDs('<p id="no-errors"></p><input id="x">')
  expect(ids.filter(id => !declared.has(id))).toStrictEqual(['no-problems'])
})
