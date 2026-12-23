// the e2e harness itself, in a real headless Chromium.
import {afterAll, expect, test} from 'bun:test'
import {access, readlink} from 'node:fs/promises'
import {dirname, join} from 'node:path'
import {Chromium, killRunning, waitFor} from './chromium.ts'

afterAll(killRunning)

test(
  'e2e: attach() waits for the page, not the blank document a new tab ' +
    'shows until the page commits',
  async () => {
    await using chromium = await Chromium.launch({copyInstall: true})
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
  await using chromium = await Chromium.launch({copyInstall: true})
  await chromium.servePages(() => undefined)
  const page = await chromium.openPage('https://offline.test/')
  expect(await chromium.evalIn(page, 'location.protocol')).toBe('chrome-error:')
}, 60_000)

test("e2e: disposing removes Chromium's temp files, which are all in its profile", async () => {
  let socketFolder: string
  {
    await using chromium = await Chromium.launch({copyInstall: true})
    socketFolder = dirname(
      await readlink(join(chromium.profile, 'SingletonSocket'))
    )
    expect(await exists(socketFolder)).toBe(true)
    expect(socketFolder).toStartWith(chromium.profile)
  }
  expect(await exists(socketFolder)).toBe(false)
}, 60_000)

for (const signal of ['SIGINT', 'SIGTERM'] as const)
  test(`e2e: ${signal} mid-run stops Chromium and removes its profile`, async () => {
    await using run = Bun.spawn(
      [
        process.execPath,
        '--eval',
        `import {Chromium} from './chromium.ts'
        console.log((await Chromium.launch()).profile)
        await Bun.sleep(60_000)`
      ],
      {cwd: import.meta.dirname, stdout: 'pipe', stderr: 'inherit'}
    )
    const {value} = await run.stdout.getReader().read()
    const profile = new TextDecoder().decode(value).trim()
    expect(await exists(profile)).toBe(true)
    run.kill(signal)
    await run.exited
    expect(await exists(profile)).toBe(false)
    expect(
      (await Bun.$`pgrep --full ${profile}`.nothrow().quiet()).exitCode
    ).toBe(1)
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

test('e2e: DevTools keeps its own window, even the first time', async () => {
  await using chromium = await Chromium.launch({copyInstall: true})
  await chromium.servePages(() => 'A')
  await chromium.openPage('https://a.test/')
  await chromium.openDevTools('https://a.test/')
  // it could dock as it finished starting, so its window went away again.
  await Bun.sleep(2000)
  const count = `chrome.windows.getAll({windowTypes: ['devtools']}).then(wins => wins.length)`
  expect(await chromium.evalPage(count)).toBe(1)
  await chromium.closeDevTools()
  await waitFor(
    async () => (await chromium.evalPage(count)) === 0 || undefined,
    'the DevTools window to close'
  )
}, 60_000)

async function exists(path: string): Promise<boolean> {
  return await access(path).then(
    () => true,
    () => false
  )
}
