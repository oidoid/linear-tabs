#!/usr/bin/env bun
// records the store's demo video, per store/listing.md's Demo Video: Chromium
// with linear-tabs on the left and VS Code on the right, on a hidden Xvfb
// screen, every key and click captioned. usage:
// `demo-video.ts [--out=dir/]`. the videos and stills land in the folder, a
// new one in the OS temp folder by default.
//
// every program starts with an empty environment besides DISPLAY (`env
// --ignore-environment`): no WAYLAND_DISPLAY, or Chromium draws on the
// owner's desktop, and no session bus, or its file picker opens there through
// the desktop portal. the editor gets a private bus that starts no services,
// a throwaway profile and data folders, and a plaintext password store, so
// it never touches the owner's keyring.
import {existsSync} from 'node:fs'
import {mkdir, mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Chromium, waitFor} from '../src/test/e2e/chromium.ts'
import {freeDisplay} from '../src/test/e2e/hidden-display.ts'
import {
  clickPromptButton,
  nativePromptsArg,
  readPromptButtons
} from '../src/test/e2e/native-prompts.ts'

const screenW: number = 1920
const screenH: number = 1080
/** the band under the windows: a row of key labels, then the caption. */
const bandH: number = 200
const paneW: number = screenW / 2
const paneH: number = screenH - bandH
const fps: number = 30
/** how long a key label stays up after its key. */
const keyHoldSec: number = 1.4
/** the end card's length. */
const cardSec: number = 3.5
const ink: string = '#1f2328'

/** made-up pages, served by the script, so nothing reaches the network. */
const titles: {readonly [url: string]: string} = {
  'https://mail.example.com/': 'Inbox',
  'https://recipes.example.com/soup': 'Tomato Soup',
  'https://recipes.example.com/bread': 'Bread',
  'https://news.example.com/': 'News',
  'https://flights.example.com/': 'Flights',
  'https://hotels.example.com/': 'Hotels'
}
/**
 * the Flights tab and the Bread tab's close button once the Trip group opens.
 * Chromium's tab strip and the editor are native, with no DOM to ask, so
 * these and editorAt's are measured from stills, and the script checks that
 * the right tab activated or closed.
 */
const flightsAt: readonly [number, number] = [695, 20]
const breadCloseAt: readonly [number, number] = [451, 20]
/** VS Code's controls, from its window's top left. */
const editorAt = {
  file: [53, 14],
  fileSave: [81, 340]
} as const

type Pane = 'browser' | 'editor'
/** a caption, in seconds since the recording began. */
type Caption = {start: number; end: number; text: string}
/** a key or click as it's sent, for the on-screen key labels. */
type KeyEvent = {
  at: number
  label: string
  pane: Pane
  typed: boolean
  click: boolean
}

const outArg = process.argv.find(arg => arg.startsWith('--out='))
const out = outArg
  ? outArg.slice('--out='.length).replace(/\/?$/, '/')
  : `${await mkdtemp(join(tmpdir(), 'linear-tabs-demo-'))}/`
await mkdir(out, {recursive: true})
const work = `${await mkdtemp(`${out}work-`)}/`
const display = freeDisplay()
const keys: KeyEvent[] = []
const captions: Caption[] = []
/** moments to take stills at, in seconds since the recording began. */
const marks: {name: string; at: number}[] = []
/** performance.now() when the screen recording started. */
let recordStart = 0

