#!/usr/bin/env bun
// captures each screen of the built extension, running for real in a
// headless Chromium with a throwaway profile, into docs/ for the readme, and
// the store's five, each rendered natively at its 1280 by 800, into
// store/screenshots/ (readme: Publish).
import {mkdir} from 'node:fs/promises'
import {Chromium, waitFor} from '../src/test/e2e/chromium.ts'
import {captureScale, pngSize, storeSize} from './shots.ts'

const outDir: string = 'docs/'
const storeDir: string = 'store/screenshots/'
const pageWidth: number = 760
// the prompt window opens 520 by 560 px, less its title bar.
const promptWidth: number = 520
const promptHeight: number = 530
// device pixels per CSS pixel, so the readme's images stay sharp on
// high-density screens.
const scale: number = captureScale

const tabs: readonly string[] = [
  'Pin',
  '  https://mail.example.com/ Mail',
  'https://docs.example.com/ Docs',
  '  read before Friday',
  'Reading',
  ...Array.from(
    {length: 12},
    (_, i) => `  https://news.example.com/${i + 1} Story ${i + 1}`
  ),
  '',
  'https://example.org/ Example'
]
const shop: string = 'https://shop.example.com/ Shop'
const maps: string = 'https://maps.example.com/ Maps'
const posts: readonly string[] = Array.from(
  {length: 12},
  (_, i) => `https://blog.example.com/${i + 1} Post ${i + 1}`
)
// every page loads at once with its line's title, so no write replaces one.
const pageTitles: {readonly [url: string]: string} = Object.fromEntries(
  [...tabs, shop, maps, ...posts].flatMap(ln => {
    const [url, ...title] = ln.trim().split(' ')
    return url?.includes('://') ? [[url, title.join(' ')] as const] : []
  })
)

await Bun.$`./bin/build.ts`
await mkdir(outDir, {recursive: true})
await mkdir(storeDir, {recursive: true})
await using chromium = await Chromium.launch()
chromium.filename = 'weekend.tabs'
await chromium.servePages(url => pageTitles[url])

await shoot(chromium.page, 'opts-no-file', pageWidth)

// a picked file asks before its first change to the browser.
await chromium.pick(`${tabs.join('\n')}\n`)
let confirm: string = await attachPrompt()
await shoot(confirm, 'prompt-first-apply', promptWidth, false)
await storeShot(confirm, 1, 'prompt-first-apply')
await chromium.evalIn(confirm, `document.getElementById('yes').click()`)
await waitForSync()
await shoot(chromium.page, 'opts-syncing', pageWidth)

// a hand edit with errors: an uneven indent and a group with no tab.
await chromium.writeFile(`${tabs.slice(0, 5).join('\n')}\n   ${shop}\nlater\n`)
await chromium.resume()
await waitFor(
  async () => (await chromium.status())?.problems.length || undefined,
  'the parse errors'
)
await shoot(chromium.page, 'opts-parse-error', pageWidth)
await storeShot(chromium.page, 4, 'opts-parse-error')

// fixed, as it was.
const before: number | undefined = (await chromium.status())?.lastSyncAt
await chromium.writeFile(`${tabs.join('\n')}\n`)
await chromium.resume()
await waitFor(async () => {
  const stat = await chromium.status()
  return (stat?.lastSyncAt !== before && !stat?.problems.length) || undefined
}, 'the fixed file to sync')
// three browser changes, each written, for three backups: the newest's Diff
// shows Shop closed and Maps opened. titles never change, so none of the
// backups is only a title.
const shopURL: string = shop.split(' ')[0]!
const mapsURL: string = maps.split(' ')[0]!
await browserChange(`open('${shopURL}')`, text => text.includes(shopURL))
await browserChange(
  `close('${shopURL}'); await open('${mapsURL}')`,
  text => !text.includes(shopURL) && text.includes(mapsURL)
)
await browserChange(`open('${shopURL}')`, text => text.includes(shopURL))
// no later write re-renders the table and closes the Diff between the light
// and dark shots.
await settle()
await chromium.reload(chromium.page)
await waitFor(
  async () =>
    Number(
      await chromium.evalPage(
        `document.querySelectorAll('#backups tr.backup').length`
      )
    ) || undefined,
  'the backups'
)
// the newest backup's Diff, open under its row.
await chromium.evalPage(
  `document.querySelector('#backups tr.backup').querySelectorAll('button')[1].click()`
)
await shoot(chromium.page, 'opts-backups', pageWidth, false)
// from Backups, so the open Diff and the rows and button below it fit in 800.
const backupsHeading: string = 'section:has(#backups) h2'
await storeShot(chromium.page, 3, 'opts-backups', backupsHeading)
await chromium.colorScheme(chromium.page, 'dark')
await shoot(chromium.page, 'opts-backups-dark', pageWidth, false)
await storeShot(chromium.page, 5, 'opts-backups-dark', backupsHeading)
await chromium.colorScheme(chromium.page, 'light')
// the browser back as the file was before the changes: the tabs and Maps.
await browserChange(`close('${shopURL}')`, text => !text.includes(shopURL))

// an edit closing most of the reading group asks first. the tabs the last
// edit opened settle first: a browser change newer than the edit would win.
await settle()
await chromium.writeFile(`${tabs.slice(0, 6).join('\n')}\n`)
await chromium.resume()
confirm = await attachPrompt()
await shoot(confirm, 'prompt-big-close', promptWidth, false)
await storeShot(confirm, 2, 'prompt-big-close')
await chromium.evalIn(confirm, `document.getElementById('cancel').click()`)
await waitFor(
  async () => !(await chromium.hasPage('prompt.html')) || undefined,
  'the prompt window to close'
)

