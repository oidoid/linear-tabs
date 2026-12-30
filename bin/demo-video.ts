#!/usr/bin/env bun
// records the store's demo video, per store/listing.md's Demo Video: Chromium
// with linear-tabs and VS Code, on a hidden Xvfb screen. the two are recorded,
// then drawn as windows on a desktop, with every key and click labeled and
// heard. usage: `demo-video.ts [--out=dir/]`. the videos and stills land in the
// folder, a new one in the OS temp folder by default.
//
// store/narration/ holds the script, a clip for each of its lines, and the
// keyboard's sound. each beat lasts at least as long as its clip, and its actions land on
// the words that name them, at times measured in the clip. so after replacing a
// clip with a new take, check its beat's times.
//
// every program starts with an empty environment besides DISPLAY (`env
// --ignore-environment`): no WAYLAND_DISPLAY, or Chromium draws on the
// owner's desktop, and no session bus, or its file picker opens there through
// the desktop portal. the editor gets a private bus that starts no services,
// a throwaway profile and data folders, and a plaintext password store, so
// it never touches the owner's keyring. copy and paste use the hidden screen's
// own clipboard.
import {mkdir, mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Chromium, waitFor} from '../src/test/e2e/chromium.ts'
import {HiddenDisplay} from '../src/test/e2e/hidden-display.ts'
import {
  clickPromptButton,
  nativePromptsArg,
  readPromptButtons
} from '../src/test/e2e/native-prompts.ts'
import {
  activeURL,
  findTitle,
  groupName,
  keptURLs,
  linksText,
  mapPage,
  pageHTML,
  startPages,
  tripPages
} from './demo-pages.ts'
import {
  browserScale,
  drawScene,
  ease,
  editorScale,
  type Log,
  type Point,
  sceneAt,
  sceneHTML,
  screenRects,
  toScreen,
  videoH,
  videoW,
  type Win,
  winRects,
  wins
} from './demo-scene.ts'
import {
  type Clip,
  cutPresses,
  mix,
  sampleRate,
  type Sound,
  toWAV
} from './demo-sound.ts'

/** a line of the script. */
type Line = {
  /** its clip's name, and its beat's. */
  name: string
  /** what's said, as captions, by when each starts in the clip. */
  captions: {[sec: number]: string}
}

const narrationDir: string = 'store/narration/'
/** quiet after a line, before the next beat. */
const pauseSec: number = 0.25
/** how loud the narration is made. */
const narrationLUFS: number = -16
const fps: number = 30
/**
 * browsers drawing frames at once. not tabs of one, since captures of tabs
 * in the background can hang.
 */
const drawers: number = 8
/** how long the end card stays after its line. */
const cardPauseSec: number = 1.2
/** how long a click takes to get to, and to press once there. */
const moveMillis: number = 600
const settleMillis: number = 100
const clickLeadSec: number = (moveMillis + settleMillis) / 1000

/**
 * the editor is native, with no DOM to ask, so these are measured from stills,
 * from its window's top left: the first line's middle, a line's height, and
 * where lines start, then its menu.
 */
const editorLines = {x: 24, y: 67, h: 25 * editorScale} as const
const editorMenu = {file: {x: 26, y: 20}, save: {x: 70, y: 622}} as const
/** places with nothing to click, to focus a window. */
const idleAt = {
  browser: {x: 620, y: 182},
  editor: {x: 1780, y: 780}
} as const satisfies {readonly [win: string]: Point}
/** the editor's window, for the title it's found by. */
const tabsFilename: string = 'linear.tabs'

/** the hidden screen's width, up to the editor, the last window on it. */
const recordW: number = screenRects.editor.x + screenRects.editor.w
/** its height, down to the bottom of the editor, the tallest window. */
const recordH: number = screenRects.editor.h

/** a line of the script being said: when its clip starts, and it's over. */
type Beat = {name: string; at: number; clipAt: number; until: number}