console.info(`recording on hidden display ${display} into ${out}`)
await Bun.$`./bin/build.ts`
const xvfb = spawnX([
  'Xvfb',
  display,
  '-screen',
  '0',
  `${screenW}x${screenH}x24`,
  '-nolisten',
  'tcp'
])
let chromium: Chromium | undefined
let editor: Bun.Subprocess | undefined
let ffmpeg: Bun.Subprocess<'pipe', 'ignore', 'ignore'> | undefined
try {
  await waitFor(
    // Bun.file() doesn't see sockets.
    () =>
      Promise.resolve(
        existsSync(`/tmp/.X11-unix/X${display.slice(1)}`) || undefined
      ),
    'Xvfb'
  )
  await x(['xsetroot', '-solid', 'white', '-cursor_name', 'left_ptr'])
  chromium = await Chromium.launch({
    display,
    args: [
      nativePromptsArg,
      '--window-position=0,0',
      `--window-size=${paneW},${paneH}`,
      '--password-store=basic',
      '--force-device-scale-factor=1',
      '--disable-sync',
      '--hide-crash-restore-bubble'
    ]
  })
  await chromium.servePages(
    url => titles[url],
    title =>
      `<body style="margin: 0; height: 100vh; display: grid; place-items: center; background: #f6f8fa; color: ${ink}; font: 600 64px 'DejaVu Sans', sans-serif">${Bun.escapeHTML(title)}</body>`
  )
  await pinToToolbar(chromium)
  await setUpTabs(chromium)
  // in the editor's throwaway home folder.
  const tabsPath = `${work}home/linear.tabs`
  await mkdir(`${work}home/`)
  // the editor starts first, and opens the file once it's linked: Chromium
  // revokes the extension's file access about 30 s after linking, once its
  // popup is out of sight, so linking waits until just before the recording.
  editor = await startEditor()
  await linkFile(chromium, tabsPath)
  // the options page's popup sends the script's messages. the picker needs it
  // on screen; then X moves it off, since Chromium keeps a window at least
  // half on screen.
  await x([
    'xdotool',
    'windowmove',
    await findWin('^Linear Tabs v'),
    String(screenW + 100),
    '0'
  ])
  await openInEditor()
  await Bun.sleep(1000)

  ffmpeg = Bun.spawn(
    [
      'env',
      '--ignore-environment',
      `HOME=${work}`,
      'ffmpeg',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'x11grab',
      '-draw_mouse',
      '0', // clicks show as key labels instead.
      '-framerate',
      String(fps),
      '-video_size',
      `${screenW}x${screenH}`,
      '-i',
      display,
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-qp',
      '0',
      `${work}raw.mkv`
    ],
    {stdin: 'pipe', stdout: 'ignore', stderr: 'ignore'}
  )
  recordStart = performance.now()
  await Bun.sleep(1500) // x11grab's first frame comes a moment after spawn.
  const start = now()

  // 1: what it is.
  caption('Your tabs, as one plaintext file.')
  await Bun.sleep(2000)
  mark('1-intro')
  await Bun.sleep(1500)

  // 2: edit the file, and the browser follows.
  caption('Add a group to the file and save it…')
  await click(paneW + paneW / 2, paneH / 2, 'editor', 'Click the file')
  await Bun.sleep(200)
  // the file ends in a newline, so the end is an empty line.
  await press('ctrl+End', 'Ctrl+End', 'editor')
  await type('Trip')
  await press('Return', '⏎', 'editor')
  await type('  https://flights.example.com/')
  await press('Return', '⏎', 'editor')
  await type('  https://hotels.example.com/')
  mark('2-typing')
  await Bun.sleep(300)
  await clickEditor('file', 'Click File')
  await Bun.sleep(500)
  // a beat on Save, highlighted, so the viewer sees what's chosen.
  const [saveX, saveY] = editorAt.fileSave
  await move(paneW + saveX, saveY, 600)
  await Bun.sleep(500)
  await clickHere('editor', 'Click Save')
  await waitFor(
    async () =>
      (await Bun.file(tabsPath).text()).includes('hotels') || undefined,
    'the editor to save'
  )
  await Bun.sleep(700)
  caption('…And the browser syncs.')
  await click(paneW / 2, paneH / 2, 'browser', 'Click the browser')
  await waitForTabs(chromium, tabs =>
    tabs.some(tab => tab.endsWith('hotels.example.com/'))
  )
  await Bun.sleep(800)
  // the new tabs open in the background, so this shows one; otherwise only
  // the small tab strip changes.
  await click(...flightsAt, 'browser', 'Click Flights')
  const browser = chromium
  await waitFor(
    async () =>
      (await browser.evalWorker(
        `chrome.tabs.query({active: true, windowType: 'normal'}).then(([tab]) => tab.url.startsWith('https://flights.'))`
      )) || undefined,
    'the Flights tab to show'
  )
  await move(paneW / 2, paneH / 2, 500) // off the strip, so no hover card.
  await Bun.sleep(1000)
  mark('3-applied')
  await still(`${work}strip.png`) // for measuring the tab strip.
  await Bun.sleep(500)

  // 3: change the browser, and the file follows.
  caption('Close a tab, and its line leaves the file.')
  await closeTab(chromium, 'https://recipes.example.com/bread')
  await waitFor(
    async () =>
      !(await Bun.file(tabsPath).text()).includes('/bread') || undefined,
    'the closed tab to leave the file'
  )
  // the editor reloads a saved file by itself, after its file watcher fires.
  await Bun.sleep(1000)
  mark('4-closed')
  await Bun.sleep(2000) // time to take in the result before the card.
  endCaption()
  const end = now()
  console.info(await Bun.file(tabsPath).text())

  void ffmpeg.stdin.write('q') // ends the recording cleanly.
  await ffmpeg.stdin.end()
  await ffmpeg.exited
  ffmpeg = undefined

  await Bun.write(
    `${work}card.jpg`,
    await chromium.renderHTML(await cardHTML(), screenW, screenH)
  )
  await Bun.write(`${work}captions.ass`, ass(start))
  await compose(start, end)
} finally {
  ffmpeg?.kill()
  await ffmpeg?.exited
  editor?.kill()
  await editor?.exited
  await killEditorTree()
  if (chromium) await chromium[Symbol.asyncDispose]()
  xvfb.kill()
  await xvfb.exited
}
if (!process.argv.includes('--keep-work'))
  await rm(work, {recursive: true, force: true})

