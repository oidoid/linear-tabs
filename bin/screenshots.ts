#!/usr/bin/env bun
// captures the store's screenshots into store/screenshots/ (readme: Publish),
// and the readme's into docs/: the demo video's desktop, with the built
// extension running for real in Chromium, and its file in VS Code. usage:
// `screenshots.ts`.
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Chromium, waitFor} from '../src/test/e2e/chromium.ts'
import {DemoDesktop, readSceneHTML} from './demo-desktop.ts'
import {
  activeURL,
  groupName,
  linksText,
  mapPage,
  startPages,
  tripPages
} from './demo-pages.ts'
import {
  drawScene,
  type Layout,
  type Scene,
  screenRectsOf,
  type Win
} from './demo-scene.ts'
import {
  captureScale,
  optsLayout,
  pngSize,
  type Shot,
  type ShotDir,
  shotLayout,
  shots,
  storeSize
} from './shots.ts'

/** how far the options page is zoomed in, so its text reads. */
const optsZoom: number = 1.3
/** tabs left out, so the file's lines fit the editor. */
const skipped: readonly string[] = [
  'https://chess.example.com/',
  'https://rugs.example.com/pads'
]
const urls: readonly string[] = startPages
  .map(page => page.url)
  .filter(url => !skipped.includes(url))
const isShop = (url: string): boolean => /\/(?:lamps|rugs)\./.test(url)
/** the tabs left once the shops' are deleted. */
const keptURLs: readonly string[] = urls.filter(url => !isShop(url))
const tripURLs: readonly string[] = tripPages.map(page => page.url)

await Bun.$`./bin/build.ts`
await capture('Light')
await capture('Dark')

/**
 * edits the file step by step, with a shot of each; in dark, just of the
 * options page, for the readme.
 */
async function capture(theme: 'Light' | 'Dark'): Promise<void> {
  const work = `${await mkdtemp(join(tmpdir(), 'linear-tabs-shots-'))}/`
  await using _work = {
    async [Symbol.asyncDispose](): Promise<void> {
      await rm(work, {recursive: true, force: true})
    }
  }
  await using desktop = await DemoDesktop.new({
    layout: shotLayout,
    work,
    urls,
    activeURL,
    copied: linksText,
    theme
  })
  await using painter = await Chromium.launch()
  const shoot = async (shot: Readonly<Shot>, front: Win): Promise<void> => {
    if (theme === 'Light')
      await saveShot(desktop, painter, work, shotLayout, shot, front)
  }

  await shoot(shots.sync, 'browser')

  await focusEditor(desktop)
  await keys(desktop, 'ctrl+Home')
  for (const _url of keptURLs) await keys(desktop, 'Down')
  await keys(desktop, 'ctrl+shift+End', 'Delete')
  await save(desktop, text => !text.includes('lamps'))
  const prompting = desktop.takePrompt(() => {})
  await focusBrowser(desktop)
  await prompting
  await shoot(shots.delete, 'prompt')
  const prompt = await desktop.chromium.attach('prompt.html')
  await desktop.chromium.click(prompt, '#yes')
  await desktop.waitForTabs(keptURLs)

  await focusEditor(desktop)
  await keys(desktop, 'ctrl+End')
  await desktop.x(['xdotool', 'type', `${groupName}\n`])
  await keys(desktop, 'ctrl+v')
  await save(desktop, text => text.endsWith(linksText))
  await focusBrowser(desktop)
  await desktop.waitForTabs([...keptURLs, ...tripURLs])
  await showTab(desktop, tripURLs[0]!)
  await waitForText(desktop, text => text.includes(tripPages.at(-1)!.title))
  await shoot(shots.paste, 'browser')

  await focusEditor(desktop)
  await keys(desktop, 'ctrl+Home')
  // by line starts, so the group's name isn't sorted too.
  for (const _url of keptURLs) await keys(desktop, 'shift+Down')
  await keys(desktop, 'ctrl+shift+p')
  await Bun.sleep(500)
  await desktop.x(['xdotool', 'type', '--delay', '50', 'sort lines asc'])
  await Bun.sleep(500)
  await keys(desktop, 'Return')
  const sorted = keptURLs.toSorted()
  await Bun.sleep(300)
  await keys(desktop, 'ctrl+Home') // drops the selection.
  await save(desktop, text => text.startsWith(sorted[0]!))
  await focusBrowser(desktop)
  await desktop.waitForTabs([...sorted, ...tripURLs])
  await showTab(desktop, sorted[0]!)
  await shoot(shots.sort, 'browser')

  await showBackups(desktop)
  await saveShot(
    desktop,
    painter,
    work,
    optsLayout,
    theme === 'Light' ? shots.backups : shots.backupsDark,
    'browser'
  )
}

/**
 * opens the options page in a tab, as Linear Tabs' toolbar button does, at the
 * backups, with the current file's Diff open.
 */