// Cancel unsynced the file, so it's picked again as it was.
await chromium.pick(`${tabs.join('\n')}\n${maps}\n`)
await approveIfAsked()

// an edit adding a window of saved posts asks too.
await chromium.writeFile(`${tabs.join('\n')}\n${maps}\n\n${posts.join('\n')}\n`)
await chromium.resume()
confirm = await attachPrompt()
await shoot(confirm, 'prompt-big-open', promptWidth, false)

/** the prompt window, once it lists the changes and its buttons work. */
async function attachPrompt(): Promise<string> {
  const session = await chromium.attach('prompt.html')
  await waitFor(
    async () =>
      ((await chromium.evalIn(
        session,
        `document.querySelectorAll('.line').length > 0 && !document.getElementById('yes').disabled`
      )) as boolean) || undefined,
    'the prompt window'
  )
  return session
}

/**
 * saves the session's page as docs/<name>.webp, reloading it first so it shows
 * the latest status.
 */
async function shoot(
  session: string,
  name: string,
  width: number,
  reload = true
): Promise<void> {
  if (reload) await chromium.reload(session)
  await Bun.sleep(300) // the pages render after reading IndexedDB.
  // a confirm grows by what its list scrolls at its usual size, so every change
  // shows.
  if (width === promptWidth)
    await chromium.capture(session, width, promptHeight, scale)
  const height =
    width === promptWidth
      ? promptHeight +
        Number(
          await chromium.evalIn(
            session,
            `(list => list ? Math.max(0, list.scrollHeight - list.clientHeight) : 0)(document.querySelector('#changes .list'))`
          )
        )
      : undefined
  const path = `${outDir}${name}.webp`
  await Bun.write(path, await chromium.capture(session, width, height, scale))
  console.info(path)
}

/**
 * a store shot: the page laid out in a 1280 by 800 viewport, as it is in a
 * browser at 100%, captured at 2 device pixels per CSS pixel and downsampled
 * once by exactly that, never shrunk to fit. a tall page shows from the
 * selector's section, at full size.
 */
async function storeShot(
  session: string,
  order: number,
  name: string,
  scrollTo?: string
): Promise<void> {
  const png = await chromium.capture(
    session,
    storeSize.w,
    storeSize.h,
    captureScale,
    {format: 'png', scrollTo}
  )
  const size = pngSize(png)
  if (
    size.w !== storeSize.w * captureScale ||
    size.h !== storeSize.h * captureScale
  )
    throw Error(`${name}: captured ${size.w} by ${size.h}`)
  // a confirm's list fills the frame's height, as in a window that size.
  const listHeight = Number(
    await chromium.evalIn(
      session,
      `document.querySelector('.confirm #changes .list')?.clientHeight ?? -1`
    )
  )
  if (listHeight >= 0 && listHeight < storeSize.h / 2)
    throw Error(`${name}: the confirm's list is only ${listHeight} px tall`)
  const path = `${storeDir}${order}-${name}.jpg`
  // a JPEG has no alpha, as the store asks.
  const ffmpeg = Bun.spawn(
    [
      'ffmpeg',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'png_pipe',
      '-i',
      '-',
      '-vf',
      `scale=${storeSize.w}:${storeSize.h}:flags=lanczos`,
      '-q:v',
      '2',
      path
    ],
    {stdin: png}
  )
  if ((await ffmpeg.exited) !== 0) throw Error(`ffmpeg failed on ${path}`)
  console.info(path)
}

/**
 * after a pick: approves the first-apply question, if the file differs enough
 * to ask.
 */
async function approveIfAsked(): Promise<void> {
  const outcome = await waitFor(
    async () =>
      (await chromium.hasPage('prompt.html'))
        ? 'Asked'
        : (await chromium.status())?.lastSyncAt
          ? 'Synced'
          : undefined,
    'the pick to sync or ask'
  )
  if (outcome === 'Asked') {
    const session = await attachPrompt()
    await chromium.evalIn(session, `document.getElementById('yes').click()`)
  }
  await waitForSync()
}

/** waits out the browser's last changes and their write. */
/**
 * runs a change in the worker, with open(url) and close(url) acting on the
 * last window, and waits for its write.
 */
async function browserChange(
  change: string,
  written: (text: string) => boolean
): Promise<void> {
  await settle()
  await chromium.evalWorker(`(async () => {
    const [win] = (await chrome.windows.getAll({windowTypes: ['normal']})).slice(-1)
    const open = url => chrome.tabs.create({url, windowId: win.id, active: false})
    const close = async url => chrome.tabs.remove((await chrome.tabs.query({url})).map(tab => tab.id))
    ${change}
  })()`)
  await waitFor(
    async () => written(await chromium.readFile()) || undefined,
    'the browser change to be written'
  )
}

async function settle(): Promise<void> {
  await Bun.sleep(1500)
  await waitFor(
    async () =>
      (await chromium.evalWorker(
        `(async () => { const req = indexedDB.open('linear-tabs'); await new Promise(resolve => req.onsuccess = resolve); return await new Promise(resolve => { const get = req.result.transaction('session').objectStore('session').get('dirty'); get.onsuccess = () => resolve(!get.result) }) })()`
      )) || undefined,
    'the browser to settle'
  )
}

async function waitForSync(): Promise<void> {
  await waitFor(async () => (await chromium.status())?.lastSyncAt, 'a sync')
}