/** seconds since the recording began. */
function now(): number {
  return (performance.now() - recordStart) / 1000
}

/** ends the current caption and shows the next, until the next call. */
function caption(text: string): void {
  endCaption()
  captions.push({start: now(), end: Infinity, text})
}

function endCaption(): void {
  const last = captions.at(-1)
  if (last && last.end === Infinity) last.end = now()
}

function mark(name: string): void {
  marks.push({name, at: now()})
}

/** pins linear-tabs' toolbar button, so the video shows it. */
async function pinToToolbar(chromium: Chromium): Promise<void> {
  const page = await chromium.openPage('chrome://extensions/')
  await chromium.evalIn(
    page,
    `chrome.developerPrivate.updateExtensionConfiguration({extensionId: '${chromium.extensionID}', pinnedToToolbar: true})`
  )
  await chromium.closePage('chrome://extensions/')
}

/** opens the made-up tabs the video starts with, before any file is linked. */
async function setUpTabs(chromium: Chromium): Promise<void> {
  await chromium.evalWorker(`(async () => {
    const [win] = await chrome.windows.getAll({windowTypes: ['normal']})
    const [first] = await chrome.tabs.query({windowId: win.id})
    await chrome.tabs.update(first.id, {url: 'https://mail.example.com/'})
    const soup = await chrome.tabs.create({windowId: win.id, url: 'https://recipes.example.com/soup'})
    const bread = await chrome.tabs.create({windowId: win.id, url: 'https://recipes.example.com/bread'})
    await chrome.tabs.create({windowId: win.id, url: 'https://news.example.com/', active: true})
    const group = await chrome.tabs.group({tabIds: [soup.id, bread.id], createProperties: {windowId: win.id}})
    await chrome.tabGroups.update(group, {title: 'Recipes', color: 'green'})
  })()`)
  await waitForTabs(chromium, tabs => tabs.length === 4)
}

/**
 * links a new file through Create File…'s real picker, a GTK dialog on the
 * hidden screen, typed into with xdotool.
 */
async function linkFile(chromium: Chromium, path: string): Promise<void> {
  await chromium.click(chromium.page, '#create')
  // Chromium titles the save dialog with its warning, not "Save".
  const dialog = await findWin('Save|edits you make')
  await x(['xdotool', 'windowfocus', '--sync', dialog])
  await x(['xdotool', 'key', 'ctrl+a'])
  await x(['xdotool', 'type', '--delay', '10', path])
  // Return doesn't reach GTK's Save from xdotool, so this clicks it, at the
  // dialog's bottom right.
  const geometry = await xOut([
    'xdotool',
    'getwindowgeometry',
    '--shell',
    dialog
  ])
  const [w, h] = ['WIDTH', 'HEIGHT'].map(k =>
    Number(RegExp(`${k}=(\\d+)`).exec(geometry)?.[1])
  )
  // GTK takes a click only once the pointer has entered the button, so this
  // hovers first and clicks until the dialog closes.
  await x([
    'xdotool',
    'mousemove',
    '--window',
    dialog,
    String(w! - 50),
    String(h! - 24)
  ])
  await waitFor(async () => {
    await Bun.sleep(300)
    await x(['xdotool', 'click', '1'])
    await Bun.sleep(300)
    return !(await hasWin('Save|edits you make')) || undefined
  }, 'the save dialog to close')
  // Chromium then asks for access, and the file links only once it's allowed.
  const everyVisit = 'Allow on every visit'
  await waitFor(
    async () =>
      (await readPromptButtons(chromium)).some(
        button => button.text === everyVisit
      ) || undefined,
    'the access prompt'
  )
  await clickPromptButton(
    chromium,
    {
      click: async (toX, toY) =>
        await x(['xdotool', 'mousemove', `${toX}`, `${toY}`, 'click', '1'])
    },
    everyVisit
  )
  await waitFor(async () => {
    const file = Bun.file(path)
    return ((await file.exists()) && file.size > 0) || undefined
  }, 'the browser to fill the file')
}

