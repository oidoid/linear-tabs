import {expect, test} from 'bun:test'

// bin/build.ts's entry points. bundling them checks every file they import,
// dependencies included, so new code can't add a network call unnoticed.
const entrypoints: readonly string[] = [
  'src/sw/index.ts',
  'src/pages/opts.ts',
  'src/pages/prompt.ts'
]

test('privacy: the built extension has no network APIs', async () => {
  const root = new URL('../', import.meta.url).pathname
  const build = await Bun.build({
    entrypoints: entrypoints.map(path => root + path),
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
    // a dynamic import could load code from anywhere.
    expect(code).not.toMatch(/\bimport\s*\(/)
  }
})

test('privacy: the manifest asks for no host access and no content scripts', async () => {
  const manifest = (await Bun.file(
    new URL('manifest.json', import.meta.url)
  ).json()) as Record<string, unknown>
  expect(manifest['permissions']).toStrictEqual([
    'tabs',
    'tabGroups',
    'notifications'
  ])
  for (const key of [
    'host_permissions',
    'optional_host_permissions',
    'optional_permissions',
    'content_scripts',
    'externally_connectable',
    'web_accessible_resources'
  ])
    expect(manifest).not.toHaveProperty(key)
  // a link on the extension's details page, not a permission.
  expect(manifest['homepage_url']).toBe(
    'https://github.com/oidoid/linear-tabs/'
  )
})