const outDir = readFlag('out')
const out = outDir ?? `${await mkdtemp(join(tmpdir(), 'linear-tabs-demo-'))}/`
await mkdir(out, {recursive: true})
const work = `${await mkdtemp(`${out}work-`)}/`
const script = (await Bun.file(
  `${narrationDir}script.json`
).json()) as readonly Line[]
const narration = await readNarration()
const log: Log = {
  stacks: [],
  pointers: [],
  titles: [],
  captions: [],
  keys: [],
  cardAt: 0
}
const sounds: Sound[] = []
const clips: Clip[] = []
const beats: Beat[] = []
/** moments to take stills at, in seconds since the video began. */
const marks: {name: string; at: number}[] = []
/** when the browser shows its frame from the start of the span instead. */
const hold = {from: 0, until: 0}
/** when the video began, in seconds since the epoch. */
let start = epochSec()

await Bun.$`./bin/build.ts`
await using display = await HiddenDisplay.new({
  // room under the windows for the options page's.
  w: recordW,
  h: recordH + 1200
})
console.info(`recording on hidden display ${display.name} into ${out}`)
let editor: Bun.Subprocess | undefined
let editorWin = ''
let browserWin = ''
let ffmpeg: Bun.Subprocess<'pipe', 'ignore', 'inherit'> | undefined
try {
  await using chromium = await Chromium.launch({
    display: display.name,
    args: [
      nativePromptsArg,
      '--password-store=basic',
      `--force-device-scale-factor=${browserScale}`,
      '--disable-sync',
      '--hide-crash-restore-bubble'
    ]
  })
  browserWin = await findWin('Chromium$')
  await placeWin(browserWin, 'browser')
  await chromium.servePages(findTitle, pageHTML)
  await pinToToolbar(chromium)
  await setUpTabs(chromium)
  // in the editor's throwaway home folder.
  const tabsPath = `${work}home/${tabsFilename}`
  await mkdir(`${work}home/`)
  // the editor starts first, and opens the file once it's linked: Chromium
  // revokes the extension's file access about 30 s after linking, once its
  // popup is out of sight, so linking waits until just before the recording.
  editor = await startEditor()
  await copyInEditor(linksText)
  await linkFile(chromium, tabsPath)
  editorWin = await openInEditor(tabsFilename)
  await Bun.sleep(1000)

  ffmpeg = record(`${work}raw.mkv`)
  await Bun.sleep(1500) // x11grab's first frame comes a moment after spawn.
  start = epochSec()
  log.pointers.push({at: 0, x: 940, y: 860})
  log.stacks.push({at: 0, wins: ['browser', 'editor']})
  await logTitle('editor', editorWin)

  // each action's time is in its beat's clip, on the words that name it.
  // 1: what it is.
  startBeat()
  await cue(0.4)
  await move({x: 480, y: 480}, 900)
  await clickAt(3.7, 'editor', 'the editor', idleAt.editor)
  mark('1-tabs')
  await endBeat()

  // 2: open a tab, and its line shows in the file.
  startBeat()
  const link = await findPoint(chromium, activeURL, 'a', 'browser')
  await clickAt(2, 'browser', `Open the ${mapPage.title}`, link)
  await waitFor(
    async () =>
      (await Bun.file(tabsPath).text()).includes(mapPage.url) || undefined,
    'the new tab in the file'
  )
  const mapLine = keptURLs.indexOf(mapPage.url)
  await move(lineAt(mapLine, 700), moveMillis)
  await cue(4.2)
  mark('2-sync')
  await endBeat()

  // 3: delete lines, and Linear Tabs asks before it closes that many tabs.
  startBeat()
  await clickAt(
    1.1,
    'editor',
    `line ${keptURLs.length + 1}`,
    lineAt(keptURLs.length)
  )
  await cue(1.9)
  await chord('ctrl+shift', 'End', 'Ctrl+Shift+End')
  await cue(2.6)
  mark('3-select')
  await press('Delete', 'Delete')
  await saveByMenu(3.6, 4.4, tabsPath, text => !text.includes('lamps'))
  await click('browser', 'the browser', idleAt.browser)
  const prompt = await showPrompt()
  await waitUntil(now() + 1.2)

  // 4: say yes, and they close.
  startBeat()
  mark('4-prompt', 0.3)
  const apply = await findPoint(chromium, 'prompt.html', '#yes', 'prompt')
  await clickAt(0.75, 'prompt', 'Apply', apply)
  await hidePrompt(prompt)
  await waitForTabs(chromium, keptURLs)
  await cue(2.4)
  mark('4-gone')
  await endBeat()

  // 5: add a group, and it opens.
  startBeat()
  await clickAt(
    0.75,
    'editor',
    `line ${keptURLs.length + 1}`,
    lineAt(keptURLs.length)
  )
  await type(groupName)
  await press('Return', '⏎')
  await cue(1.8)
  await chord('ctrl', 'v', 'Ctrl+V')
  await Bun.sleep(300)
  mark('5-paste')
  await saveByMenu(2.95, 3.6, tabsPath, text => text.endsWith(linksText))
  await click('browser', 'the browser', idleAt.browser)
  const tripURLs = tripPages.map(page => page.url)
  await waitForTabs(chromium, [...keptURLs, ...tripURLs])
  await Bun.sleep(1200)
  mark('5-group')
  await endBeat()

  // 6: sort the lines, and the tabs move. it's quick to say, so the lines are
  // selected first.
  startBeat(1.5)
  await click('editor', `line ${keptURLs.length + 1}`, lineAt(keptURLs.length))
  await chord('ctrl+shift', 'Home', 'Ctrl+Shift+Home')
  await cue(-0.4)
  await chord('ctrl+shift', 'p', 'Ctrl+Shift+P')
  await cue(0)
  await type('sort lines')
  await cue(1)
  mark('6-command')
  await press('Return', '⏎')
  await cue(1.5)
  const sorted = keptURLs.toSorted()
  await save(
    tabsPath,
    text => text.startsWith(sorted[0]!),
    async () => await chord('ctrl', 's', 'Ctrl+S')
  )
  await click('browser', 'the browser', idleAt.browser)
  await waitForTabs(chromium, [...sorted, ...tripURLs])
  await Bun.sleep(1000)
  mark('6-sorted')
  await endBeat()

  // 7: both windows, one after the other.
  startBeat()
  await clickAt(1.3, 'browser', 'the browser', {x: 720, y: 182})
  await clickAt(2.4, 'editor', 'the editor', idleAt.editor)
  mark('7-switch')
  await endBeat()

  // 8: the end card.
  log.cardAt = now()
  startBeat()
  mark('8-end', 1.5)
  const last = beats.at(-1)!
  last.until += cardPauseSec
  const end = last.until
  console.info(await Bun.file(tabsPath).text())
  // the card covers the windows once it's in.
  await Bun.sleep(1000)
  void ffmpeg.stdin.write('q') // ends the recording cleanly.
  await ffmpeg.stdin.end()
  await ffmpeg.exited
  ffmpeg = undefined
  await compose(end)
} finally {
  ffmpeg?.kill()
  await ffmpeg?.exited
  editor?.kill()
  await editor?.exited
  await killEditorTree()
}
if (!process.argv.includes('--keep-work'))
  await rm(work, {recursive: true, force: true})

