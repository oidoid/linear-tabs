// Chromium's own file pickers and "Allow on every visit" prompt, on a hidden
// screen, since headless Chromium can't be typed and clicked into there.
import {afterAll, expect, test} from 'bun:test'
import {mkdtemp, rename, rm, unlink, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Chromium, killRunning, waitFor} from './chromium.ts'
import {HiddenDisplay} from './hidden-display.ts'
import {
  clickPromptButton,
  nativePromptsArg,
  readPromptButtons
} from './native-prompts.ts'

const testTimeoutMillis: number = 60_000
const settingsURL: string = 'chrome://settings/content/filesystem'
/** the prompts' buttons, in Chromium's words and order. */
const everyVisitPrompt: readonly string[] = [
  'Allow this time',
  'Allow on every visit',
  "Don't allow"
]
/** the plain prompt, for write access this time. */
const savePrompt: readonly string[] = ['Cancel', 'Save changes']

/** Chromium on a hidden screen, with the options page in a tab. */
class Screen {
  static async new(): Promise<Screen> {
    await using stack = new AsyncDisposableStack()
    // not in the profile, whose files Chromium won't let a page pick.
    const dir = await mkdtemp(join(tmpdir(), 'linear-tabs-files-'))
    stack.defer(async () => await rm(dir, {recursive: true, force: true}))
    const display = stack.use(await HiddenDisplay.new())
    const chromium = stack.use(
      await Chromium.launch({
        copyInstall: true,
        display: display.name,
        // all on the screen, to be clicked.
        args: [
          nativePromptsArg,
          '--window-position=0,0',
          '--window-size=1200,780'
        ]
      })
    )
    const screen = new Screen(chromium, display, dir, stack.move())
    // the harness's is in a popup, where users get a tab.
    await screen.closeOptions()
    await screen.openOptions()
    return screen
  }

  readonly #chromium: Chromium
  readonly #dir: string
  readonly #display: HiddenDisplay
  #page: string = ''
  readonly #stack: AsyncDisposableStack

  private constructor(
    chromium: Chromium,
    display: HiddenDisplay,
    dir: string,
    stack: AsyncDisposableStack
  ) {
    this.#chromium = chromium
    this.#display = display
    this.#dir = dir
    this.#stack = stack
  }

