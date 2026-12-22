// the e2e harness itself, in a real headless Chromium.
import {expect, test} from 'bun:test'
import {access, readlink} from 'node:fs/promises'
import {dirname, join} from 'node:path'
import {Chromium} from './chromium.ts'

test(
  'e2e: attach() waits for the page, not the blank document a new tab ' +
    'shows until the page commits',
  async () => {
    await using chromium = await Chromium.launch()
    let answer = (_title: string): void => {}
    const title = new Promise<string>(resolve => (answer = resolve))
    await chromium.servePages(async () => await title)
    const attached = chromium.openPage('https://held.test/')
    // the page's response is held, so the page can't have loaded.
    expect(
      await Promise.race([
        attached.then(() => 'Attached'),
        Bun.sleep(1000).then(() => 'Waiting')
      ])
    ).toBe('Waiting')
    answer('Held')
    expect(await chromium.evalIn(await attached, 'document.title')).toBe('Held')
  },
  60_000
)

test('e2e: attach() takes a page that fails to load as loaded', async () => {
  await using chromium = await Chromium.launch()
  await chromium.servePages(() => undefined)
  const page = await chromium.openPage('https://offline.test/')
  expect(await chromium.evalIn(page, 'location.protocol')).toBe('chrome-error:')
}, 60_000)

test("e2e: disposing removes Chromium's socket folder from the OS's temp folder", async () => {
  let socketFolder: string
  {
    await using chromium = await Chromium.launch()
    socketFolder = dirname(
      await readlink(join(chromium.profile, 'SingletonSocket'))
    )
    expect(await exists(socketFolder)).toBe(true)
  }
  expect(await exists(socketFolder)).toBe(false)
}, 60_000)

test("e2e: headless Chromium can't reach the desktop", async () => {
  // fake, so even a failure can't reach a real desktop.
  const desktop: {readonly [name: string]: string} = {
    DISPLAY: ':fake',
    WAYLAND_DISPLAY: 'fake',
    DBUS_SESSION_BUS_ADDRESS: 'unix:path=/fake/bus',
    XDG_RUNTIME_DIR: '/fake',
    XDG_CURRENT_DESKTOP: 'GNOME'
  }
  // in a child, since Bun starts programs with the environment it began with,
  // whatever `process.env` says since. `SingletonLock` is `<host>-<PID>`.
  const script = `
    import {readFile, readlink} from 'node:fs/promises'
    import {Chromium} from ${JSON.stringify(import.meta.resolve('./chromium.ts'))}
    await using chromium = await Chromium.launch()
    const lock = await readlink(chromium.profile + '/SingletonLock')
    console.log(await readFile('/proc/' + lock.split('-').at(-1) + '/environ', 'utf8'))`
  const proc = Bun.spawn(['bun', '--eval', script], {
    env: {...process.env, ...desktop},
    stdout: 'pipe'
  })
  const names = (await new Response(proc.stdout).text())
    .split('\0')
    .map(val => val.split('=')[0])
  expect(names).toContain('HOME')
  expect(names.filter(name => name && desktop[name])).toStrictEqual([])
}, 60_000)

async function exists(path: string): Promise<boolean> {
  return await access(path).then(
    () => true,
    () => false
  )
}
