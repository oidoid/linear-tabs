import {expect, test} from 'bun:test'
import {fileButtonIDs, fileURLsTips, formatFileButtons} from '../format.ts'

const options: string = await Bun.file(
  new URL('../../../public/opts.html', import.meta.url)
).text()

/** Chromium's Canvas, the page's background. */
const canvas: {readonly [scheme in 'Light' | 'Dark']: string} = {
  Light: '#ffffff',
  Dark: '#121212'
}

/** every page stylesheet, shared first, as the pages load them. */
async function readCSS(): Promise<string> {
  const texts = await Promise.all(
    ['pages.css', 'opts.css', 'prompt.css'].map(
      async name =>
        await Bun.file(
          new URL(`../../../public/${name}`, import.meta.url)
        ).text()
    )
  )
  return texts.join('\n')
}

test(
  'options: the errors section is headed ' + 'Errors and is an unordered list',
  () => {
    expect(options).toMatch(
      /<h2>Errors<\/h2>\s*<p id="no-errors">None\.<\/p>\s*<ol id="errors"><\/ol>/
    )
    expect(options).not.toInclude('Problems')
    expect(options).not.toInclude('<ul')
  }
)

test("options: the don't-ask checkbox is unchecked by default", () => {
  // its wording and detail are pinned with the other settings.
  const input = /<input\s+id="dont-ask-big-applies"[^>]*>/.exec(options)?.[0]
  expect(input).toInclude('type="checkbox"')
  expect(input).not.toMatch(/\bchecked\b/)
})

test(
  'options: the file buttons are rows of a button and its tip, all always ' +
    "shown, and View File's text after the list",
  async () => {
    // the Manual syncs only checkbox's wording is pinned with the other
    // settings.
    const text = options.replaceAll(/\s+/g, ' ').replaceAll(/> </g, '><')
    const list =
      /<div class="file-buttons">(.*?)<\/div><pre id="file-text" hidden><\/pre>/.exec(
        text
      )?.[1]
    expect(
      [
        ...(list ?? '').matchAll(/<(button|span|div)\b[^>]*?id="([\w-]+)"/g)
      ].map(([, tag, id]) => `${tag} ${id}`)
    ).toStrictEqual([
      'button open',
      'span open-tip',
      'button create',
      'span create-tip',
      'button view',
      'span view-tip',
      'button read',
      'span read-tip',
      'button write',
      'span write-tip',
      'button unlink',
      'span unlink-tip'
    ])
    // nothing in the list is hidden: Read File… and Write File… show disabled.
    expect(list).not.toMatch(/\bhidden\b/)
    const css = await readCSS()
    expect(css).toMatch(
      /\.file-buttons\s*\{[^}]*display:\s*grid;[^}]*grid-template-columns:\s*max-content 1fr;/
    )
    expect(css).not.toInclude('#manual-sync-actions')
  }
)

test(
  'options: Open Extension Details, its mark, and its tip end the File ' +
    "section, after View File's text, with the sponsor line's gap above",
  async () => {
    const text = options.replaceAll(/\s+/g, ' ').replaceAll(/> </g, '><')
    const row =
      /<pre id="file-text" hidden><\/pre><p class="file-urls">(.*?)<\/p><\/section><p class="sponsor">/.exec(
        text
      )?.[1]
    expect(
      [...(row ?? '').matchAll(/<(button|span)\b[^>]*?id="([\w-]+)"/g)].map(
        ([, tag, id]) => `${tag} ${id}`
      )
    ).toStrictEqual([
      'button extension-details',
      'span file-urls',
      'span file-urls-tip'
    ])
    expect(await readCSS()).toMatch(
      /\.file-urls,\s*\.sponsor\s*\{\s*margin-top:\s*2lh;\s*\}/
    )
  }
)

