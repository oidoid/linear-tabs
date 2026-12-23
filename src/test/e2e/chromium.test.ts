import {expect, test} from 'bun:test'
import {fakeFocusExpr, newEnvCmd} from './chromium.ts'

test("e2e: the throwaway profile goes under the OS's temp folder, never a fixed path", async () => {
  const harness = await Bun.file(new URL('chromium.ts', import.meta.url)).text()
  expect(harness).toInclude("mkdtemp(join(tmpdir(), 'linear-tabs-e2e-'))")
  expect(harness).not.toMatch(/['"`]\/tmp\//)
})

for (const row of [
  {name: 'headless', in: undefined, want: []},
  {name: 'on a hidden screen', in: ':99', want: ['DISPLAY=:99']}
])
  test(`e2e: Chromium ${row.name} gets none of the desktop's environment`, async () => {
    // fake, so even a failure can't reach a real desktop.
    const env = {
      PATH: process.env['PATH'],
      DISPLAY: ':fake',
      WAYLAND_DISPLAY: 'fake',
      DBUS_SESSION_BUS_ADDRESS: 'unix:path=/fake/bus',
      XDG_RUNTIME_DIR: '/fake',
      XDG_CURRENT_DESKTOP: 'GNOME'
    }
    const proc = Bun.spawn([...newEnvCmd('/profile', row.in), 'env'], {
      env,
      stdout: 'pipe'
    })
    const text = await new Response(proc.stdout).text()
    expect(text.trim().split('\n')).toStrictEqual([
      ...row.want,
      'HOME=/profile',
      'TMPDIR=/profile/tmp',
      `PATH=/profile/stubs:${process.env['PATH']}`
    ])
  })

test("e2e: focus is faked headless, but stays Chromium's own on a display", () => {
  expect(fakeFocusExpr(1, undefined)).toInclude('{id: 1, focused: true}')
  expect(fakeFocusExpr(-1, undefined)).toInclude('{focused: false}')
  expect(fakeFocusExpr(1, ':99')).toBeUndefined()
})