/** a folder flag's path, ending in a slash. */
function readFlag(name: string): string | undefined {
  return process.argv
    .find(arg => arg.startsWith(`--${name}=`))
    ?.slice(`--${name}=`.length)
    .replace(/\/?$/, '/')
}

/**
 * each script line's clip, cleaned: its clipped peaks redrawn, the rumble and
 * room noise cut, and all at the same loudness.
 */
async function readNarration(): Promise<Float32Array[]> {
  return await Promise.all(
    script.map(async ({name}) => {
      const path = `${narrationDir}${name}.flac`
      const clean = 'adeclip,highpass=f=90,afftdn=nr=12:nf=-45'
      // printed last, as "I: -15.3 LUFS".
      const {stderr} =
        await Bun.$`ffmpeg -hide_banner -i ${path} -af ${`${clean},ebur128`} -f null -`.quiet()
      const lufs = [...stderr.toString().matchAll(/I: +(-[\d.]+) LUFS/g)].at(-1)
      if (!lufs) throw Error(`no loudness for ${path}`)
      const gain = narrationLUFS - Number(lufs[1])
      return await readSamples(
        path,
        `${clean},volume=${gain}dB,alimiter=limit=0.84:level=false`
      )
    })
  )
}

/** an audio file's samples, filtered by ffmpeg. */
async function readSamples(
  path: string,
  filter: string
): Promise<Float32Array> {
  return new Float32Array(
    await Bun.$`ffmpeg -loglevel error -i ${path} -af ${filter} -ac 1 -ar ${sampleRate} -f f32le -`.arrayBuffer()
  )
}