test(
  'options: the static tips and disabled buttons match the no-file state ' +
    'the page renders, in plain text',
  () => {
    const buttons = formatFileButtons(undefined, false, false)
    const text = options
      .replaceAll(/\s+/g, ' ')
      .replaceAll(/\s*>\s*/g, '>')
      .replaceAll(/\s*<\//g, '</')
    for (const id of fileButtonIDs)
      expect(text).toInclude(
        `<span id="${id}-tip" class="tip">${buttons[id].tip}</span>`
      )
    expect(text).toInclude(
      `<span id="file-urls-tip" class="tip">${fileURLsTips.On}</span>`
    )
    // disabled in the HTML too, so nothing clicks before the first render.
    for (const id of fileButtonIDs) {
      const tag = new RegExp(`<button\\b[^>]*\\bid="${id}"[^>]*>`).exec(
        text
      )?.[0]
      expect(tag, id).toBeDefined()
      expect(/\sdisabled[\s>]/.test(tag!), id).toBe(buttons[id].disabled)
    }
    // no part of a tip is bold.
    const list = /<div class="file-buttons">([\s\S]*?)<pre id="file-text"/.exec(
      options
    )?.[1]
    expect(list).not.toInclude('<strong')
  }
)

test('options: no file button has both a visible tip and a hover title', () => {
  const list = /<div class="file-buttons">([\s\S]*?)<pre id="file-text"/.exec(
    options
  )?.[1]
  expect(list).toInclude('class="tip"')
  expect(list).not.toMatch(/\btitle=/)
  // nor does the page set one when it renders them.
  expect(
    Object.keys(formatFileButtons('linear.tabs', true, true).open)
  ).not.toContain('title')
})

test(
  'options: Clear Backups… sits above ' + 'the backups table, at its left edge',
  async () => {
    const backups = options.slice(options.indexOf('<h2>Backups</h2>'))
    expect(backups.indexOf('id="clear-backups"')).toBeLessThan(
      backups.indexOf('<table id="backups-table"')
    )
    expect(backups.replaceAll(/\s+/g, ' ')).toInclude(
      '<p class="actions start"> <button id="clear-backups">Clear ' +
        'Backups…</button> </p> <table id="backups-table" hidden>'
    )
    const css = await readCSS()
    expect(css).toMatch(
      /\.actions\.start\s*\{[^}]*justify-content:\s*flex-start/
    )
  }
)

test(
  'options: every setting is off by ' +
    'default, so no checkbox starts checked',
  () => {
    expect(options).toInclude('type="checkbox"')
    expect(options).not.toMatch(/<input\b[^>]*\bchecked\b/)
  }
)

test('options: user-facing text says "a window", not "a whole window"', () => {
  expect(options.replaceAll(/\s+/g, ' ')).not.toMatch(/whole (new )?window/i)
})

test('options: the errors list is an ol with no visible markers', async () => {
  expect(options).toMatch(/<ol id="errors"><\/ol>/)
  const css = await readCSS()
  const rule = /#errors\s*\{([^}]*)\}/.exec(css)?.[1] ?? ''
  expect(rule).toMatch(/list-style:\s*none/)
})

/** each button-like label on a page, in order. */
async function labels(page: string): Promise<string[]> {
  const html = await Bun.file(
    new URL(`../../../public/${page}`, import.meta.url)
  ).text()
  return [...html.matchAll(/<(button|summary)\b[^>]*>([^<]*)<\/\1>/g)].map(
    match => match[2]!.replaceAll(/\s+/g, ' ').trim()
  )
}

test(
  'options: buttons are Title Case, ' + 'with … when a further step follows',
  async () => {
    expect(await labels('opts.html')).toStrictEqual([
      'Open File…',
      'Create File…',
      'View File',
      'Read File…',
      'Write File…',
      'Unlink File',
      'Open Extension Details',
      'Clear Backups…',
      'Show Question'
    ])
    expect(await labels('prompt.html')).toStrictEqual(['Cancel', 'Apply'])
  }
)

test(
  'options: View File is a toggle button, disabled until rendered, for a ' +
    'text box after the list',
  () => {
    expect(options.replaceAll(/\s+/g, ' ')).toMatch(
      /<button id="view" class="toggle" aria-expanded="false" aria-controls="file-text" aria-describedby="view-tip" disabled >\s*View File\s*<\/button>/
    )
    expect(options).toInclude('<pre id="file-text" hidden></pre>')
  }
)

// the hand cursor is checked under "clickable things show the hand".
test(
  "options: buttons aren't selectable, " + 'but diff lines and text boxes are',
  async () => {
    const css = await readCSS()
    const rule = (selector: string): string =>
      new RegExp(`(?:^|\\n)${selector}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? ''
    expect(rule('button')).toMatch(/user-select:\s*none/)
    // a clickable diff line stays selectable, for copying.
    expect(css).not.toMatch(/\.line[^{]*\{[^}]*user-select/)
    // the text boxes show the I-beam, and nothing turns their selection off.
    expect(rule('pre,\\s*\\.list')).toMatch(/cursor:\s*text/)
    expect(css.match(/user-select:\s*none/g)).toHaveLength(1)
  }
)

test(
  'options: buttons whose effect ' + 'is not obvious say it on hover',
  async () => {
    const html =
      (await Bun.file(
        new URL('../../../public/opts.html', import.meta.url)
      ).text()) +
      (await Bun.file(
        new URL('../../../public/prompt.html', import.meta.url)
      ).text())
    for (const id of ['open', 'create', 'clear-backups', 'yes', 'cancel'])
      expect(html).toInclude(`<button id="${id}"`)
    const options = await Bun.file(new URL('opts.ts', import.meta.url)).text()
    expect(options).toInclude('formatRestoreButton(')
    const rows = await Bun.file(
      new URL('backup-rows.ts', import.meta.url)
    ).text()
    for (const key of ['backupView', 'backupHide'])
      expect(rows).toInclude(`buttonTitles.${key}`)
  }
)

test('options: headings are in Title Case', async () => {
  const html = await Bun.file(
    new URL('../../../public/opts.html', import.meta.url)
  ).text()
  expect(html).toInclude('<h2><code>.tabs</code> File</h2>')
  for (const [, heading] of html.matchAll(/<h[1-3][^>]*>([^<]*)<\/h[1-3]>/g))
    for (const word of heading!.trim().split(/\s+/).filter(Boolean))
      expect(word[0]).toBe(word[0]!.toUpperCase())
})

test(
  'options: each setting toggles from anywhere in its label, detail ' +
    'included, is named by its short name with the detail as its ' +
    'description, and has no hover title',
  () => {
    const settings = /<h2>Settings<\/h2>([\s\S]*?)<\/section>/.exec(
      options
    )![1]!
    const labels = [
      ...settings.matchAll(/<label\b([^>]*)>([\s\S]*?)<\/label\s*>/g)
    ]
    expect(
      labels.map(([, attrs, body]) => {
        // a wrapping label, so a click on its text or detail toggles the box.
        const input = /<input\b[^>]*\btype="checkbox"[^>]*>/.exec(body!)![0]
        const id = /\bid="([\w-]+)"/.exec(input)?.[1]
        const clean = (html: string | undefined): string | undefined =>
          html
            ?.replaceAll(/<[^>]+>/g, '')
            .replaceAll(/\s+/g, ' ')
            .trim()
        const detail = clean(
          /<span\b[^>]*class="tip"[^>]*>([\s\S]*?)<\/span/.exec(body!)?.[1]
        )
        const text = clean(
          body!.replaceAll(
            /<span\b[^>]*class="tip"[^>]*>[\s\S]*?<\/span\s*>/g,
            ''
          )
        )
        // with a detail, the short name names the box and the detail describes
        // it, rather than both making one long name.
        const spanText = (spanID: string): string | undefined =>
          clean(
            new RegExp(`<span id="${spanID}"[^>]*>([\\s\\S]*?)<\\/span`).exec(
              body!
            )?.[1]
          )
        const labelledBy = /\baria-labelledby="([\w-]+)"/.exec(input)?.[1]
        const describedBy = /\baria-describedby="([\w-]+)"/.exec(input)?.[1]
        expect(detail).toBeTruthy() // every setting has a detail line.
        expect(labelledBy).toBe(`${id}-name`)
        expect(spanText(labelledBy!)).toBe(text)
        expect(describedBy).toBe(`${id}-detail`)
        expect(spanText(describedBy!)).toBe(detail)
        return (
          `${id}${attrs!.includes('title=') ? ' [title]' : ''}: ` +
          `${text}${detail ? ` | ${detail}` : ''}`
        )
      })
    ).toStrictEqual([
      "dont-ask-big-applies: Don't ask before a text edit opens or closes " +
        'more than 10 tabs or a window. | Only for automatic syncs. Buttons ' +
        'and blank files always ask.',
      'manual-sync-only: Manual syncs only. | Nothing syncs on its own. Read ' +
        'File… updates the browser, and Write File… updates the tabs file.',
      'disable-backups: Disable backups. | Write changes without saving ' +
        'prior state.'
    ])
  }
)

test(
  'options: clickable things show the hand: buttons, checkboxes and their ' +
    'labels, and clickable diff lines; disabled buttons do not',
  async () => {
    const css = await readCSS()
    const rule = (selector: string): string =>
      new RegExp(`(?:^|\\n)${selector}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? ''
    for (const selector of [
      'button',
      'label',
      "input\\[type='checkbox'\\]",
      "\\.line\\[role='button'\\]:hover,\\s*\\.line\\[role='button'\\]:focus-visible"
    ])
      expect(rule(selector), selector).toMatch(/cursor:\s*pointer/)
    expect(rule('button:disabled')).toMatch(/cursor:\s*default/)
  }
)

test(
  "options: a setting's label is only as wide as its text, and the " +
    'keyboard ring goes around all of it, not the box alone',
  async () => {
    const css = await readCSS()
    const rule = (selector: string): string =>
      new RegExp(`(?:^|\\n)${selector}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? ''
    // inline, so a click in the empty space to its right toggles nothing.
    expect(rule('label')).toMatch(/display:\s*inline-flex;/)
    // the ring matches the click area: box, name, and detail. :focus-visible,
    // so a mouse click shows none.
    expect(rule('label:has\\(input:focus-visible\\)')).toMatch(
      /outline:\s*2px solid var\(--primary\);/
    )
    expect(rule("input\\[type='checkbox'\\]:focus-visible")).toMatch(
      /outline:\s*none;/
    )
  }
)

test(
  'options: sections run .tabs File, Settings, Errors, then Backups; the ' +
    'checkboxes sit in Settings',
  () => {
    const sections = [
      ...options.matchAll(/<section>([\s\S]*?)<\/section>/g)
    ].map(([, body]) => body!)
    expect(
      sections.map(body =>
        /<h2>(.*?)<\/h2>/.exec(body)![1]!.replaceAll(/<[^>]+>/g, '')
      )
    ).toStrictEqual(['.tabs File', 'Settings', 'Errors', 'Backups'])
    for (const id of [
      'dont-ask-big-applies',
      'manual-sync-only',
      'disable-backups'
    ])
      expect(sections[1]).toInclude(`id="${id}"`)
  }
)

test(
  'options: the red Delete button keeps white text legible, and its focus ' +
    'ring shows, in light and dark',
  async () => {
    const css = await readCSS()
    for (const scheme of ['Light', 'Dark'] as const) {
      for (const name of [
        'destructive',
        'destructive-hover',
        'destructive-active'
      ])
        expect(
          contrast('#ffffff', color(css, name, scheme))
        ).toBeGreaterThanOrEqual(4.5)
      // a focus indicator needs 3:1 against what's beside it.
      expect(
        contrast(color(css, 'error', scheme), canvas[scheme])
      ).toBeGreaterThanOrEqual(3)
    }
    expect(css).toMatch(/button\.destructive:focus-visible\s*\{\s*box-shadow:/)
  }
)

test(
  'options: errors and warnings are legible in light and dark, on the page ' +
    'and on every fill they show on',
  async () => {
    const css = await readCSS()
    for (const scheme of ['Light', 'Dark'] as const)
      for (const bg of [
        canvas[scheme],
        color(css, 'fill', scheme),
        color(css, 'error-fill', scheme)
      ])
        for (const name of ['error', 'warning'])
          expect(
            contrast(color(css, name, scheme), bg),
            `${scheme} ${name} on ${bg}`
          ).toBeGreaterThanOrEqual(4.5)
  }
)

test('options: errors and warnings are colored, and no muted rule wins over them', async () => {
  const css = await readCSS()
  expect(css).toMatch(/\n\.error\s*\{\s*color:\s*var\(--error\);\s*\}/)
  expect(css).toMatch(/\n\.warning\s*\{\s*color:\s*var\(--warning\);\s*\}/)
  expect(css).toMatch(/\n#note\s*\{\s*color:\s*var\(--warning\);/)
  expect(css).toMatch(/\n\.tip:not\(\.warning\)\s*\{/)
  expect(css).not.toMatch(/\n\.tip\s*\{/)
  expect(options).toInclude('<p id="backups-disabled" class="warning" hidden>')
  // an ID's rule would win over the class.
  expect(css).not.toInclude('#backups-disabled')
})

/** a page color by its variable's name; dark falls back to light's. */
function color(css: string, name: string, scheme: 'Light' | 'Dark'): string {
  const block =
    scheme === 'Dark'
      ? (/prefers-color-scheme: dark[^{]*\{\s*:root\s*\{([^}]*)\}/.exec(
          css
        )?.[1] ?? '')
      : ''
  const found = new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`).exec(block)?.[1]
  return found ?? new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`).exec(css)![1]!
}

/** WCAG's contrast ratio of two #rrggbb colors. */
function contrast(fg: string, bg: string): number {
  const luminance = (hex: string): number => {
    const [r, g, b] = [1, 3, 5].map(i => {
      const channel = Number.parseInt(hex.slice(i, i + 2), 16) / 255
      return channel <= 0.04045
        ? channel / 12.92
        : ((channel + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
  }
  const [hi, lo] = [luminance(fg), luminance(bg)].sort((l, r) => r - l)
  return (hi! + 0.05) / (lo! + 0.05)
}

test("confirm: the Also list shows no markers, as Errors doesn't", async () => {
  const css = await readCSS()
  const rule = /#other ul\s*\{([^}]*)\}/.exec(css)?.[1] ?? ''
  expect(rule).toMatch(/list-style:\s*none/)
})

test(
  'options: every image in the pages and readme has alt text, empty only ' +
    'beside the name it decorates',
  async () => {
    const rootDir = `${import.meta.dirname}/../../../`
    const texts = await Promise.all(
      ['public/opts.html', 'public/prompt.html', 'readme.md'].map(
        async path => await Bun.file(rootDir + path).text()
      )
    )
    const imgs = texts.flatMap(text => [...text.matchAll(/<img\b[^>]*>/g)])
    expect(imgs.length).toBeGreaterThan(5)
    for (const [img] of imgs) {
      const alt = /\balt="([^"]*)"/.exec(img)?.[1]
      expect(alt, img).toBeDefined()
      // the logo, beside the heading that names it, is decorative.
      if (alt === '') expect(img).toMatch(/icon\.svg/)
    }
    expect(texts.join('')).not.toMatch(/!\[\]\(/)
  }
)

test(
  'options: each file button points to its visible tip, so a screen reader ' +
    'reads it too',
  () => {
    for (const id of ['open', 'create', 'view', 'read', 'write'])
      expect(options).toMatch(
        new RegExp(
          `<button[^>]*\\bid="${id}"[^>]*\\baria-describedby="${id}-tip"`
        )
      )
  }
)

test(
  "options: the backups table's button column has an Actions header that " +
    "screen readers hear but the screen doesn't show",
  async () => {
    const headers = [
      .../<thead>([\s\S]*?)<\/thead>/
        .exec(options)![1]!
        .matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/g)
    ].map(([, cell]) => cell!.trim())
    expect(headers.at(-1)).toBe('<span class="visually-hidden">Actions</span>')
    const css = await readCSS()
    const rule = /\.visually-hidden\s*\{([^}]*)\}/.exec(css)?.[1]
    for (const decl of [
      'position: absolute;',
      'width: 1px;',
      'height: 1px;',
      'overflow: hidden;',
      'clip-path: inset(50%);'
    ])
      expect(rule).toInclude(decl)
    // still in the accessibility tree.
    expect(rule).not.toMatch(/display:\s*none|visibility:\s*hidden/)
  }
)

test('options: each page loads the shared stylesheet, then its own', async () => {
  for (const page of ['opts', 'prompt']) {
    const html = await Bun.file(
      new URL(`../../../public/${page}.html`, import.meta.url)
    ).text()
    expect(
      [...html.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map(
        ([, href]) => href
      ),
      page
    ).toStrictEqual(['pages.css', `${page}.css`])
  }
})

test(
  "options: the page reads the file's handle only through its HeldHandle, " +
    'so it holds the handle from load and every link on',
  async () => {
    const script = await Bun.file(new URL('opts.ts', import.meta.url)).text()
    // the store's handle is read once, by the HeldHandle.
    expect(script.split("store.getLocal('handle')").length - 1).toBe(1)
    expect(
      /new HeldHandle\(\s*async \(\) => await store\.getLocal\('handle'\)/.test(
        script
      )
    ).toBe(true)
    // render() runs on load and after each link and unlink.
    expect(script).toMatch(
      /async function render\(\)[^]*?Promise\.all\(\[\s*held\.read\(\),/
    )
  }
)

test(
  "options: the status names a linked file that can't sync, rather than " +
    'saying no file is picked while Unlink File is enabled',
  async () => {
    const script = await Bun.file(new URL('opts.ts', import.meta.url)).text()
    expect(script).toMatch(
      /formatFileStatus\(\{\s*filename: handle\?\.name,\s*lostAccess: handle != null && filename == null,/
    )
  }
)
