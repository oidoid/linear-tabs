import {expect, test} from 'bun:test'

// users see "Linear Tabs"; identifiers keep linear-tabs.
const rootDir: string = `${import.meta.dirname}/../`

/** identifiers that must keep the old name: renaming would orphan data. */
const identifiers: readonly string[] = [
  // IndexedDB: the stored handle and backups.
  "const dbName: string = 'linear-tabs'",
  "id: 'linear-tabs'" // the file picker's remembered folder.
]

test('name: the manifest names the extension Linear Tabs', async () => {
  const manifest = (await Bun.file(`${rootDir}src/manifest.json`).json()) as {
    name: string
    action: {default_title: string}
  }
  expect([manifest.name, manifest.action.default_title]).toStrictEqual([
    'Linear Tabs',
    'Linear Tabs'
  ])
})

test('name: the pages title themselves Linear Tabs', async () => {
  const options = await Bun.file(`${rootDir}public/opts.html`).text()
  const confirm = await Bun.file(`${rootDir}public/prompt.html`).text()
  expect(options).toInclude('<title>Linear Tabs</title>')
  expect(options).toInclude('/>Linear Tabs</h1>')
  expect(confirm).toInclude('<title>Linear Tabs: confirm</title>')
})

test('name: no user-visible string says linear-tabs', async () => {
  const found: string[] = []
  const paths = ['src/**/*.ts', 'public/*.html', 'src/manifest.json'].flatMap(
    pattern => [...new Bun.Glob(pattern).scanSync(rootDir)]
  )
  expect(paths.length).toBeGreaterThan(10)
  for (const path of paths) {
    if (path.endsWith('.test.ts') || path.includes('/test/')) continue
    const lines = (await Bun.file(rootDir + path).text()).split('\n')
    for (const [i, ln] of lines.entries()) {
      // the repo's URL, eg the manifest's homepage_url, is a link, not a name.
      const code = ln.trim().replaceAll('github.com/oidoid/linear-tabs', '')
      if (/^(\/\/|\/?\*)/.test(code)) continue
      if (!/linear-tabs/i.test(code)) continue
      if (identifiers.some(identifier => code.startsWith(identifier))) continue
      found.push(`${path}:${i + 1}: ${code}`)
    }
  }
  expect(found).toStrictEqual([])
})

test(
  'manifest: no incognito key, so Chromium runs the extension there only ' +
    'if the user allows it, and in the one shared worker',
  async () => {
    const manifest = (await Bun.file(
      new URL('manifest.json', import.meta.url)
    ).json()) as {[key: string]: unknown}
    expect(manifest).not.toHaveProperty('incognito')
  }
)

test(
  'name: the browser is Chromium in code, tests, and docs, except in the ' +
    "store's name and the Google product's",
  async () => {
    const rootDir = `${import.meta.dirname}/../`
    const found: string[] = []
    for (const pattern of [
      '{src,bin}/**/*.ts',
      '*.md',
      'docs/**/*.md',
      'public/*.{html,css}'
    ])
      for await (const path of new Bun.Glob(pattern).scan(rootDir)) {
        const lines = (await Bun.file(rootDir + path).text()).split('\n')
        for (const [i, ln] of lines.entries())
          // by pieces, so this file doesn't trip itself.
          if (
            new RegExp(`(?<!Google )\\b${'Chr'}ome\\b(?! Web Store)`).test(ln)
          )
            found.push(`${path}:${i + 1}`)
      }
    expect(found).toStrictEqual([])
  }
)

test('name: the manifest, readme, and store listing open with the tagline, the store fields within 132 characters', async () => {
  const tagline = 'Your tabs, as one plaintext file. '
  const read = async (path: string): Promise<string> =>
    await Bun.file(rootDir + path).text()
  const {description} = JSON.parse(await read('src/manifest.json')) as {
    description: string
  }
  const listing = await read('store/listing.md')
  const summary = /\*\*Summary\*\*.*\n\n> (.*)\n/.exec(listing)?.[1] ?? ''
  const descriptionLn = /\*\*Description:\*\*\n\n> (.*)\n/.exec(listing)?.[1]
  // the intro's first line, past the title, badges, and demo video's URL.
  const readmeLn = (await read('readme.md'))
    .split('\n')
    .find(
      ln =>
        ln &&
        !ln.startsWith('#') &&
        !ln.startsWith('[![') &&
        !ln.startsWith('https://')
    )
  for (const text of [description, summary, descriptionLn, readmeLn])
    expect(text).toStartWith(tagline)
  for (const text of [description, summary])
    expect([...text].length).toBeLessThanOrEqual(132)
})