function epochSec(): number {
  return (performance.timeOrigin + performance.now()) / 1000
}

/** seconds since the video began. */
function now(): number {
  return epochSec() - start
}

async function waitUntil(sec: number): Promise<void> {
  await Bun.sleep(Math.max(0, sec - now()) * 1000)
}

/**
 * says and shows the next line of the script, after a lead for what has to
 * happen before the words.
 */
function startBeat(leadSec: number = 0): void {
  const i = beats.length
  const line = script[i]!
  const samples = narration[i]!
  const at = now()
  const clipAt = at + leadSec
  clips.push({at: clipAt, samples})
  for (const [sec, text] of Object.entries(line.captions))
    log.captions.push({at: Number(sec) ? clipAt + Number(sec) : at, text})
  const last = beats.at(-1)
  if (last) last.until = at
  const until = clipAt + samples.length / sampleRate
  beats.push({name: line.name, at, clipAt, until})
}

/** waits until a time in the beat's clip. */
async function cue(sec: number): Promise<void> {
  await waitUntil(beats.at(-1)!.clipAt + sec)
}

/** logs a window's title. the editor's marks an unsaved file. */
async function logTitle(win: Win, id: string): Promise<void> {
  const at = now()
  log.titles.push({
    at,
    win,
    text: await xOut(['xdotool', 'getwindowname', id])
  })
}

/** waits for the beat's line to finish, if its action was quicker. */
async function endBeat(): Promise<void> {
  await waitUntil(beats.at(-1)!.until + pauseSec)
}

/** marks now for a still, less a moment, so it shows nothing that's next. */
function mark(name: string, inSec: number = -0.1): void {
  marks.push({name, at: now() + inSec})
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
  const urls = startPages.map(page => page.url)
  await chromium.evalWorker(`(async () => {
    const urls = ${JSON.stringify(urls)}
    const [win] = await chrome.windows.getAll({windowTypes: ['normal']})
    const [first] = await chrome.tabs.query({windowId: win.id})
    await chrome.tabs.update(first.id, {url: urls[0]})
    for (const url of urls.slice(1))
      await chrome.tabs.create({windowId: win.id, url, active: url === ${JSON.stringify(activeURL)}})
  })()`)
  await waitForTabs(chromium, urls)
}

/** links a new file through Create File…'s real picker, on the hidden screen. */
async function linkFile(chromium: Chromium, path: string): Promise<void> {
  // the options page's popup sends the script's messages, and stays on screen,
  // under what's recorded.
  await x([
    'xdotool',
    'windowmove',
    await findWin('^Linear Tabs v'),
    '0',
    String(recordH + 20)
  ])
  await chromium.click(chromium.page, '#create')
  await display.pickFile(path, 'Save')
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
      // the prompt's place is in unscaled pixels.
      click: async (toX, toY) =>
        await display.click(
          Math.round(toX * browserScale),
          Math.round(toY * browserScale)
        )
    },
    everyVisit
  )
  await waitFor(async () => {
    const file = Bun.file(path)
    return ((await file.exists()) && file.size > 0) || undefined
  }, 'the browser to fill the file')
}

/** records the windows' part of the hidden screen, until q is written to it. */
function record(path: string): Bun.Subprocess<'pipe', 'ignore', 'inherit'> {
  return Bun.spawn(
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
      '0', // drawn with the desktop instead.
      '-framerate',
      String(fps),
      '-video_size',
      `${recordW}x${recordH}`,
      '-i',
      display.name,
      // keeps each frame's time on the clock, to line up with keys and clicks.
      '-copyts',
      '-c:v',
      'libx264rgb',
      '-preset',
      'ultrafast',
      '-qp',
      '0',
      path
    ],
    {stdin: 'pipe', stdout: 'ignore', stderr: 'inherit'}
  )
}