/**
 * VS Code on the file on the right half, with a light theme, a large font, and
 * no extras (tabs, minimap, status bar, line numbers, auto-indent), so typed
 * lines land as typed. setup happens before the recording.
 */
async function startEditor(): Promise<Bun.Subprocess> {
  for (const dir of ['config', 'data', 'cache', 'state', 'run', 'code/User'])
    await mkdir(`${work}${dir}/`, {recursive: true, mode: 0o700})
  await Bun.write(
    `${work}code/User/settings.json`,
    JSON.stringify(
      {
        // no network chatter or prompts on camera.
        'update.mode': 'none',
        'telemetry.telemetryLevel': 'off',
        'extensions.autoCheckUpdates': false,
        'extensions.autoUpdate': false,
        'extensions.ignoreRecommendations': true,
        'workbench.enableExperiments': false,
        'workbench.startupEditor': 'none',
        'workbench.tips.enabled': false,
        'security.workspace.trust.enabled': false,
        'chat.disableAIFeatures': true,
        'git.enabled': false,
        'npm.fetchOnlinePackageInfo': false,
        'window.restoreWindows': 'none',
        // a plain window: the File menu in the title bar, and the file's name
        // and unsaved dot in the title instead of a tab with its full path.
        'workbench.colorTheme': 'Default Light Modern',
        'window.titleBarStyle': 'custom',
        'window.menuBarVisibility': 'classic',
        'window.commandCenter': false,
        'window.title': '${dirty}${activeEditorShort}',
        'workbench.layoutControl.enabled': false,
        'workbench.activityBar.location': 'hidden',
        'workbench.statusBar.visible': false,
        'workbench.editor.showTabs': 'none',
        'breadcrumbs.enabled': false,
        'editor.minimap.enabled': false,
        'editor.fontSize': 19,
        'editor.lineNumbers': 'off',
        'editor.glyphMargin': false,
        'editor.folding': false,
        'editor.renderLineHighlight': 'none',
        'editor.occurrencesHighlight': 'off',
        'editor.selectionHighlight': false,
        'editor.guides.indentation': false,
        'editor.stickyScroll.enabled': false,
        'editor.links': false,
        'editor.unicodeHighlight.ambiguousCharacters': false,
        // typed lines land as typed, and only the save button writes.
        'editor.autoIndent': 'none',
        'editor.detectIndentation': false,
        // Return took a suggested word instead of starting a new line.
        'editor.quickSuggestions': false,
        'files.autoSave': 'off',
        'files.autoGuessEncoding': false
      },
      undefined,
      2
    )
  )
  // a bus with no service folders, so nothing activates on it: no portals,
  // gvfs, keyring, or accessibility bus.
  await Bun.write(
    `${work}bus.conf`,
    `<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN" "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig>
  <type>session</type>
  <listen>unix:dir=${work}run</listen>
  <auth>EXTERNAL</auth>
  <policy context="default">
    <allow send_destination="*" eavesdrop="true"/>
    <allow eavesdrop="true"/>
    <allow own="*"/>
  </policy>
</busconfig>
`
  )
  const proc = Bun.spawn(
    [
      ...editorEnv(),
      'dbus-run-session',
      `--config-file=${work}bus.conf`,
      '--',
      ...editorCmd(),
      '--disable-workspace-trust',
      '--skip-welcome',
      '--skip-release-notes',
      '--disable-telemetry',
      '--disable-updates',
      '--disable-crash-reporter',
      '--disable-gpu', // Xvfb has no GPU.
      '--new-window',
      '--wait' // so the process lives as long as the window.
    ],
    {cwd: `${work}home`, stdout: 'ignore', stderr: 'ignore'}
  )
  // no file open yet, so no title to find it by.
  const win = await waitFor(
    async () =>
      (
        await xOut(['xdotool', 'search', '--onlyvisible', '--class', 'code'])
      ).split('\n')[0] || undefined,
    'the editor window'
  )
  await x(['xdotool', 'windowsize', win, String(paneW), String(paneH)])
  await x(['xdotool', 'windowmove', win, String(paneW), '0'])
  await x([
    'xdotool',
    'mousemove',
    String(paneW + paneW / 2),
    String(paneH / 2)
  ])
  return proc
}

