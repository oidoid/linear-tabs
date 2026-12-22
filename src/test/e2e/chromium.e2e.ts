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

async function exists(path: string): Promise<boolean> {
  return await access(path).then(
    () => true,
    () => false
  )
}