async function showBackups(desktop: DemoDesktop): Promise<void> {
  const {chromium} = desktop
  const {browser} = screenRectsOf(optsLayout)
  const win = desktop.browserWin
  await desktop.x(['xdotool', 'windowraise', win])
  await desktop.x([
    'xdotool',
    'windowsize',
    '--sync',
    win,
    `${browser.w}`,
    `${browser.h}`
  ])
  // not openOptionsPage(), which would show the popup that linked the file.
  // a change in the browser then makes a backup, and a Diff to show.
  await chromium.evalWorker(`(async () => {
    const [win] = await chrome.windows.getAll({windowTypes: ['normal']})
    const tab = await chrome.tabs.create({windowId: win.id, url: 'opts.html'})
    // zooming fails until it loads.
    while ((await chrome.tabs.get(tab.id)).status !== 'complete')
      await new Promise(resolve => setTimeout(resolve, 50))
    await chrome.tabs.setZoom(tab.id, ${optsZoom})
  })()`)
  await waitForText(desktop, text => text.includes('opts.html'))
  await chromium.waitForQuiet()
  await chromium.evalWorker(`(async () => {
    const [flights] = await chrome.tabs.query({url: ${JSON.stringify(tripURLs[0])}})
    await chrome.tabs.update(flights.id, {url: ${JSON.stringify(mapPage.url)}})
  })()`)
  await waitForText(desktop, text => text.includes(mapPage.title))
  await chromium.waitForQuiet()
  // the popup finds the tab's page, since both have the same URL.
  await chromium.evalPage(`(() => {
    const page = chrome.extension.getViews().find(view => view !== window && view.location.pathname === '/opts.html')
    const doc = page.document
    doc.querySelector('#backups').querySelectorAll('button')[1].click()
    doc.querySelector('section:has(#backups) h2').scrollIntoView()
  })()`)
}

async function focusBrowser(desktop: DemoDesktop): Promise<void> {
  // the page's blank bottom.
  const {x, y, w, h} = screenRectsOf(shotLayout).browser
  await desktop.display.click(x + w / 2, y + h - 10)
}

async function focusEditor(desktop: DemoDesktop): Promise<void> {
  const {x, y, w, h} = screenRectsOf(shotLayout).editor
  await desktop.display.click(x + w / 2, y + h - 20)
  await Bun.sleep(300)
}

async function keys(
  desktop: DemoDesktop,
  ...names: readonly string[]
): Promise<void> {
  for (const name of names) {
    await desktop.x(['xdotool', 'key', name])
    await Bun.sleep(100)
  }
}

async function save(
  desktop: DemoDesktop,
  check: (text: string) => boolean
): Promise<void> {
  await keys(desktop, 'ctrl+s')
  await waitForText(desktop, check)
}

async function waitForText(
  desktop: DemoDesktop,
  check: (text: string) => boolean
): Promise<void> {
  await waitFor(
    async () => check(await Bun.file(desktop.tabsPath).text()) || undefined,
    'the file to change'
  )
}

async function showTab(desktop: DemoDesktop, url: string): Promise<void> {
  await desktop.chromium.evalWorker(
    `chrome.tabs.query({url: ${JSON.stringify(url)}}).then(([tab]) => chrome.tabs.update(tab.id, {active: true}))`
  )
}

/** captures the windows, and draws them on the desktop with the caption. */
async function saveShot(
  desktop: DemoDesktop,
  painter: Chromium,
  work: string,
  layout: Readonly<Layout>,
  shot: Readonly<Shot>,
  front: Win
): Promise<void> {
  await Bun.sleep(1500) // hover cards, ripples, and tab animations end.
  const stack: Win[] =
    layout === optsLayout
      ? ['browser']
      : front === 'prompt'
        ? ['prompt', 'browser', 'editor']
        : ['browser', 'editor']
  const files: {[win in Win]?: string} = {}
  for (const win of stack) {
    const {x, y, w, h} = screenRectsOf(layout)[win]
    files[win] = `${shot.name}-${win}.png`
    await desktop.x([
      'ffmpeg',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'x11grab',
      '-draw_mouse',
      '0',
      '-video_size',
      `${w}x${h}`,
      '-i',
      `${desktop.display.name}+${x},${y}`,
      '-frames:v',
      '1',
      files[win]
    ])
  }
  const titleOf = async (id: string): Promise<string> =>
    await desktop.xOut(['xdotool', 'getwindowname', id])
  const scene: Scene = {
    stack,
    titles: {
      browser: 'Chromium',
      editor: await titleOf(desktop.editorWin),
      prompt: stack.includes('prompt')
        ? await titleOf(await desktop.findWin('^Linear Tabs: Close'))
        : ''
    },
    pointer: undefined,
    ripple: undefined,
    caption: shot.caption,
    keys: '',
    card: 0
  }
  const pagePath = `${work}${shot.name}.html`
  await Bun.write(pagePath, await readSceneHTML(layout, ''))
  const page = await painter.openPage(`file://${pagePath}`)
  await painter.evalIn(
    page,
    `${drawScene.name}(...${JSON.stringify([scene, files])})`
  )
  const png = await painter.capture(page, layout.w, layout.h, layout.scale)
  const size = pngSize(png)
  if (
    size.w !== storeSize.w * captureScale ||
    size.h !== storeSize.h * captureScale
  )
    throw Error(`${shot.name}: captured ${size.w} by ${size.h}`)
  const pngPath = `${work}${shot.name}.png`
  await Bun.write(pngPath, png)
  // the store's is a JPEG, since that has no alpha, as it asks.
  const saves: {readonly [dir in ShotDir]: {ext: string; args: string[]}} = {
    'docs/': {ext: 'webp', args: ['-quality', '90']},
    'store/screenshots/': {
      ext: 'jpg',
      args: [
        '-vf',
        `scale=${storeSize.w}:${storeSize.h}:flags=lanczos`,
        '-q:v',
        '2'
      ]
    }
  }
  for (const dir of shot.dirs) {
    const {ext, args} = saves[dir]
    const path = `${dir}${shot.name}.${ext}`
    await Bun.$`ffmpeg -loglevel error -y -i ${pngPath} ${args} ${path}`
    console.info(path)
  }
}
