import {expect, test} from 'bun:test'

// bin/build.ts's entry points. bundling them checks every file they import,
// dependencies included, so new code can't add a network call unnoticed; the
// readme's Permissions and Privacy section promises there are none.
const entrypoints: readonly string[] = [
  'src/worker/index.ts',
  'src/ui/opts/opts.ts',
  'src/ui/prompt/prompt.ts'
]

test('privacy: the built extension has no network APIs', async () => {
  const rootDir = `${import.meta.dirname}/../`
  const build = await Bun.build({
    entrypoints: entrypoints.map(path => rootDir + path),
    target: 'browser',
    format: 'esm'
  })
  expect(build.success).toBe(true)
  for (const output of build.outputs) {
    const code = await output.text()
    for (const api of [
      'fetch',
      'XMLHttpRequest',
      'WebSocket',
      'WebTransport',
      'sendBeacon',
      'EventSource',
      'RTCPeerConnection',
      'importScripts'
    ])
      expect(code).not.toMatch(new RegExp(`\\b${api}\\b`))
    // the optional file: permission is never requested.
    expect(code).not.toMatch(/\bpermissions\b/)
    // a dynamic import could load code from anywhere.
    expect(code).not.toMatch(/\bimport\s*\(/)
  }
})

test(
  'privacy: the manifest asks for no content scripts, and no host access ' +
    'but an optional file:, so Chromium shows "Allow access to file URLs"',
  async () => {
    const manifest = (await Bun.file(
      new URL('manifest.json', import.meta.url)
    ).json()) as {[key: string]: unknown}
    expect(manifest['permissions']).toStrictEqual(['tabs', 'tabGroups'])
    expect(manifest['optional_host_permissions']).toStrictEqual(['file:///*'])
    for (const key of [
      'host_permissions',
      'optional_permissions',
      'content_scripts',
      'externally_connectable',
      'web_accessible_resources'
    ])
      expect(manifest).not.toHaveProperty(key)
  }
)

test(
  'privacy: no desktop notifications, so problems show only on the badge ' +
    'and the options page',
  async () => {
    const manifest = (await Bun.file(
      new URL('manifest.json', import.meta.url)
    ).json()) as {permissions: string[]}
    expect(manifest.permissions).not.toContain('notifications')
    const callers: string[] = []
    for await (const path of new Bun.Glob('**/*.ts').scan(
      new URL('.', import.meta.url).pathname
    ))
      if (
        !path.endsWith('.test.ts') &&
        /\b(?:browser|chrome)\.notifications\b/.test(
          await Bun.file(new URL(path, import.meta.url)).text()
        )
      )
        callers.push(path)
    expect(callers).toStrictEqual([])
  }
)

test('privacy: the pages load only their own files', async () => {
  for (const page of [
    'opts.html',
    'prompt.html',
    'pages.css',
    'opts.css',
    'prompt.css'
  ]) {
    const text = await Bun.file(
      new URL(`../public/${page}`, import.meta.url)
    ).text()
    const refs = [
      // a link's href loads nothing until it's clicked, so only src, a
      // stylesheet's href, and CSS url() count.
      ...text.matchAll(
        /(?:src|<link[^>]*\shref)="([^"]*)"|url\(['"]?([^'")]*)/g
      )
    ].map(match => match[1] ?? match[2] ?? '')
    if (page.endsWith('.html')) expect(refs.length).toBeGreaterThan(0)
    for (const ref of refs) expect(ref).not.toMatch(/^([a-z]+:)?\/\//)
  }
})

test('privacy: the options page links out only to the repo and sponsor page, with the badge kept local', async () => {
  const text = await Bun.file(
    new URL('../public/opts.html', import.meta.url)
  ).text()
  expect(
    [...text.matchAll(/<a[^>]*\shref="([^"]*)"/g)].map(match => match[1])
  ).toStrictEqual([
    'https://github.com/oidoid/linear-tabs',
    'https://github.com/sponsors/oidoid'
  ])
  expect(text).toContain('src="sponsor.svg"')
  expect(
    await Bun.file(new URL('../public/sponsor.svg', import.meta.url)).text()
  ).not.toMatch(/(?:src|href)="(?!data:)[a-z]+:/)
})
