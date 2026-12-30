// the desktop the demo video and the screenshots are captured on: Chromium with
// linear-tabs and made-up tabs, and VS Code with their file, on a hidden Xvfb
// screen. demo-scene.ts draws what's captured.
//
// every program starts with an empty environment besides DISPLAY (`env
// --ignore-environment`): no WAYLAND_DISPLAY, or Chromium draws on the
// owner's desktop, and no session bus, or its file picker opens there through
// the desktop portal. the editor gets a private bus that starts no services,
// a throwaway profile and data folders, and a plaintext password store, so
// it never touches the owner's keyring. copy and paste use the hidden screen's
// own clipboard.
import {mkdir} from 'node:fs/promises'
import {Chromium, waitFor} from '../src/test/e2e/chromium.ts'
import {HiddenDisplay} from '../src/test/e2e/hidden-display.ts'
import {
  clickPromptButton,
  nativePromptsArg,
  readPromptButtons
} from '../src/test/e2e/native-prompts.ts'
import {findTitle, pageHTML} from './demo-pages.ts'
import {
  type Layout,
  type Point,
  type Rect,
  sceneHTML,
  screenRectsOf,
  type Win
} from './demo-scene.ts'

export type DesktopOpts = {
  layout: Layout
  /** an empty folder for profiles and the file, ending in a slash. */
  work: string
  /** the tabs to start with, and which is on screen. */
  urls: readonly string[]
  activeURL: string
  /** text to have on the clipboard. */
  copied: string
  theme: 'Light' | 'Dark'
}

/** the editor's window, for the title it's found by. */
const tabsFilename: string = 'linear.tabs'

/** both programs, open and synced; dispose to quit them. */
export class DemoDesktop {
  static async new(opts: Readonly<DesktopOpts>): Promise<DemoDesktop> {
    const {layout, work} = opts
    const {browser, editor} = screenRectsOf(layout)
    await using stack = new AsyncDisposableStack()
    const display = stack.use(
      await HiddenDisplay.new({
        w: editor.x + editor.w,
        // room under the windows for the options page's.
        h: optsTop(layout) + 1200
      })
    )
    const chromium = stack.use(
      await Chromium.launch({
        display: display.name,
        args: [
          nativePromptsArg,
          '--password-store=basic',
          `--force-device-scale-factor=${layout.browserScale * layout.scale}`,
          '--disable-sync',
          '--hide-crash-restore-bubble',
          ...(opts.theme === 'Dark' ? ['--force-dark-mode'] : [])
        ]
      })
    )
    const desktop = new DemoDesktop(display, chromium, layout, work)
    desktop.browserWin = await desktop.findWin('Chromium$')
    await desktop.#placeWin(desktop.browserWin, browser)
    await chromium.servePages(findTitle, pageHTML)
    await desktop.#pinToToolbar()
    await desktop.#setUpTabs(opts.urls, opts.activeURL)
    await mkdir(`${work}home/`)
    // the editor starts first, and opens the file once it's linked: Chromium
    // revokes the extension's file access about 30 s after linking, once its
    // popup is out of sight, so linking waits until just before the capture.
    stack.defer(async () => await killEditorTree(work))
    const proc = await desktop.#startEditor()
    stack.defer(async () => {
      proc.kill()
      await proc.exited
    })
    await desktop.#copyInEditor(opts.copied)
    await desktop.#linkFile()
    desktop.editorWin = await desktop.#openInEditor(tabsFilename)
    await Bun.sleep(1000)
    desktop.#stack = stack.move()
    return desktop
  }

  readonly display: HiddenDisplay
  readonly chromium: Chromium
  readonly layout: Readonly<Layout>
  /** the file, in the editor's throwaway home folder. */
  readonly tabsPath: string
  /** X window IDs, eg, `4194305`. */
  browserWin: string = ''
  editorWin: string = ''
  readonly #work: string
  #stack: AsyncDisposableStack | undefined

  private constructor(
    display: HiddenDisplay,
    chromium: Chromium,
    layout: Readonly<Layout>,
    work: string
  ) {
    this.display = display
    this.chromium = chromium
    this.layout = layout
    this.tabsPath = `${work}home/${tabsFilename}`
    this.#work = work
  }

  /** runs a program on the hidden screen, eg xdotool. */
  async x(cmd: readonly string[]): Promise<void> {
    await this.xOut(cmd)
  }