/**
 * VS Code with a light theme, a large font, and no extras (tabs, minimap,
 * status bar, line numbers, auto-indent), so pasted lines land as they are.
 * setup happens before the recording.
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
        // a plain window: just the menu, since the video draws its title bar.
        'workbench.colorTheme': 'Default Light Modern',
        'window.titleBarStyle': 'native',
        'window.menuBarVisibility': 'classic',
        'window.commandCenter': false,
        // its unsaved dot, name, and app, as by default.
        'window.title': '${dirty}${activeEditorShort}${separator}${appName}',
        'workbench.layoutControl.enabled': false,
        'workbench.activityBar.location': 'hidden',
        'workbench.statusBar.visible': false,
        'workbench.editor.showTabs': 'none',
        'workbench.editor.editorActionsLocation': 'hidden',
        'editor.scrollBeyondLastLine': false,
        'editor.scrollbar.vertical': 'hidden',
        'editor.scrollbar.horizontal': 'hidden',
        'editor.hideCursorInOverviewRuler': true,
        'editor.overviewRulerBorder': false,
        'editor.renderWhitespace': 'none',
        'breadcrumbs.enabled': false,
        'editor.minimap.enabled': false,
        'editor.fontSize': 21,
        'editor.lineHeight': editorLines.h / editorScale,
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
        // pasted lines land as they are, and only a save writes.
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
      `--force-device-scale-factor=${editorScale}`,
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
  await placeWin(win, 'editor')
  return proc
}

/**
 * opens a file from its home folder in the running editor, which takes a second.
 * returns the window's ID.
 */
async function openInEditor(name: string): Promise<string> {
  const proc = Bun.spawn(
    [...editorEnv(), ...editorCmd(), '--reuse-window', name],
    {cwd: `${work}home`, stdout: 'ignore', stderr: 'ignore'}
  )
  await proc.exited
  return await findWin(`^${name.replaceAll('.', String.raw`\.`)} - `)
}