/** opens the file in the running editor, which takes a second. */
async function openInEditor(): Promise<void> {
  const proc = Bun.spawn(
    [...editorEnv(), ...editorCmd(), '--reuse-window', 'linear.tabs'],
    {cwd: `${work}home`, stdout: 'ignore', stderr: 'ignore'}
  )
  await proc.exited
  await findWin(String.raw`^linear\.tabs$`)
}

/** the editor's sandbox: throwaway home and data folders, and a private bus. */
function editorEnv(): string[] {
  return [
    'env',
    '--ignore-environment',
    `HOME=${work}home`,
    `XDG_CONFIG_HOME=${work}config`,
    `XDG_DATA_HOME=${work}data`,
    `XDG_CACHE_HOME=${work}cache`,
    `XDG_STATE_HOME=${work}state`,
    `XDG_RUNTIME_DIR=${work}run`,
    'GSETTINGS_BACKEND=memory', // never the owner's dconf.
    `DISPLAY=${display}`,
    'PATH=/usr/bin:/bin'
  ]
}

/** VS Code with a throwaway profile. */
function editorCmd(): string[] {
  return [
    'code-insiders',
    `--user-data-dir=${work}code`,
    `--extensions-dir=${work}code-extensions`,
    '--password-store=basic' // never the keyring.
  ]
}

/** clicks one of the editor's controls, as a person does. */
async function clickEditor(
  control: keyof typeof editorAt,
  label: string
): Promise<void> {
  const [l, top] = editorAt[control]
  await click(paneW + l, top, 'editor', label)
}

/**
 * stops everything on the editor's private bus, found by its runtime folder
 * in their environments, should any outlive the bus.
 */
async function killEditorTree(): Promise<void> {
  const marker = `XDG_RUNTIME_DIR=${work}run`
  for (const pid of await Array.fromAsync(
    new Bun.Glob('[0-9]*').scan({cwd: '/proc', onlyFiles: false})
  )) {
    const environ = await Bun.file(`/proc/${pid}/environ`)
      .text()
      .catch(() => '')
    // a process gone since the scan throws, which is fine.
    if (environ.split('\0').includes(marker))
      await Bun.$`kill ${pid}`.nothrow().quiet()
  }
}

/** closes a tab by clicking its X in the tab strip, as a person does. */
async function closeTab(chromium: Chromium, url: string): Promise<void> {
  const [toX, toY] = breadCloseAt
  await move(toX, toY, 600)
  await Bun.sleep(400) // the X shows on hover.
  await clickHere('browser', 'Click ✕ on Bread')
  await waitForTabs(chromium, tabs => !tabs.some(tab => tab.endsWith(url)))
  // off the strip, so no tab's hover card covers the page.
  await move(paneW / 2, paneH / 2, 500)
}

/** waits until the browser's tabs, as e2e's tabs() lists them, pass. */
async function waitForTabs(
  chromium: Chromium,
  check: (tabs: readonly string[]) => boolean
): Promise<void> {
  await waitFor(
    async () => check((await chromium.tabs()).flat()) || undefined,
    'the browser tabs'
  )
}

async function press(key: string, label: string, pane: Pane): Promise<void> {
  keys.push({at: now(), label, pane, typed: false, click: false})
  await x(['xdotool', 'key', key])
  await Bun.sleep(220)
}

/** types at a human pace, a key at a time, each logged as it's sent. */
async function type(text: string): Promise<void> {
  for (const char of text) {
    keys.push({
      at: now(),
      label: char,
      pane: 'editor',
      typed: true,
      click: false
    })
    await x(['xdotool', 'type', '--', char])
    await Bun.sleep(35 + Math.random() * 40)
  }
}