  /** `x()`, returning what's printed. */
  async xOut(cmd: readonly string[]): Promise<string> {
    const proc = Bun.spawn(
      [
        'env',
        '--ignore-environment',
        `HOME=${this.#work}`,
        `DISPLAY=${this.display.name}`,
        ...cmd
      ],
      {cwd: this.#work, stdout: 'pipe', stderr: 'pipe'}
    )
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited
    ])
    if (code) throw Error(`${cmd.join(' ')}: exit ${code}: ${stderr}`)
    return stdout.trim()
  }

  /** the first visible window whose name matches. */
  async findWin(name: string): Promise<string> {
    return await waitFor(
      async () =>
        (
          await this.xOut([
            'xdotool',
            'search',
            '--onlyvisible',
            '--name',
            name
          ])
        ).split('\n')[0] || undefined,
      `a window named ${name}`
    )
  }

  /** whether a window is still open, by its ID. */
  async hasWin(id: string): Promise<boolean> {
    try {
      await this.x(['xdotool', 'getwindowname', id])
      return true
    } catch {
      return false // xdotool fails for a closed one.
    }
  }

  /** waits until the browser has just these tabs, in order. */
  async waitForTabs(urls: readonly string[]): Promise<void> {
    await waitFor(
      async () => {
        const open = await this.chromium.evalWorker(
          `chrome.tabs.query({windowType: 'normal'}).then(tabs => tabs.filter(tab => tab.status === 'complete').map(tab => tab.url))`
        )
        return JSON.stringify(open) === JSON.stringify(urls) || undefined
      },
      `the tabs ${urls.join(' ')}`
    )
  }

  /** the middle of an element on a page, on the desktop. */
  async findPoint(url: string, selector: string, win: Win): Promise<Point> {
    const point = (await this.chromium.evalIn(
      await this.chromium.attach(url),
      `(() => {
      const rect = document.querySelector('${selector}').getBoundingClientRect()
      return {
        x: rect.x + rect.width / 2 + (outerWidth - innerWidth) / 2,
        y: rect.y + rect.height / 2 + outerHeight - innerHeight
      }
    })()`
    )) as Point
    return {
      x: this.layout.winRects[win].x + point.x * this.layout.browserScale,
      y: this.layout.winRects[win].y + point.y * this.layout.browserScale
    }
  }

  /**
   * moves Linear Tabs' prompt to its own part of the screen once it opens, since
   * it opens over the browser; returns its window's ID.
   * @arg onLook runs before each look for it, while it may not be open yet.
   */
  async takePrompt(onLook: () => void): Promise<string> {
    const others = await this.#findChromiumWins()
    let id: string | undefined
    while (!id) {
      onLook()
      id = (await this.#findChromiumWins()).find(id => !others.includes(id))
    }
    const {x, y} = screenRectsOf(this.layout).prompt
    await this.x(['xdotool', 'windowmove', '--sync', id, `${x}`, `${y}`])
    await this.findWin('^Linear Tabs: Close') // filled in.
    await Bun.sleep(100)
    return id
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.#stack?.disposeAsync()
  }

  /** copies text from another file in the editor, to paste later. */
  async #copyInEditor(text: string): Promise<void> {
    await Bun.write(`${this.#work}home/links.text`, text)
    await this.#openInEditor('links.text')
    const {x: l, y: top, w, h} = screenRectsOf(this.layout).editor
    await this.display.click(l + w / 2, top + h / 2)
    await Bun.sleep(500)
    await this.x(['xdotool', 'key', 'ctrl+a'])
    await this.x(['xdotool', 'key', 'ctrl+c'])
    await Bun.sleep(500)
  }

  /** VS Code with a throwaway profile. */
  #editorCmd(): string[] {
    return [
      'code-insiders',
      `--user-data-dir=${this.#work}code`,
      `--extensions-dir=${this.#work}code-extensions`,
      '--password-store=basic' // never the keyring.
    ]
  }

  /** the editor's sandbox: throwaway home and data folders, and a private bus. */
  #editorEnv(): string[] {
    const work = this.#work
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
      `DISPLAY=${this.display.name}`,
      'PATH=/usr/bin:/bin'
    ]
  }

  /** Chromium's visible windows' IDs. */
  async #findChromiumWins(): Promise<string[]> {
    for (;;)
      try {
        const ids = await this.xOut([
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

  /** links a new file through Create File…'s real picker, on the hidden screen. */
  async #linkFile(): Promise<void> {
    const {chromium, display, layout} = this
    const path = this.tabsPath
    // the options page's popup sends the script's messages, and stays on screen,
    // under what's captured.
    await this.x([
      'xdotool',
      'windowmove',
      await this.findWin('^Linear Tabs v'),
      '0',
      String(optsTop(layout))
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
    const scale = layout.browserScale * layout.scale
    await clickPromptButton(
      chromium,
      {
        // the prompt's place is in unscaled pixels.
        click: async (toX, toY) =>
          await display.click(Math.round(toX * scale), Math.round(toY * scale))
      },
      everyVisit
    )
    await waitFor(async () => {
      const file = Bun.file(path)
      return ((await file.exists()) && file.size > 0) || undefined
    }, 'the browser to fill the file')
  }

  /**
   * opens a file from its home folder in the running editor, which takes a second.
   * returns the window's ID.
   */
  async #openInEditor(name: string): Promise<string> {
    const proc = Bun.spawn(
      [...this.#editorEnv(), ...this.#editorCmd(), '--reuse-window', name],
      {cwd: `${this.#work}home`, stdout: 'ignore', stderr: 'ignore'}
    )
    await proc.exited
    return await this.findWin(`^${name.replaceAll('.', String.raw`\.`)} - `)
  }

  /** pins linear-tabs' toolbar button, so it's in view. */
  async #pinToToolbar(): Promise<void> {
    const page = await this.chromium.openPage('chrome://extensions/')
    await this.chromium.evalIn(
      page,
      `chrome.developerPrivate.updateExtensionConfiguration({extensionId: '${this.chromium.extensionID}', pinnedToToolbar: true})`
    )
    await this.chromium.closePage('chrome://extensions/')
  }

  /** moves and sizes a window on the hidden screen. */
  async #placeWin(id: string, to: Readonly<Rect>): Promise<void> {
    await this.x(['xdotool', 'windowsize', '--sync', id, `${to.w}`, `${to.h}`])
    await this.x(['xdotool', 'windowmove', id, `${to.x}`, `${to.y}`])
  }

  /** opens the made-up tabs to start with, before any file is linked. */
  async #setUpTabs(urls: readonly string[], activeURL: string): Promise<void> {
    await this.chromium.evalWorker(`(async () => {
    const urls = ${JSON.stringify(urls)}
    const [win] = await chrome.windows.getAll({windowTypes: ['normal']})
    const [first] = await chrome.tabs.query({windowId: win.id})
    await chrome.tabs.update(first.id, {url: urls[0]})
    for (const url of urls.slice(1))
      await chrome.tabs.create({windowId: win.id, url, active: url === ${JSON.stringify(activeURL)}})
  })()`)
    await this.waitForTabs(urls)
  }

  /**
   * VS Code with a light theme, a large font, and no extras (tabs, minimap,
   * status bar, line numbers, auto-indent), so pasted lines land as they are.
   * setup happens before the capture.
   */
  async #startEditor(): Promise<Bun.Subprocess> {
    const {layout} = this
    const work = this.#work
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
          // a plain window: just the menu, since the scene draws its title bar.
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
          'editor.fontSize': layout.fontPx / layout.editorScale,
          'editor.lineHeight': layout.linePx / layout.editorScale,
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
        ...this.#editorEnv(),
        'dbus-run-session',
        `--config-file=${work}bus.conf`,
        '--',
        ...this.#editorCmd(),
        '--disable-workspace-trust',
        '--skip-welcome',
        '--skip-release-notes',
        '--disable-telemetry',
        '--disable-updates',
        '--disable-crash-reporter',
        '--disable-gpu', // Xvfb has no GPU.
        `--force-device-scale-factor=${layout.editorScale * layout.scale}`,
        '--new-window',
        '--wait' // so the process lives as long as the window.
      ],
      {cwd: `${work}home`, stdout: 'ignore', stderr: 'ignore'}
    )
    // no file open yet, so no title to find it by.
    const win = await waitFor(
      async () =>
        (
          await this.xOut([
            'xdotool',
            'search',
            '--onlyvisible',
            '--class',
            'code'
          ])
        ).split('\n')[0] || undefined,
      'the editor window'
    )
    await this.#placeWin(win, screenRectsOf(layout).editor)
    return proc
  }
}

/** the page a layout's scenes are drawn on. */
export async function readSceneHTML(
  layout: Readonly<Layout>,
  card: string
): Promise<string> {
  return sceneHTML(
    layout,
    {
      browser: await readImage(
        '/usr/share/icons/hicolor/128x128/apps/chromium.png'
      ),
      editor: await readImage('/usr/share/pixmaps/vscode-insiders.png'),
      prompt: await readImage('public/icon-32.png')
    },
    card
  )
}

/** a PNG as a URL to embed. */
export async function readImage(path: string): Promise<string> {
  return `data:image/png;base64,${(await Bun.file(path).bytes()).toBase64()}`
}

/**
 * stops everything on the editor's private bus, found by its runtime folder
 * in their environments, since any may outlive the bus.
 */
async function killEditorTree(work: string): Promise<void> {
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

/** where the options page's popup goes on the screen, under the windows. */
function optsTop(layout: Readonly<Layout>): number {
  const {browser, editor} = screenRectsOf(layout)
  return Math.max(browser.h, editor.h) + 20
}