  /** answers the next prompt, which must have just these buttons. */
  async answer(prompt: readonly string[], button: string): Promise<void> {
    expect(await this.waitForPrompt()).toStrictEqual([...prompt])
    await clickPromptButton(this.#chromium, this.#display, button)
  }

  /** Open File…, then closes the picker. */
  async cancelOpen(): Promise<void> {
    await this.#chromium.click(this.#page, '#open')
    await this.#display.cancelPicker()
  }

  /** closes the options page, the only page Linear Tabs has open. */
  async closeOptions(): Promise<void> {
    await this.#chromium.closePage('opts.html')
    await waitFor(
      async () => !(await this.#chromium.hasPage('opts.html')) || undefined,
      'the options page to close'
    )
  }

  /** Create File…, up to Chromium's prompts. */
  async create(filename: string): Promise<void> {
    await this.#chromium.click(this.#page, '#create')
    await this.#display.pickFile(join(this.#dir, filename), 'Save')
  }

  /** the prompts' buttons, or none. */
  async promptButtons(): Promise<string[]> {
    return (await readPromptButtons(this.#chromium)).map(({text}) => text)
  }

  /**
   * Open File…, up to Chromium's prompts. a new file is blank, so linking it
   * writes the browser into it without asking.
   */
  async open(filename: string): Promise<void> {
    const file = Bun.file(join(this.#dir, filename))
    if (!(await file.exists())) await file.write('')
    await this.#chromium.click(this.#page, '#open')
    await this.#display.pickFile(join(this.#dir, filename), 'Open')
  }

  async openOptions(): Promise<void> {
    this.#page = await this.#chromium.openPage(
      `chrome-extension://${this.#chromium.extensionID}/opts.html`
    )
  }

  async openTab(url: string): Promise<void> {
    await this.#chromium.evalWorker(
      `chrome.tabs.create({url: '${url}', active: false}).then(() => {})`
    )
  }

  async readFile(filename: string): Promise<string> {
    return await Bun.file(join(this.#dir, filename)).text()
  }

  /**
   * quits and starts Chromium, with the options page the harness opens. closing
   * it can cost the every visit offer, so that's up to the test.
   */
  async restart(): Promise<void> {
    await this.#chromium.quit()
    await this.#chromium.restart()
    this.#page = this.#chromium.page
  }

  /** clicks Remove beside Linear Tabs in Chromium's File Editing settings. */
  async removeInSettings(): Promise<void> {
    const settings = await this.#chromium.openPage(settingsURL)
    // each element is in the last one's shadow root, sometimes nested deeper.
    const remove = `(function find(root) {
      for (const el of root.querySelectorAll('*')) {
        if (el.id === 'removeGrants') return el
        const found = el.shadowRoot && find(el.shadowRoot)
        if (found) return found
      }
    })(document)`
    await waitFor(
      async () =>
        await this.#chromium.evalIn(
          settings,
          `(remove => remove && (remove.click(), true))(${remove})`
        ),
      'the Remove button'
    )
    await waitFor(
      async () => await this.#chromium.evalIn(settings, `!${remove}`),
      'Linear Tabs to leave the list'
    )
    await this.#chromium.closePage(settingsURL)
  }

  /** checks Manual syncs only, and waits until it's stored. */
  async syncManually(): Promise<void> {
    await this.#chromium.click(this.#page, '#manual-sync-only')
    await this.waitForStatus('syncs only when you press')
  }

  toPath(filename: string): string {
    return join(this.#dir, filename)
  }

  async viewFile(): Promise<void> {
    await this.#chromium.click(this.#page, '#view')
  }

  async waitForView(text: string): Promise<void> {
    await waitFor(
      async () =>
        (
          (await this.#chromium.evalIn(
            this.#page,
            `document.getElementById('file-text').textContent`
          )) as string
        ).startsWith(text) || undefined,
      `View File to show ${text}`
    )
  }

  /** waits for the Current row's size, eg `48 B`. */
  async waitForCurrentSize(size: string): Promise<void> {
    await waitFor(
      async () =>
        await this.#chromium.evalIn(
          this.#page,
          `document.querySelector('#backups tr').textContent.startsWith('Currenta.tabs${size}')`
        ),
      `the Current row to say ${size}`
    )
  }

  /** waits for the worker to lose access to the linked file. */
  async waitForAccessLoss(): Promise<void> {
    await waitFor(
      async () =>
        await this.#chromium.evalWorker(`new Promise((resolve, reject) => {
          const req = indexedDB.open('linear-tabs')
          req.onsuccess = () => {
            const get = req.result.transaction('local').objectStore('local').get('handle')
            get.onsuccess = async () =>
              resolve((await get.result.queryPermission({mode: 'readwrite'})) !== 'granted')
            get.onerror = () => reject(get.error)
          }
        })`),
      'Chromium to drop access'
    )
  }

  async waitForFile(filename: string, text: string): Promise<void> {
    await waitFor(
      async () => (await this.readFile(filename)).includes(text) || undefined,
      `${text} in ${filename}`
    )
  }

  /** waits for a prompt and returns its buttons. */
  async waitForPrompt(): Promise<string[]> {
    return await waitFor(async () => {
      const buttons = await this.promptButtons()
      return buttons.length ? buttons : undefined
    }, 'a prompt')
  }

  /** waits for the options page's line on the linked file. */
  async waitForStatus(text: string): Promise<void> {
    await waitFor(
      async () =>
        await this.#chromium.evalIn(
          this.#page,
          `document.getElementById('file').textContent.includes('${text}')`
        ),
      `the options page to say "${text}"`
    )
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.#stack.disposeAsync()
  }
}

afterAll(killRunning)

test(
  'every visit: the first Open File… offers it, and choosing it syncs with ' +
    'no options page open, even after a restart, with no more prompts',
  async () => {
    await using screen = await Screen.new()
    await screen.open('a.tabs')
    await screen.answer(everyVisitPrompt, 'Allow on every visit')
    await screen.answer(savePrompt, 'Save changes')
    await screen.waitForStatus('a.tabs last synced')

    await screen.closeOptions()
    await screen.openTab('about:blank#closed')
    await screen.waitForFile('a.tabs', 'about:blank#closed')

    await screen.restart()
    await screen.closeOptions()
    await screen.openTab('about:blank#restarted')
    await screen.waitForFile('a.tabs', 'about:blank#restarted')
    expect(await screen.promptButtons()).toStrictEqual([])
  },
  testTimeoutMillis
)

test(
  'every visit: the first Create File… offers it, as its only prompt, and ' +
    'choosing it syncs with no options page open',
  async () => {
    await using screen = await Screen.new()
    await screen.create('a.tabs')
    await screen.answer(everyVisitPrompt, 'Allow on every visit')
    // linked only once every prompt is answered.
    await screen.waitForStatus('a.tabs last synced')

    await screen.closeOptions()
    await screen.openTab('about:blank#closed')
    await screen.waitForFile('a.tabs', 'about:blank#closed')
  },
  testTimeoutMillis
)

test(
  'every visit: after Allow This Time, syncing stops once the options page ' +
    'closes, and Open File… offers every visit again',
  async () => {
    await using screen = await Screen.new()
    await screen.open('a.tabs')
    await screen.answer(everyVisitPrompt, 'Allow this time')
    await screen.answer(savePrompt, 'Save changes')
    await screen.waitForStatus('a.tabs last synced')
    await screen.openTab('about:blank#open')
    await screen.waitForFile('a.tabs', 'about:blank#open')

    await screen.closeOptions()
    await screen.waitForAccessLoss()
    await screen.openTab('about:blank#closed')
    await screen.openOptions()
    await screen.waitForStatus('a.tabs lost access')
    expect(await screen.readFile('a.tabs')).not.toContain('about:blank#closed')

    await screen.open('a.tabs')
    await screen.answer(everyVisitPrompt, 'Allow on every visit')
    await screen.waitForFile('a.tabs', 'about:blank#closed')
    await screen.closeOptions()
    await screen.openTab('about:blank#regranted')
    await screen.waitForFile('a.tabs', 'about:blank#regranted')
  },
  testTimeoutMillis
)

test(
  "every visit: Don't Allow links nothing, and neither does cancelling the " +
    'plain prompt that Open File… shows after it',
  async () => {
    await using screen = await Screen.new()
    await screen.open('a.tabs')
    await screen.answer(everyVisitPrompt, "Don't allow")
    await screen.answer(savePrompt, 'Cancel')
    // a page opened since would show a linked file.
    await screen.closeOptions()
    await screen.openOptions()
    await screen.waitForStatus('No file picked.')

    await screen.create('b.tabs')
    await screen.answer(everyVisitPrompt, "Don't allow")
    await screen.closeOptions()
    await screen.openOptions()
    await screen.waitForStatus('No file picked.')
    expect(await screen.promptButtons()).toStrictEqual([])
    for (const filename of ['a.tabs', 'b.tabs'])
      expect(await screen.readFile(filename)).toBe('')
  },
  testTimeoutMillis
)

test(
  'every visit: closing the picker leaves the next Open File… offering it',
  async () => {
    await using screen = await Screen.new()
    await screen.cancelOpen()
    await screen.open('a.tabs')
    await screen.answer(everyVisitPrompt, 'Allow on every visit')
    await screen.answer(savePrompt, 'Save changes')
    await screen.waitForStatus('a.tabs last synced')
  },
  testTimeoutMillis
)

test(
  "every visit: Remove in Chromium's File Editing settings has the next new " +
    'file offer it again',
  async () => {
    await using screen = await Screen.new()
    await screen.open('a.tabs')
    await screen.answer(everyVisitPrompt, 'Allow on every visit')
    await screen.answer(savePrompt, 'Save changes')
    await screen.waitForStatus('a.tabs last synced')
    // already on for every file, so it isn't offered.
    await screen.open('b.tabs')
    await screen.answer(savePrompt, 'Save changes')
    await screen.waitForStatus('b.tabs last synced')

    await screen.removeInSettings()
    await screen.waitForStatus('b.tabs lost access')
    await screen.open('c.tabs')
    await screen.answer(everyVisitPrompt, 'Allow on every visit')
    await screen.answer(savePrompt, 'Save changes')
    await screen.waitForStatus('c.tabs last synced')
  },
  testTimeoutMillis
)

test(
  'every visit: after Allow This Time and a restart, Open File… on the first ' +
    'options page offers it for the linked file',
  async () => {
    await using screen = await Screen.new()
    await screen.open('a.tabs')
    await screen.answer(everyVisitPrompt, 'Allow this time')
    await screen.answer(savePrompt, 'Save changes')
    await screen.waitForStatus('a.tabs last synced')
    await screen.restart()
    await screen.waitForStatus('a.tabs lost access')
    await screen.open('a.tabs')
    expect(await screen.waitForPrompt()).toStrictEqual([...everyVisitPrompt])
  },
  testTimeoutMillis
)

// to-do: make these plain tests once Open File… offers every visit for the
// linked file whatever happened to its access. Chromium forgot the access it
// gave, and the options page and the worker still hold the file's handle, so
// the pick turns its read access back on and Chromium asks only for write.
test.failing(
  'every visit: after Allow This Time, a restart, and closing the options ' +
    'page without picking, Open File… offers it for the linked file',
  async () => {
    await using screen = await Screen.new()
    await screen.open('a.tabs')
    await screen.answer(everyVisitPrompt, 'Allow this time')
    await screen.answer(savePrompt, 'Save changes')
    await screen.waitForStatus('a.tabs last synced')
    await screen.restart()
    await screen.closeOptions()
    await screen.openOptions()
    await screen.waitForStatus('a.tabs lost access')
    await screen.open('a.tabs')
    expect(await screen.waitForPrompt()).toStrictEqual([...everyVisitPrompt])
  },
  testTimeoutMillis
)

test.failing(
  "every visit: after Remove in Chromium's File Editing settings, Open File… " +
    'offers it for the linked file',
  async () => {
    await using screen = await Screen.new()
    await screen.open('a.tabs')
    await screen.answer(everyVisitPrompt, 'Allow on every visit')
    await screen.answer(savePrompt, 'Save changes')
    await screen.waitForStatus('a.tabs last synced')
    await screen.removeInSettings()
    await screen.waitForStatus('a.tabs lost access')
    await screen.open('a.tabs')
    expect(await screen.waitForPrompt()).toStrictEqual([...everyVisitPrompt])
  },
  testTimeoutMillis
)

test(
  'every visit: in manual sync, View File and the Current row follow the ' +
    'file on disk, however an editor saves it',
  async () => {
    await using screen = await Screen.new()
    await screen.open('a.tabs')
    await screen.answer(everyVisitPrompt, 'Allow on every visit')
    await screen.answer(savePrompt, 'Save changes')
    await screen.waitForStatus('a.tabs last synced')
    await screen.syncManually()
    await screen.viewFile()
    const path = screen.toPath('a.tabs')
    const temp = screen.toPath('temp')

    await writeFile(path, 'https://in-place.test/\n')
    await screen.waitForView('https://in-place.test/\n')

    await writeFile(temp, 'https://replaced.test/\n')
    await rename(temp, path)
    await screen.waitForView('https://replaced.test/\n')

    await rename(path, temp)
    await writeFile(path, 'https://backed-up.test/\n')
    await screen.waitForView('https://backed-up.test/\n')

    await unlink(path)
    await screen.waitForView("Can't read the file: ")
    await writeFile(path, 'https://back.test/\n')
    await screen.waitForView('https://back.test/\n')

    // the Current row, with View File closed.
    await screen.viewFile()
    const text = 'https://a.test/\nhttps://b.test/\nhttps://c.test/\n'
    await writeFile(path, text)
    await screen.waitForCurrentSize(`${text.length} B`)
    // only shown, never synced.
    expect(await screen.readFile('a.tabs')).toBe(text)
  },
  testTimeoutMillis
)