/** copies text from another file in the editor, for the video to paste. */
async function copyInEditor(text: string): Promise<void> {
  await Bun.write(`${work}home/links.text`, text)
  await openInEditor('links.text')
  const {x: l, y: top, w, h} = screenRects.editor
  await display.click(l + w / 2, top + h / 2)
  await Bun.sleep(500)
  await x(['xdotool', 'key', 'ctrl+a'])
  await x(['xdotool', 'key', 'ctrl+c'])
  await Bun.sleep(500)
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
    `DISPLAY=${display.name}`,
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

/** waits until the browser has just these tabs, in order. */
async function waitForTabs(
  chromium: Chromium,
  urls: readonly string[]
): Promise<void> {
  await waitFor(
    async () => {
      const open = await chromium.evalWorker(
        `chrome.tabs.query({windowType: 'normal'}).then(tabs => tabs.filter(tab => tab.status === 'complete').map(tab => tab.url))`
      )
      return JSON.stringify(open) === JSON.stringify(urls) || undefined
    },
    `the tabs ${urls.join(' ')}`
  )
}

/** a place on a line of the file, from 0: its start, or further along. */
function lineAt(line: number, inX: number = 0): Point {
  const {x: l, y: top} = winRects.editor
  return {
    x: l + editorLines.x + inX,
    y: top + editorLines.y + line * editorLines.h
  }
}

/** the middle of an element on a page, on the desktop. */
async function findPoint(
  chromium: Chromium,
  url: string,
  selector: string,
  win: Win
): Promise<Point> {
  const point = (await chromium.evalIn(
    await chromium.attach(url),
    `(() => {
      const rect = document.querySelector('${selector}').getBoundingClientRect()
      return {
        x: rect.x + rect.width / 2 + (outerWidth - innerWidth) / 2,
        y: rect.y + rect.height / 2 + outerHeight - innerHeight
      }
    })()`
  )) as Point
  return {
    x: winRects[win].x + point.x * browserScale,
    y: winRects[win].y + point.y * browserScale
  }
}

/** saves in the editor, and waits until the file on disk passes. */
async function save(
  path: string,
  check: (text: string) => boolean,
  act: () => Promise<void>
): Promise<void> {
  await logTitle('editor', editorWin)
  await act()
  await waitFor(
    async () => check(await Bun.file(path).text()) || undefined,
    'the editor to save'
  )
  await Bun.sleep(100)
  await logTitle('editor', editorWin)
}

/** saves by the editor's File menu, clicked at times in the beat's clip. */
async function saveByMenu(
  fileSec: number,
  saveSec: number,
  path: string,
  check: (text: string) => boolean
): Promise<void> {
  const {x: l, y: top} = winRects.editor
  const {file, save: item} = editorMenu
  await logTitle('editor', editorWin)
  await clickAt(fileSec, 'editor', 'File', {x: l + file.x, y: top + file.y})
  await save(
    path,
    check,
    async () =>
      await clickAt(saveSec, 'editor', 'Save', {
        x: l + item.x,
        y: top + item.y
      })
  )
}

/** shows Linear Tabs' question about a big change; returns its window's ID. */
async function showPrompt(): Promise<string> {
  // it opens over the browser, so it's moved to its own part of the screen, and
  // the browser holds still in the video until it has.
  const others = await findChromiumWins()
  let id: string | undefined
  while (!id) {
    hold.from = now()
    id = (await findChromiumWins()).find(id => !others.includes(id))
  }
  const {x: l, y: top} = screenRects.prompt
  await x(['xdotool', 'windowmove', '--sync', id, `${l}`, `${top}`])
  await findWin('^Linear Tabs: Close') // filled in.
  await Bun.sleep(100)
  hold.until = now()
  await logTitle('prompt', id)
  const under = log.stacks.at(-1)!.wins
  log.stacks.push({at: now(), wins: ['prompt', ...under]})
  return id
}

/** takes the prompt off the desktop once it closes. */
async function hidePrompt(id: string): Promise<void> {
  // watched closely, since the recording is black there once it's gone.
  let openAt = now()
  while (await hasWin(id)) openAt = now()
  const under = log.stacks.at(-1)!.wins.filter(win => win !== 'prompt')
  log.stacks.push({at: openAt, wins: under})
  // no window manager runs to focus the next window, and VS Code's menus won't
  // open while none has it.
  await x(['xdotool', 'windowfocus', '--sync', browserWin])
}

/** presses a key while others, joined with +, are held. */
async function chord(held: string, key: string, label: string): Promise<void> {
  const mods = held.split('+')
  for (const mod of mods) await keyDown(mod)
  await press(key, label)
  for (const mod of mods) await x(['xdotool', 'keyup', mod])
}

async function keyDown(key: string): Promise<void> {
  sounds.push({at: now(), kind: 'Key'})
  await x(['xdotool', 'keydown', key])
  await Bun.sleep(80)
}

async function press(key: string, label: string): Promise<void> {
  await send(['key', key], label, false)
  await Bun.sleep(60)
}

/** types at a human pace, a key at a time. */
async function type(text: string): Promise<void> {
  for (const char of text) {
    await send(['type', '--', char], char, true)
    await Bun.sleep(45 + Math.random() * 45)
  }
}

/** sends a key with xdotool, logged as it's sent. */
async function send(
  args: readonly string[],
  label: string,
  typed: boolean
): Promise<void> {
  const at = now()
  log.keys.push({at, label, typed, click: false})
  sounds.push({at, kind: 'Key'})
  await x(['xdotool', ...args])
}

/** glides the pointer to a point on the desktop, as a hand would. */
async function move(to: Readonly<Point>, millis: number): Promise<void> {
  const from = log.pointers.at(-1)!
  const startAt = now()
  // repeated, so the pointer rests there until now.
  log.pointers.push({at: startAt, x: from.x, y: from.y})
  for (let frac = 0; frac < 1;) {
    frac = Math.min(1, ((now() - startAt) * 1000) / millis)
    const point = {
      x: from.x + (to.x - from.x) * ease(frac),
      y: from.y + (to.y - from.y) * ease(frac)
    }
    log.pointers.push({at: now(), ...point})
    const screen = toScreen(point, log.stacks.at(-1)!.wins)
    if (screen) await x(['xdotool', 'mousemove', `${screen.x}`, `${screen.y}`])
    await Bun.sleep(12)
  }
}

/** clicks at a time in the beat's clip, getting there just before. */
async function clickAt(
  sec: number,
  win: Win,
  label: string,
  to: Readonly<Point>
): Promise<void> {
  await cue(sec - clickLeadSec)
  await click(win, label, to)
}

/** clicks a point on a window, which brings the window to the front. */
async function click(
  win: Win,
  label: string,
  to: Readonly<Point>
): Promise<void> {
  await move(to, moveMillis)
  await Bun.sleep(settleMillis)
  // the window's own pixel there, even if the other covered it until now.
  const screen = toScreen(to, [win])
  if (!screen) throw Error(`nothing to click at ${to.x}, ${to.y}`)
  const at = now()
  const under = log.stacks.at(-1)!.wins.filter(other => other !== win)
  log.stacks.push({at, wins: [win, ...under]})
  log.keys.push({at, label: `Click ${label}`, typed: false, click: true})
  sounds.push({at, kind: 'MouseDown'})
  await x([
    'xdotool',
    'mousemove',
    `${screen.x}`,
    `${screen.y}`,
    'mousedown',
    '1'
  ])
  await Bun.sleep(80)
  sounds.push({at: now(), kind: 'MouseUp'})
  await x(['xdotool', 'mouseup', '1'])
}

/** moves and sizes a window to its place on the hidden screen. */
async function placeWin(id: string, win: Win): Promise<void> {
  const {x: l, y: top, w, h} = screenRects[win]
  await x(['xdotool', 'windowsize', '--sync', id, `${w}`, `${h}`])
  await x(['xdotool', 'windowmove', id, `${l}`, `${top}`])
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

/** Chromium's visible windows' IDs. */
async function findChromiumWins(): Promise<string[]> {
  for (;;)
    try {
      const ids = await xOut([
        'xdotool',
        'search',
        '--onlyvisible',
        '--class',
        'chromium'
      ])
      return ids.split('\n')
    } catch {
      // xdotool fails if any window closes as it looks, so it looks again.
    }
}

/** whether a window is still open, by its ID. */
async function hasWin(id: string): Promise<boolean> {
  try {
    await x(['xdotool', 'getwindowname', id])
    return true
  } catch {
    return false // xdotool fails for a closed one.
  }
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
      `DISPLAY=${display.name}`,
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

/** the end card: icon, name, the line, and the URL. */
async function cardHTML(): Promise<string> {
  return `<div style="height: 100%; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 28px; background: white">
    <img src="${await readImage('public/icon-128.png')}" width="256" height="256" style="image-rendering: pixelated" alt="">
    <div style="font-size: 96px; font-weight: 700">Linear Tabs</div>
    <div style="font-size: 50px">Your tabs, as one plaintext file.</div>
    <div style="font-size: 40px; color: #59636e">github.com/oidoid/linear-tabs</div>
  </div>`
}

/** a PNG as a URL to embed. */
async function readImage(path: string): Promise<string> {
  return `data:image/png;base64,${(await Bun.file(path).bytes()).toBase64()}`
}

/**
 * draws every frame, adds the sound, and writes the full-quality and
 * compressed videos and the stills.
 */
async function compose(end: number): Promise<void> {
  const frames = Math.round(end * fps)
  await splitRecording(end)
  await drawFrames(frames)
  const presses = cutPresses(
    await readSamples(`${narrationDir}keys.flac`, 'highpass=f=250,afftdn=nr=12')
  )
  await Bun.write(`${work}sound.wav`, toWAV(mix(end, sounds, clips, presses)))
  const full = `${out}linear-tabs-demo.mp4`
  const small = `${out}linear-tabs-demo-small.mp4`
  await Bun.$`ffmpeg -loglevel error -y -framerate ${fps} -i ${`${work}frame-%05d.jpg`} -i ${`${work}sound.wav`} -vf scale=out_color_matrix=bt709:out_range=tv,format=yuv420p -colorspace bt709 -color_primaries bt709 -color_trc bt709 -c:v libx264 -preset slow -crf 14 -c:a aac -b:a 192k -movflags +faststart ${full}`
  await Bun.$`ffmpeg -loglevel error -y -i ${full} -c:v libx264 -preset slow -crf 26 -maxrate 2500k -bufsize 5000k -c:a aac -b:a 96k -movflags +faststart ${small}`
  for (const {name, at} of marks)
    await Bun.$`ffmpeg -loglevel error -y -ss ${at.toFixed(3)} -i ${full} -frames:v 1 ${`${out}still-${name}.png`}`
  for (const {name, at, until} of beats)
    console.info(
      `${name}: ${at.toFixed(1)}-${until.toFixed(1)} s (${(until - at).toFixed(1)} s)`
    )
  // to check that a sound lines up with what it does.
  await Bun.write(
    `${out}log.json`,
    JSON.stringify({beats, marks, sounds, keys: log.keys}, undefined, 2)
  )
  console.info(`${full}\n${small}`)
}

/** splits the recording into each window's frames, from the video's start. */
async function splitRecording(end: number): Promise<void> {
  const raw = `${work}raw.mkv`
  // ffmpeg counts from the first frame, whose time on the clock this is.
  const firstAt = Number(
    await Bun.$`ffprobe -loglevel error -show_entries format=start_time -of csv=p=0 ${raw}`.text()
  )
  const crop = (win: Win): string => {
    const {x: l, y: top, w, h} = screenRects[win]
    return `crop=${w}:${h}:${l}:${top}`
  }
  const filter = [
    `[0:v]setpts=PTS-${(start - firstAt).toFixed(4)}/TB,fps=${fps}:start_time=0,tpad=stop_mode=clone:stop_duration=${end.toFixed(3)},split=${wins.length}${wins.map(win => `[raw-${win}]`).join('')}`,
    ...wins.map(win => `[raw-${win}]${crop(win)}[${win}]`)
  ].join(';')
  const outputs = wins.flatMap(win => [
    '-map',
    `[${win}]`,
    '-frames:v',
    `${Math.round(end * fps)}`,
    '-q:v',
    '1',
    `${work}${win}-%05d.jpg`
  ])
  await Bun.$`ffmpeg -loglevel error -y -i ${raw} -filter_complex ${filter} ${outputs}`
}

/** draws each frame as a page in headless Chromiums. */
async function drawFrames(frames: number): Promise<void> {
  await Bun.write(
    `${work}scene.html`,
    sceneHTML(
      {
        browser: await readImage(
          '/usr/share/icons/hicolor/128x128/apps/chromium.png'
        ),
        editor: await readImage('/usr/share/pixmaps/vscode-insiders.png'),
        prompt: await readImage('public/icon-32.png')
      },
      await cardHTML()
    )
  )
  await Promise.all(
    Array.from({length: drawers}, async (_, drawer) => {
      await using chromium = await Chromium.launch()
      const page = await chromium.openPage(`file://${work}scene.html`)
      await chromium.fixSize(page, videoW, videoH)
      for (let i = drawer; i < frames; i += drawers) {
        const sec = i / fps
        const shots = Object.fromEntries(
          wins.map(win => [
            win,
            `${win}-${toFrameNum(isHeld(win, sec) ? hold.from : sec)}.jpg`
          ])
        )
        const args = [sceneAt(log, sec), shots]
        await chromium.evalIn(
          page,
          `${drawScene.name}(...${JSON.stringify(args)})`
        )
        await Bun.write(
          `${work}frame-${toFrameNum(sec)}.jpg`,
          await chromium.screenshot(page)
        )
      }
    })
  )
}

function isHeld(win: Win, sec: number): boolean {
  return win === 'browser' && sec >= hold.from && sec < hold.until
}

/** a frame's number in its file's name, which ffmpeg counts from 1. */
function toFrameNum(sec: number): string {
  // plus a hair, so a frame's own time never rounds down to the one before.
  return String(Math.floor(sec * fps + 1e-6) + 1).padStart(5, '0')
}