/** glides the pointer to a point, as a hand would. */
async function move(toX: number, toY: number, millis: number): Promise<void> {
  const from = await xOut(['xdotool', 'getmouselocation', '--shell'])
  const [fromX, fromY] = ['X', 'Y'].map(k =>
    Number(RegExp(`^${k}=(\\d+)`, 'm').exec(from)?.[1])
  )
  const steps = Math.max(1, Math.round(millis / 20))
  for (let i = 1; i <= steps; i++) {
    const frac = (1 - Math.cos((Math.PI * i) / steps)) / 2 // eases in and out.
    await x([
      'xdotool',
      'mousemove',
      String(Math.round(fromX! + (toX - fromX!) * frac)),
      String(Math.round(fromY! + (toY - fromY!) * frac))
    ])
    await Bun.sleep(millis / steps)
  }
}

async function click(
  toX: number,
  toY: number,
  pane: Pane,
  label: string
): Promise<void> {
  await move(toX, toY, 600)
  await clickHere(pane, label)
}

/** clicks where the pointer is, labeled with what's clicked. */
async function clickHere(pane: Pane, label: string): Promise<void> {
  keys.push({at: now(), label, pane, typed: false, click: true})
  await x(['xdotool', 'click', '1'])
}

/** the first visible window whose name matches. */
async function findWin(name: string): Promise<string> {
  return await waitFor(
    async () =>
      (
        await xOut(['xdotool', 'search', '--onlyvisible', '--name', name])
      ).split('\n')[0] || undefined,
    `a window named ${name}`
  )
}

async function hasWin(name: string): Promise<boolean> {
  return await xOut(['xdotool', 'search', '--onlyvisible', '--name', name])
    .then(found => found !== '')
    .catch(() => false) // xdotool exits 1 when none match.
}

/** starts an X program on the hidden screen, with an empty environment. */
function spawnX(cmd: readonly string[]): Bun.Subprocess {
  return Bun.spawn(
    [
      'env',
      '--ignore-environment',
      `HOME=${work}`,
      `DISPLAY=${display}`,
      ...cmd
    ],
    {cwd: work, stdout: 'ignore', stderr: 'ignore'}
  )
}

async function x(cmd: readonly string[]): Promise<void> {
  await xOut(cmd)
}

async function xOut(cmd: readonly string[]): Promise<string> {
  const proc = Bun.spawn(
    [
      'env',
      '--ignore-environment',
      `HOME=${work}`,
      `DISPLAY=${display}`,
      ...cmd
    ],
    {cwd: work, stdout: 'pipe', stderr: 'pipe'}
  )
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited
  ])
  if (code) throw Error(`${cmd.join(' ')}: exit ${code}: ${stderr}`)
  return stdout.trim()
}

/** a PNG of the whole hidden screen. */
async function still(path: string): Promise<void> {
  await x([
    'ffmpeg',
    '-loglevel',
    'error',
    '-y',
    '-f',
    'x11grab',
    '-video_size',
    `${screenW}x${screenH}`,
    '-i',
    display,
    '-frames:v',
    '1',
    path
  ])
}

/** the closing card: icon, name, the line, and the URL. */
async function cardHTML(): Promise<string> {
  const icon = (await Bun.file('public/icon-128.png').bytes()).toBase64()
  return `<div style="width: ${screenW}px; height: ${screenH}px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 28px; background: white; color: ${ink}; font-family: 'DejaVu Sans', sans-serif">
    <img src="data:image/png;base64,${icon}" width="256" height="256" style="image-rendering: pixelated" alt="">
    <div style="font-size: 88px; font-weight: 700">Linear Tabs</div>
    <div style="font-size: 48px">Your tabs, as one plaintext file.</div>
    <div style="font-size: 40px; color: #59636e">github.com/oidoid/linear-tabs</div>
  </div>`
}

