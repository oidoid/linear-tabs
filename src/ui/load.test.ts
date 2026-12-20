import {expect, test} from 'bun:test'

/** a file under public/ or src/ui/, as text. */
async function read(path: string): Promise<string> {
  return await Bun.file(new URL(path, import.meta.url)).text()
}

/** a CSS rule's declarations, by its exact selector. */
function rule(css: string, selector: string): string {
  const escaped = selector.replaceAll(/[[\]]/g, '\\$&')
  return new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? ''
}

test(
  'load: each page stays unpainted until its script first renders, so it ' +
    'paints at its final layout with no shift',
  async () => {
    const css = await read('../../public/pages.css')
    const hidden = rule(css, 'body[data-loading]')
    // laid out but unpainted; display: none would lay out again on reveal.
    expect(hidden).toMatch(/visibility:\s*hidden/)
    expect(hidden).not.toMatch(/display/)
    for (const [html, script] of [
      ['../../public/opts.html', './opts/opts.ts'],
      ['../../public/prompt.html', './prompt/prompt.ts']
    ] as const) {
      expect(await read(html), html).toMatch(/<body\b[^>]*\sdata-loading[\s>]/)
      // revealed even if the render throws, so a failure can't leave it blank.
      expect(await read(script), script).toMatch(
        /\} finally \{\s*(?:\/\/[^\n]*\n\s*)*document\.body\.removeAttribute\('data-loading'\)/
      )
    }
  }
)

test(
  'load: the options page always keeps room for a scrollbar, so a page ' +
    'growing past the window never shifts sideways',
  async () => {
    expect(rule(await read('../../public/opts.css'), 'html')).toMatch(
      /scrollbar-gutter:\s*stable/
    )
  }
)