/** the captions and key labels as ASS subtitles, times shifted by start. */
function ass(start: number): string {
  const time = (sec: number): string => {
    const cs = Math.max(0, Math.round((sec - start) * 100))
    const h = Math.floor(cs / 360_000)
    const m = String(Math.floor(cs / 6000) % 60).padStart(2, '0')
    const s = String(Math.floor(cs / 100) % 60).padStart(2, '0')
    return `${h}:${m}:${s}.${String(cs % 100).padStart(2, '0')}`
  }
  const escape = (text: string): string =>
    text.replaceAll('\\', '\\\\').replaceAll('{', '\\{').replaceAll('}', '\\}')
  const lines = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${screenW}`,
    `PlayResY: ${screenH}`,
    'WrapStyle: 2',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    // colors are &HAABBGGRR.
    'Style: Caption,DejaVu Sans,48,&H0028231F,&H0028231F,&H00FFFFFF,&H00FFFFFF,0,0,0,0,100,100,0,0,1,0,0,5,40,40,0,1',
    'Style: Key,DejaVu Sans Mono,36,&H00FFFFFF,&H00FFFFFF,&H1028231F,&H1028231F,1,0,0,0,100,100,0,0,3,14,0,2,40,40,0,1',
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text'
  ]
  for (const cap of captions)
    lines.push(
      `Dialogue: 0,${time(cap.start)},${time(cap.end)},Caption,,0,0,0,,{\\pos(${screenW / 2},${screenH - 55})}${escape(cap.text)}`
    )
  // each key shows with the run of keys before it, like a keycast: a run
  // ends at a pause, a change of pane, or a click, which stands alone.
  let run: KeyEvent[] = []
  for (const [i, key] of keys.entries()) {
    const prev = run.at(-1)
    if (
      !prev ||
      key.at - prev.at > keyHoldSec ||
      key.pane !== prev.pane ||
      key.click ||
      prev.click
    )
      run = []
    run.push(key)
    const next = keys[i + 1]
    const holdUntil = key.at + keyHoldSec
    const end =
      next && next.pane === key.pane && next.at < holdUntil
        ? next.at
        : holdUntil
    const paneX = key.pane === 'browser' ? paneW / 2 : paneW + paneW / 2
    lines.push(
      `Dialogue: 1,${time(key.at)},${time(end)},Key,,0,0,0,,{\\an5\\pos(${paneX},${paneH + 55})}${escape(keycast(run))}`
    )
  }
  return `${lines.join('\n')}\n`
}

/** a run of keys as one label: typed text runs together, keys stand apart. */
function keycast(run: readonly KeyEvent[]): string {
  let text = ''
  for (const [i, key] of run.entries()) {
    if (i && !(key.typed && run[i - 1]!.typed)) text += ' '
    text += key.typed && key.label === ' ' ? '␣' : key.label
  }
  const max = 34
  return text.length > max ? `…${text.slice(-max + 1)}` : text
}

/**
 * cuts the recording to its beats, burns in the band, captions, and keys,
 * adds the end card, and writes the full-quality and compressed videos and
 * the stills.
 */
async function compose(start: number, end: number): Promise<void> {
  const len = end - start
  const filter = [
    `[0:v]trim=start=${start.toFixed(3)}:end=${end.toFixed(3)},setpts=PTS-STARTPTS,` +
      `drawbox=x=0:y=${paneH}:w=${screenW}:h=${bandH}:color=white:t=fill,` +
      `drawbox=x=0:y=${paneH}:w=${screenW}:h=2:color=0xd1d9e0:t=fill,` +
      `subtitles=${work}captions.ass,fps=${fps},settb=1/${fps},format=yuv420p,setsar=1[rec]`,
    `[1:v]fps=${fps},settb=1/${fps},format=yuv420p,setsar=1[card]`,
    `[rec][card]xfade=transition=fade:duration=0.5:offset=${(len - 0.5).toFixed(3)}[v]`
  ].join(';')
  const full = `${out}linear-tabs-demo.mp4`
  const small = `${out}linear-tabs-demo-small.mp4`
  await Bun.$`ffmpeg -loglevel error -y -i ${`${work}raw.mkv`} -loop 1 -framerate ${fps} -t ${cardSec + 0.5} -i ${`${work}card.jpg`} -filter_complex ${filter} -map [v] -r ${fps} -c:v libx264 -preset slow -crf 12 -pix_fmt yuv420p -movflags +faststart ${full}`
  await Bun.$`ffmpeg -loglevel error -y -i ${full} -c:v libx264 -preset slow -crf 26 -maxrate 1500k -bufsize 3000k -pix_fmt yuv420p -movflags +faststart ${small}`
  for (const {name, at} of [...marks, {name: '5-card', at: end + 2}])
    await Bun.$`ffmpeg -loglevel error -y -ss ${(at - start).toFixed(3)} -i ${full} -frames:v 1 ${`${out}still-${name}.png`}`
  console.info(`${full}\n${small}`)
}
