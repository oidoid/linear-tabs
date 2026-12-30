// drives a headless Chromium over the DevTools protocol, with linear-tabs
// loaded from public/, a throwaway profile, and an origin-private (OPFS) file
// in place of a picked one, since a test can't click a file picker.
import {rmSync} from 'node:fs'
import {chmod, mkdir, mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {merge, readSession} from '../../core/merge.ts'
import type {Snap} from '../../core/model.ts'
import {parse} from '../../core/parse.ts'
import {serialize} from '../../core/serialize.ts'
import {readTitle} from '../../core/url.ts'
import {winCloseHoldMillis} from '../../worker/throttle.ts'
import {installPacked} from './packed.ts'

type CDPResponse = {
  id?: number
  result?: {
    result?: {value?: unknown}
    exceptionDetails?: unknown
    sessionId?: string
    targetId?: string
    targetInfos?: TargetInfo[]
  }
  error?: {message: string}
  /** an event's name and details, which carry no id. */
  method?: string
  params?: {
    requestId?: string
    request?: {url: string}
  }
}

type TargetInfo = {
  targetId: string
  type: string
  url: string
}

const pollMillis: number = 100
/** past the longest a browser change waits, after a window closes, and a write. */
const quietMillis: number = winCloseHoldMillis + 500
const prefsPath: string = 'Default/Preferences'
/** in the profile, first on Chromium's path, so its programs do nothing. */
const stubDir: string = 'stubs'
/**
 * in the profile, Chromium's temp folder, since it leaves some behind. a socket
 * there allows only a short path, so the OS's temp folder can't be a deep one.
 */
const tempDir: string = 'tmp'
const desktopOpeners: readonly string[] = ['xdg-email', 'xdg-open']

/** how to start Chromium; headless in a throwaway profile by default. */
export type LaunchOpts = {
  /**
   * an X display to draw on instead of running headless, eg `:99` for an
   * Xvfb.
   */
  display?: string | undefined
  /** more flags, eg a window's position and size. */
  args?: readonly string[] | undefined
  /**
   * whether a restart reopens the last session's tabs, as "Continue where you
   * left off" does, rather than a new tab page.
   */
  restoreSession?: boolean | undefined
  /**
   * starts from a copy of a profile that already installed linear-tabs, rather
   * than installing it, which takes Chromium 3 s. linear-tabs is off in the
   * copy, then turned on, so it sees no install or browser start.
   */
  copyInstall?: boolean | undefined
}

/** launched and not yet disposed. */
const running: Set<Chromium> = new Set()
let listens: boolean = false
/** a browser that quit with linear-tabs installed but off, once wanted. */
let installed: Promise<Chromium> | undefined

/** a headless Chromium running linear-tabs; dispose to stop it by PID. */
export class Chromium {
  /**
   * starts Chromium with one normal window holding `about:blank`, and opens
   * the options page in a popup window, which linear-tabs ignores, to send
   * messages from.
   */
  static async launch(opts: Readonly<LaunchOpts> = {}): Promise<Chromium> {
    const profile = await mkdtemp(join(tmpdir(), 'linear-tabs-e2e-'))
    const src = opts.copyInstall
      ? await (installed ??= newInstalled())
      : undefined
    if (src) await Bun.$`cp --recursive ${src.profile}/. ${profile}`
    const prefs = Bun.file(join(profile, prefsPath))
    await Bun.write(
      prefs,
      JSON.stringify({
        ...((await prefs.exists()) ? ((await prefs.json()) as object) : {}),
        // DevTools gets its own window. asked once open, it can dock again as
        // it finishes starting.
        devtools: {preferences: {currentDockState: '"undocked"'}},
        session: {restore_on_startup: opts.restoreSession ? 1 : 5}
      })
    )
    // Chromium runs `xdg-email` for a `mailto:` URL, even headless, which would
    // open the owner's mail app. `xdg-open` is in case another URL asks for it.
    // it can ask the desktop over the session bus instead, so see newEnvCmd().
    for (const name of desktopOpeners) {
      const path = join(profile, stubDir, name)
      await Bun.write(path, '#!/bin/sh\n')
      await chmod(path, 0o755)
    }
    await mkdir(join(profile, tempDir))
    const chromium = new Chromium(profile, opts)
    running.add(chromium)
    killOnSignal()
    try {
      chromium.#installCmd = await installPacked(join(profile, 'packed'))
      if (src) {
        chromium.#enabled = false
        chromium.#extensionID = src.extensionID
      }
      await chromium.#start('Install')
      if (src) await chromium.enableExtension()
      return chromium
    } catch (err) {
      await chromium[Symbol.asyncDispose]()
      throw err
    }
  }

  /** the OPFS file the tests sync; the screenshots name theirs. */
  filename: string = 'linear.tabs'

  readonly #opts: Readonly<LaunchOpts>
  readonly #profile: string
  /** goes before Chromium's command, which then installs the extension. */
  #installCmd: readonly string[] = []
  #proc: Bun.Subprocess | undefined
  #ws: WebSocket | undefined
  readonly #pending: Map<number, (rsp: Readonly<CDPResponse>) => void> =
    new Map()
  #titleFor: (url: string) => Promise<string | undefined> | string | undefined =
    () => undefined
  #bodyFor: (title: string) => string = () => ''
  #nextID: number = 1
  #extensionID: string = ''
  #worker: string = ''
  #workerTarget: string = ''
  #enabled: boolean = true
  #page: string = ''
  /**
   * the window the worker's `windows.getLastFocused()` reports focused, or -1
   * for another app; undefined for the first normal window.
   */
  #focusedWinID: number | undefined

  private constructor(profile: string, opts: Readonly<LaunchOpts>) {
    this.#profile = profile
    this.#opts = opts
  }

  get extensionID(): string {
    return this.#extensionID
  }

  /** the throwaway profile folder. */
  get profile(): string {
    return this.#profile
  }

  /**
   * quits at once, skipping pages' unload handlers, and saves the session as the
   * menu's Exit does.
   */
  async quit(): Promise<void> {
    await this.quitBy(async () => {
      await this.#send('Browser.close', {})
    })
  }

  /** quits another way, eg by the menu's Exit, which pages can slow. */
  async quitBy(quit: () => Promise<void>): Promise<void> {
    await quit()
    await this.#proc?.exited
    this.#ws?.close()
    await waitForExit(this.#profile)
  }

  /** starts again on the same profile, after `quit()`. */
  async restart(): Promise<void> {
    await this.#start('Restart')
  }

  /**
   * edits the synced file while Chromium is closed, as an editor would: the
   * one in the profile holding the text from.
   */
  async editClosed(from: string, to: string): Promise<void> {
    for (const {file, text} of await this.#closedFiles())
      if (text === from) return void (await file.write(to))
    throw Error(`no closed file holds ${JSON.stringify(from)}`)
  }

  /** whether the synced file holds the text while Chromium is closed. */
  async holdsClosed(want: string): Promise<boolean> {
    return (await this.#closedFiles()).some(({text}) => text === want)
  }

  /** attaches to the first page whose URL ends with the path. */
  async attach(path: string): Promise<string> {
    const target = await waitFor(async () => {
      const rsp = await this.#send('Target.getTargets', {})
      return rsp.result?.targetInfos?.find(
        info => info.type === 'page' && info.url.endsWith(path)
      )
    }, path)
    const session = (
      await this.#send('Target.attachToTarget', {
        targetId: target.targetId,
        flatten: true
      })
    ).result?.sessionId
    if (!session) throw Error(`no session for ${path}`)
    // the target reports the page's URL from the start, but a new tab shows
    // a blank document, already complete, until the page commits. a page
    // that fails to load commits as Chromium's error page.
    await waitFor(
      async () =>
        ((await this.evalIn(
          session,
          `(location.href.endsWith(${JSON.stringify(path)}) || location.protocol === 'chrome-error:') && document.readyState === 'complete'`
        )) as boolean) || undefined,
      `${path} to load`
    )
    return session
  }

  /** whether a page whose URL ends with the path is open. */
  /**
   * stops the extension's worker, as Chromium does after about 30 s idle, so its
   * in-memory state is gone; reattachWorker() follows the next one an event
   * starts.
   */
  async stopWorker(): Promise<void> {
    await this.evalWorker('globalThis.stale = true')
    await this.#send('Target.closeTarget', {targetId: this.#workerTarget})
    // a waiting event can start the next worker at once, under the same target
    // and session, so either no worker or an unmarked one means it stopped.
    await waitFor(async () => {
      if (
        !(await this.targets()).some(
          target => target.targetId === this.#workerTarget
        )
      )
        return true
      // unanswered if the worker stops meanwhile.
      return await Promise.race([
        this.evalWorker('!globalThis.stale'),
        Bun.sleep(500)
      ])
    }, 'the worker to stop')
  }

  /**
   * reloads the extension, as Update in chrome://extensions does: its worker
   * restarts with an onInstalled update, and its pages close, so the options
   * page opens again.
   */
  async reloadExtension(): Promise<void> {
    await this.#reloadBy(
      `chrome.developerPrivate.reload('${this.#extensionID}', {failQuietly: true})`
    )
  }

  /**
   * turns on "Allow in Incognito", without which the extension never hears of
   * a private window. Chromium reloads it for that, unless it's on already.
   */
  async allowPrivate(): Promise<void> {
    if (await this.evalPage('chrome.extension.isAllowedIncognitoAccess()'))
      return
    await this.#reloadBy(
      `chrome.developerPrivate.updateExtensionConfiguration({extensionId: '${this.#extensionID}', incognitoAccess: true})`
    )
  }

  /**
   * turns on "Allow access to file URLs" by its switch in the extension's
   * details, which are there only if the manifest asks for file access.
   * Chromium reloads the extension for that.
   */
  async allowFileURLs(): Promise<void> {
    await this.#reloadBy(
      `(async () => {
        const find = () => document.querySelector('extensions-manager')?.shadowRoot
          .querySelector('extensions-detail-view')?.shadowRoot
          .querySelector('#allow-on-file-urls')?.shadowRoot
          .querySelector('cr-toggle')
        for (let i = 0; i < 50 && !find(); i++)
          await new Promise(resolve => setTimeout(resolve, 100))
        if (!find()) throw Error('no "Allow access to file URLs" switch')
        find().click()
      })()`,
      `chrome://extensions/?id=${this.#extensionID}`
    )
  }

  /** opens DevTools for a page, in a window of its own. */
  async openDevTools(url: string): Promise<void> {
    const targetId = (await this.targets()).find(
      info => info.type === 'page' && info.url === url
    )?.targetId
    const rsp = await this.#send('Target.openDevTools', {targetId})
    if (!rsp.result?.targetId) throw Error(`no DevTools for ${url}`)
  }

  /** closes any DevTools, which `chrome.windows.remove()` can fail to. */
  async closeDevTools(): Promise<void> {
    for (const {url, targetId} of await this.targets())
      if (url.startsWith('devtools:'))
        await this.#send('Target.closeTarget', {targetId})
  }

  /**
   * deletes the extension's stored state, as clearing its site data does. the
   * synced file stays.
   */
  async clearData(): Promise<void> {
    const rsp = await this.#send(
      'Storage.clearDataForOrigin',
      {
        origin: `chrome-extension://${this.#extensionID}`,
        storageTypes: 'indexeddb'
      },
      this.#page
    )
    if (rsp.error) throw Error(rsp.error.message)
  }

  /**
   * turns the extension off, as its switch in chrome://extensions does: its
   * worker stops and its pages close, and `restart()` leaves it off.
   */
  async disableExtension(): Promise<void> {
    await this.#setEnabled(false)
  }

  /** turns the extension on again, which reports no start event. */
  async enableExtension(): Promise<void> {
    await this.#setEnabled(true)
    await this.#attachWorker()
    await this.#openOptions()
  }

  /**
   * reopens the last closed window, eg the last session's, as Ctrl+Shift+T
   * does, which headless Chromium doesn't handle. through a second extension,
   * since Linear Tabs doesn't have the permission.
   */
  async reopenWin(): Promise<void> {
    const dir = join(this.#profile, 'restorer')
    await Bun.write(
      join(dir, 'manifest.json'),
      JSON.stringify({
        manifest_version: 3,
        name: 'restorer',
        version: '1',
        permissions: ['sessions'],
        background: {service_worker: 'worker.js'}
      })
    )
    await Bun.write(
      join(dir, 'worker.js'),
      `chrome.sessions.getRecentlyClosed().then(closed =>
        chrome.sessions.restore(closed.find(({window}) => window).window.sessionId))`
    )
    const rsp = await this.#send('Extensions.loadUnpacked', {path: dir})
    if (rsp.error) throw Error(rsp.error.message)
  }

  /** opens a page in a new tab and attaches to it. */
  async openPage(url: string): Promise<string> {
    await this.#send('Target.createTarget', {url})
    return await this.attach(url)
  }

  /** every target Chromium reports: pages, workers, and its own UI. */
  async targets(): Promise<
    readonly {type: string; url: string; targetId: string}[]
  > {
    return (await this.#send('Target.getTargets', {})).result?.targetInfos ?? []
  }

  async reattachWorker(): Promise<void> {
    await this.#attachWorker()
  }

  /** closes a page by its path, from outside it, as a window's X does. */
  async closePage(path: string): Promise<void> {
    const rsp = await this.#send('Target.getTargets', {})
    const target = rsp.result?.targetInfos?.find(
      info => info.type === 'page' && info.url.endsWith(path)
    )?.targetId
    if (!target) throw Error(`no ${path} page`)
    await this.#send('Target.closeTarget', {targetId: target})
  }

  async hasPage(path: string): Promise<boolean> {
    const rsp = await this.#send('Target.getTargets', {})
    return (
      rsp.result?.targetInfos?.some(
        info => info.type === 'page' && info.url.endsWith(path)
      ) ?? false
    )
  }

  /** the options page's session, in its own popup window. */
  get page(): string {
    return this.#page
  }

  /** renders a page of HTML at a fixed size, as a JPEG, eg for the store. */
  async renderHTML(html: string, w: number, h: number): Promise<Uint8Array> {
    return await this.#render(html, w, h, 'jpeg')
  }

  /**
   * a throwaway page's body, captured: PNG keeps transparency, JPEG has none.
   */
  async #render(
    html: string,
    w: number,
    h: number,
    format: 'png' | 'jpeg'
  ): Promise<Uint8Array> {
    const target = (
      await this.#send('Target.createTarget', {url: 'about:blank'})
    ).result?.targetId
    if (!target) throw Error('no page to render on')
    const session = (
      await this.#send('Target.attachToTarget', {
        targetId: target,
        flatten: true
      })
    ).result?.sessionId
    if (!session) throw Error('no session to render in')
    try {
      await this.fixSize(session, w, h)
      if (format === 'png')
        await this.#send(
          'Emulation.setDefaultBackgroundColorOverride',
          {color: {r: 0, g: 0, b: 0, a: 0}},
          session
        )
      await this.evalIn(
        session,
        `document.body.style.margin = '0'; document.body.innerHTML = ${JSON.stringify(html)}; Promise.all([...document.images].map(img => img.decode()))`
      )
      const rsp = (await this.#send(
        'Page.captureScreenshot',
        {
          format,
          ...(format === 'jpeg' ? {quality: 92} : {}),
          clip: {x: 0, y: 0, width: w, height: h, scale: 1}
        },
        session
      )) as {result?: {data?: string}}
      if (!rsp.result?.data) throw Error('no render')
      return Uint8Array.fromBase64(rsp.result.data)
    } finally {
      await this.#send('Target.closeTarget', {targetId: target})
    }
  }

  /** fixes the size a page lays out and is captured at, in pixels. */
  async fixSize(session: string, w: number, h: number): Promise<void> {
    await this.#send(
      'Emulation.setDeviceMetricsOverride',
      {width: w, height: h, deviceScaleFactor: 1, mobile: false},
      session
    )
  }

  /** a JPEG of a page as it is, at its size from `fixSize()`. */
  async screenshot(session: string): Promise<Uint8Array> {
    const rsp = (await this.#send(
      'Page.captureScreenshot',
      {format: 'jpeg', quality: 100},
      session
    )) as {result?: {data?: string}}
    if (!rsp.result?.data) throw Error('no screenshot')
    return Uint8Array.fromBase64(rsp.result.data)
  }

  /** reloads a page and waits for its new document. */
  async reload(session: string): Promise<void> {
    await this.evalIn(session, 'globalThis.stale = true')
    await this.#send('Page.reload', {}, session)
    await waitFor(
      async () =>
        ((await this.evalIn(
          session,
          'document.readyState === "complete" && !globalThis.stale'
        )) as boolean) || undefined,
      'the page to reload'
    )
  }

  /**
   * a WebP of the whole page at a width, its height fitted to the content, as
   * the page really renders.
   */
  /** emulates the system's light or dark mode for a page. */
  async colorScheme(session: string, scheme: 'light' | 'dark'): Promise<void> {
    await this.#send(
      'Emulation.setEmulatedMedia',
      {features: [{name: 'prefers-color-scheme', value: scheme}]},
      session
    )
  }

  /**
   * a screenshot at width, as tall as the page unless height fixes it, as a
   * window does.
   */
  /**
   * scale is device pixels per CSS pixel, eg 2 for a sharp image on
   * high-density screens.
   */
  async capture(
    session: string,
    width: number,
    fixedHeight?: number,
    scale = 1,
    opts: {format?: 'webp' | 'png'; scrollTo?: string | undefined} = {}
  ): Promise<Uint8Array> {
    const metrics = {deviceScaleFactor: scale, mobile: false, width}
    await this.#send(
      'Emulation.setDeviceMetricsOverride',
      {...metrics, height: 600},
      session
    )
    const height =
      fixedHeight ??
      Number(
        await this.evalIn(
          session,
          'Math.ceil(document.body.getBoundingClientRect().bottom + ' +
            'parseFloat(getComputedStyle(document.body).marginBottom))'
        )
      )
    await this.#send(
      'Emulation.setDeviceMetricsOverride',
      {...metrics, height},
      session
    )
    // a store shot shows the page, not a headless scrollbar beside it, and
    // blank room below lets a section scroll to the top; both undone after.
    // only a shot that scrolls gets the room: the confirm is a full-height
    // column, which the room would squeeze to its smallest.
    const framed = opts.format === 'png'
    if (framed)
      await this.evalIn(
        session,
        `document.documentElement.style.scrollbarWidth = 'none'; ${opts.scrollTo ? "document.body.style.paddingBottom = '100vh'" : ''}`
      )
    await this.evalIn(
      session,
      opts.scrollTo
        ? `(el => window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 16))(document.querySelector(${JSON.stringify(opts.scrollTo)}))`
        : 'window.scrollTo(0, 0)'
    )
    const rsp = (await this.#send(
      'Page.captureScreenshot',
      opts.format === 'png' ? {format: 'png'} : {format: 'webp', quality: 90},
      session
    )) as {
      result?: {data?: string}
    }
    if (framed)
      await this.evalIn(
        session,
        `document.documentElement.style.scrollbarWidth = ''; document.body.style.paddingBottom = ''; window.scrollTo(0, 0)`
      )
    if (!rsp.result?.data) throw Error('no screenshot')
    return Uint8Array.fromBase64(rsp.result.data)
  }

  /**
   * moves focus to a window, or -1 for another app, and reports it to the
   * worker's windows.onFocusChanged listeners; headless Chromium reports focus
   * only as a window opens.
   */
  async focus(winID: number): Promise<void> {
    await this.focusUnreported(winID)
    await this.evalWorker(
      `chrome.windows.onFocusChanged.dispatch(${winID}), undefined`
    )
  }

  /**
   * moves focus without the event, as Chromium does with a page focused
   * (https://issues.chromium.org/issues/41116352): only the worker's
   * `windows.getLastFocused()`, which it polls, says so.
   */
  async focusUnreported(winID: number): Promise<void> {
    this.#focusedWinID = winID
    await this.#fakeFocus()
  }

  /** the first normal window, the one the tests' tabs are in. */
  async normalWinID(): Promise<number> {
    return (await this.evalWorker(
      `chrome.windows.getAll({windowTypes: ['normal']}).then(wins => wins[0].id)`
    )) as number
  }

  async evalWorker(expr: string): Promise<unknown> {
    return await this.evalIn(this.#worker, expr)
  }

  async evalPage(expr: string): Promise<unknown> {
    return await this.evalIn(this.#page, expr)
  }

  /**
   * clicks an element's center as a mouse does, so the page sees a user
   * gesture, which a picker needs.
   */
  async click(session: string, selector: string): Promise<void> {
    const {x, y} = (await this.evalIn(
      session,
      `(el => {
        // a click lands only on what the window shows.
        el.scrollIntoView({block: 'nearest', behavior: 'instant'})
        const rect = el.getBoundingClientRect()
        return {x: rect.x + rect.width / 2, y: rect.y + rect.height / 2}
      })(document.querySelector(${JSON.stringify(selector)}))`
    )) as {x: number; y: number}
    for (const type of ['mousePressed', 'mouseReleased'])
      await this.#send(
        'Input.dispatchMouseEvent',
        {type, x, y, button: 'left', clickCount: 1},
        session
      )
  }

  /** presses Escape as a keyboard does. */
  async pressEscape(session: string): Promise<void> {
    for (const type of ['rawKeyDown', 'keyUp'])
      await this.#send(
        'Input.dispatchKeyEvent',
        {type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27},
        session
      )
  }

  async evalIn(session: string, expr: string): Promise<unknown> {
    const rsp = await this.#send(
      'Runtime.evaluate',
      {expression: expr, awaitPromise: true, returnByValue: true},
      session
    )
    if (rsp.error) throw Error(rsp.error.message)
    if (rsp.result?.exceptionDetails)
      throw Error(JSON.stringify(rsp.result.exceptionDetails))
    return rsp.result?.result?.value
  }

  /** writes the OPFS file the tests sync. */
  async writeFile(text: string): Promise<void> {
    await this.evalWorker(`(async () => {
      const root = await navigator.storage.getDirectory()
      const handle = await root.getFileHandle(${JSON.stringify(this.filename)}, {create: true})
      const writable = await handle.createWritable()
      await writable.write(${JSON.stringify(text)})
      await writable.close()
    })()`)
  }

  async readFile(): Promise<string> {
    return String(
      await this.evalWorker(`(async () => {
        const root = await navigator.storage.getDirectory()
        const handle = await root.getFileHandle(${JSON.stringify(this.filename)})
        return await (await handle.getFile()).text()
      })()`)
    )
  }

  /**
   * sets a setting in the extension's local store, as the options page would.
   */
  async setLocal(key: string, val: unknown): Promise<void> {
    await this.evalPage(`new Promise((resolve, reject) => {
      const req = indexedDB.open('linear-tabs')
      req.onsuccess = () => {
        const tx = req.result.transaction('local', 'readwrite')
        tx.objectStore('local').put(${JSON.stringify(val)}, ${JSON.stringify(key)})
        tx.oncomplete = () => resolve(undefined)
        tx.onerror = () => reject(tx.error)
      }
    })`)
  }

  /** writes the file, then picks it as the options page would. */
  async pick(text: string): Promise<void> {
    await this.writeFile(text)
    await this.evalPage(`(async () => {
      const root = await navigator.storage.getDirectory()
      const handle = await root.getFileHandle(${JSON.stringify(this.filename)})
      await new Promise((resolve, reject) => {
        const req = indexedDB.open('linear-tabs')
        req.onsuccess = () => {
          const tx = req.result.transaction('local', 'readwrite')
          tx.objectStore('local').put(handle, 'handle')
          tx.oncomplete = resolve
          tx.onerror = () => reject(tx.error)
        }
      })
    })()`)
    await this.sendMsg({type: 'Picked'})
  }

  /** sends a message from the options page to the worker and waits for it. */
  async sendMsg(msg: object): Promise<void> {
    await this.evalPage(`chrome.runtime.sendMessage(${JSON.stringify(msg)})`)
  }

  /**
   * reads the file again, as when the browser regains focus: the worker has
   * no Resume message anymore, so a dispatched focus checks the file.
   */
  async resume(): Promise<void> {
    await this.focus(await this.normalWinID())
  }

  /**
   * the normal windows, one line per tab: `pin`, then `[group]`, then the
   * URL, so a test can compare the browser at a glance.
   */
  async tabs(): Promise<string[][]> {
    return (await this.evalWorker(`(async () => {
      const wins = await chrome.windows.getAll({populate: true, windowTypes: ['normal']})
      // throws with only an incognito window open.
      const groups = wins.length ? await chrome.tabGroups.query({}) : []
      return wins.map(win => win.tabs.map(tab => [
        tab.pinned ? 'pin ' : '',
        tab.groupId === -1 ? '' : '[' + groups.find(group => group.id === tab.groupId).title + '] ',
        tab.url || tab.pendingUrl
      ].join('')))
    })()`)) as string[][]
  }

  async status(): Promise<
    | {
        filename?: string
        lastSyncAt?: number
        problems: {type: string; line?: number; code?: string}[]
      }
    | undefined
  > {
    return (await this.evalPage(`new Promise(resolve => {
      const req = indexedDB.open('linear-tabs')
      req.onsuccess = () => {
        const get = req.result.transaction('local').objectStore('local').get('status')
        get.onsuccess = () => resolve(get.result)
      }
    })`)) as
      | {
          lastSyncAt?: number
          problems: {type: string; line?: number; code?: string}[]
        }
      | undefined
  }

  /**
   * waits until the worker has no browser change left to write, which only its
   * memory says: the file has them all, on two polls in a row, or nothing has
   * synced for as long as one can wait, eg when a question or manual sync holds
   * them. a file write landing sooner would merge with the change.
   */
  async waitForQuiet(): Promise<void> {
    let last: string | undefined
    let since = performance.now()
    await waitFor(async () => {
      const isWritten = await this.#isWritten()
      // each sync says when it was, or what's wrong.
      const next = JSON.stringify([isWritten, await this.status()])
      if (next !== last) since = performance.now()
      last = next
      const stillMillis = performance.now() - since
      return stillMillis >= (isWritten ? pollMillis : quietMillis) || undefined
    }, 'the worker to go quiet')
  }

  async [Symbol.asyncDispose](): Promise<void> {
    this.#ws?.close()
    this.#proc?.kill('SIGINT') // as Ctrl+C.
    try {
      await this.#proc?.exited
      await waitForExit(this.#profile)
    } finally {
      await rm(this.#profile, {recursive: true, force: true})
      running.delete(this)
    }
  }

  /**
   * disposes without waiting on promises, for a run that's exiting with the
   * test cut short, eg by its timeout or Ctrl+C.
   */
  kill(): void {
    // not SIGINT, which could take longer than an exiting run should.
    Bun.spawnSync(['pkill', '--signal', 'KILL', '--full', this.#profile])
    while (Bun.spawnSync(['pgrep', '--full', this.#profile]).success)
      Bun.sleepSync(pollMillis)
    rmSync(this.#profile, {recursive: true, force: true})
  }

  /**
   * answers each http(s) request with a page titled by titleFor, so every
   * tab loads at once with the title a file gives it, and none reaches the
   * network. a URL with no title fails, as offline. bodyFor fills the page,
   * eg so a video shows more than a blank page. a title that's a promise
   * holds the page until it settles.
   */
  async servePages(
    titleFor: (url: string) => Promise<string | undefined> | string | undefined,
    bodyFor: (title: string) => string = () => '',
    /** the URLs answered; the rest load for real. */
    urlPatterns: readonly string[] = ['http://*', 'https://*']
  ): Promise<void> {
    this.#titleFor = titleFor
    this.#bodyFor = bodyFor
    await this.#send('Fetch.enable', {
      patterns: urlPatterns.map(urlPattern => ({urlPattern}))
    })
  }

  async #answer(ev: Readonly<CDPResponse>): Promise<void> {
    const params = ev.params
    if (!params?.requestId) return
    const {requestId} = params
    const title = await this.#titleFor(params.request?.url ?? '')
    if (title == null)
      return void (await this.#send('Fetch.failRequest', {
        requestId,
        errorReason: 'InternetDisconnected'
      }))
    const html = `<!doctype html><title>${Bun.escapeHTML(title)}</title>${this.#bodyFor(title)}`
    await this.#send('Fetch.fulfillRequest', {
      requestId,
      responseCode: 200,
      responseHeaders: [{name: 'Content-Type', value: 'text/html'}],
      body: new TextEncoder().encode(html).toBase64()
    })
  }

  /**
   * whether a sync now would write nothing. asks the page, since the worker may
   * be stopped.
   */
  async #isWritten(): Promise<boolean> {
    const {text, snap} = (await this.evalPage(`(async () => {
      const root = await navigator.storage.getDirectory()
      const handle = await root.getFileHandle(${JSON.stringify(this.filename)}, {create: true})
      const text = await (await handle.getFile()).text()
      const wins = await chrome.windows.getAll({populate: true, windowTypes: ['normal']})
      // throws with only an incognito window open.
      const groups = wins.length ? await chrome.tabGroups.query({}) : []
      const newTab = tab => ({
        id: tab.id,
        url: tab.url || tab.pendingUrl,
        title: tab.title,
        pinned: tab.pinned,
        groupID: tab.groupId
      })
      return {
        text,
        snap: {
          wins: wins.map(win => ({id: win.id, tabs: win.tabs.map(newTab)})),
          groups: groups.map(group => ({id: group.id, winID: group.windowId, title: group.title}))
        }
      }
    })()`)) as {text: string; snap: Snap}
    const doc = parse(text)
    if (doc.type === 'Failed') return false
    for (const {tabs} of snap.wins)
      for (const tab of tabs) tab.title = readTitle(tab.url, tab.title)
    const {commentsByTabID, gapsByWinID} = readSession(doc, snap, new Map())
    return serialize(merge(doc, snap, commentsByTabID, gapsByWinID)) === text
  }

  /** the profile's stored files, the synced one among them. */
  async #closedFiles(): Promise<{file: Bun.BunFile; text: string}[]> {
    const dir = join(this.#profile, 'Default', 'File System')
    const files = []
    for await (const path of new Bun.Glob('**/*').scan({cwd: dir})) {
      const file = Bun.file(join(dir, path))
      files.push({file, text: await file.text()})
    }
    return files
  }

  async #start(how: 'Install' | 'Restart'): Promise<void> {
    const profile = this.#profile
    // left by the last run, naming its ports.
    for (const name of ['DevToolsActivePort', 'UIDevToolsActivePort'])
      await rm(join(profile, name), {force: true})
    this.#proc = Bun.spawn(
      [
        ...newEnvCmd(profile, this.#opts.display),
        ...this.#installCmd,
        'chromium',
        ...(this.#opts.display ? [] : ['--headless=new']),
        `--user-data-dir=${profile}`,
        '--remote-debugging-port=0',
        '--no-first-run',
        '--no-default-browser-check',
        ...(this.#opts.args ?? []),
        // a URL would open beside what a restart opens.
        ...(how === 'Install' ? ['about:blank'] : [])
      ],
      {stdout: 'ignore', stderr: 'ignore'}
    )
    const port = await waitFor(async () => {
      const file = Bun.file(join(profile, 'DevToolsActivePort'))
      return (await file.exists())
        ? (await file.text()).split('\n')[0]
        : undefined
    }, 'DevToolsActivePort')
    const version = (await (
      await fetch(`http://127.0.0.1:${port}/json/version`)
    ).json()) as {webSocketDebuggerUrl: string}
    const ws = new WebSocket(version.webSocketDebuggerUrl)
    await new Promise(resolve => ws.addEventListener('open', resolve))
    this.#ws = ws
    ws.addEventListener('message', ev => {
      const rsp = JSON.parse(String(ev.data)) as CDPResponse
      if (rsp.method === 'Fetch.requestPaused') return void this.#answer(rsp)
      if (rsp.id == null) return
      this.#pending.get(rsp.id)?.(rsp)
      this.#pending.delete(rsp.id)
    })
    this.#focusedWinID = undefined
    if (!this.#enabled) return
    await this.#attachWorker()
    await this.#openOptions()
  }

  /** runs code on chrome://extensions that reloads the extension. */
  async #reloadBy(
    expr: string,
    url: string = 'chrome://extensions/'
  ): Promise<void> {
    const old = this.#workerTarget
    const extensions = await this.openPage(url)
    await this.evalIn(extensions, expr)
    await this.closePage(url)
    await waitFor(async () => {
      const rsp = await this.#send('Target.getTargets', {})
      return (
        !rsp.result?.targetInfos?.some(info => info.targetId === old) ||
        undefined
      )
    }, 'the old worker to stop')
    await this.#attachWorker()
    await this.#openOptions()
  }

  /** attaches to the extension's worker. */
  async #attachWorker(): Promise<void> {
    let seen: unknown[] = []
    const worker = await waitFor(async () => {
      const rsp = await this.#send('Target.getTargets', {})
      const infos = rsp.result?.targetInfos ?? []
      seen = infos.map(info => [info.type, info.url, info.targetId])
      return infos.find(
        info =>
          info.type === 'service_worker' &&
          info.url.startsWith('chrome-extension://')
      )
    }, 'the extension service worker').catch((err: unknown) => {
      throw Error(`${String(err)}; targets are ${JSON.stringify(seen)}`)
    })
    this.#extensionID = new URL(worker.url).host
    this.#workerTarget = worker.targetId
    const session = (
      await this.#send('Target.attachToTarget', {
        targetId: worker.targetId,
        flatten: true
      })
    ).result?.sessionId
    if (!session) throw Error('no service worker session')
    this.#worker = session
    // attaching can beat the worker's script, which defines chrome.
    await waitFor(
      async () =>
        (await this.evalWorker('typeof chrome')) === 'object' || undefined,
      'the worker to start'
    )
    // a new worker has the real one again.
    await this.#fakeFocus()
  }

  /** has the worker see the harness's focus, where it's faked. */
  async #fakeFocus(): Promise<void> {
    const winID = this.#focusedWinID ?? (await this.normalWinID())
    const expr = fakeFocusExpr(winID, this.#opts.display)
    if (expr) await this.evalWorker(expr)
  }

  async #setEnabled(enabled: boolean): Promise<void> {
    const extensions = await this.openPage('chrome://extensions/')
    await this.evalIn(
      extensions,
      `chrome.management.setEnabled('${this.#extensionID}', ${enabled})`
    )
    this.#enabled = enabled
    await this.closePage('chrome://extensions/')
  }

  async #openOptions(): Promise<void> {
    await this.evalWorker(
      `chrome.windows.create({url: 'chrome-extension://${this.#extensionID}/opts.html', type: 'popup'})`
    )
    this.#page = await this.attach('opts.html')
  }

  async #send(
    method: string,
    params: object,
    sessionId?: string
  ): Promise<CDPResponse> {
    const id = this.#nextID++
    if (!this.#ws) throw Error('Chromium is closed')
    this.#ws.send(
      JSON.stringify({id, method, params, ...(sessionId ? {sessionId} : {})})
    )
    return await new Promise(resolve => this.#pending.set(id, resolve))
  }
}

/**
 * kills whatever is still running. a test that times out never reaches the end
 * of its `using` block, so a file launching that way calls this at its end.
 */
export function killRunning(): void {
  for (const chromium of running) chromium.kill()
  running.clear()
  installed = undefined
}

/** a signal, eg Ctrl+C, would otherwise end the run with Chromium left. */
function killOnSignal(): void {
  if (listens) return
  listens = true
  for (const [signal, code] of [
    ['SIGINT', 130],
    ['SIGTERM', 143]
  ] as const)
    process.on(signal, () => {
      killRunning()
      process.exit(code)
    })
}

/**
 * replaces the worker's `windows.getLastFocused()` with one reporting the
 * window, or -1 for another app, since headless Chromium reports a window
 * focused always. nothing on a display, where focus is real: a fake there had
 * the demo video's tabs open while the editor still had focus.
 */
export function fakeFocusExpr(
  winID: number,
  display: string | undefined
): string | undefined {
  if (display) return
  const win =
    winID === -1 ? '{focused: false}' : `{id: ${winID}, focused: true}`
  return `chrome.windows.getLastFocused = async () => (${win}), undefined`
}

/**
 * the start of a command that runs with an empty environment, so even headless
 * Chromium can't reach the owner's screen or session bus, where a `mailto:` URL
 * opened their mail app. HOME is the profile, so nothing lands in their home
 * folder.
 */
export function newEnvCmd(
  profile: string,
  display: string | undefined
): string[] {
  return [
    'env',
    '--ignore-environment',
    ...(display ? [`DISPLAY=${display}`] : []),
    `HOME=${profile}`,
    `TMPDIR=${join(profile, tempDir)}`,
    `PATH=${join(profile, stubDir)}:${process.env['PATH']}`
  ]
}

/**
 * installs linear-tabs once, for launches to copy. its Chromium has quit but is
 * never disposed, so `killRunning()` removes the profile.
 */
async function newInstalled(): Promise<Chromium> {
  const chromium = await Chromium.launch()
  await chromium.disableExtension()
  await chromium.quit()
  // the launch makes its own of the first three. the rest are the options page's
  // window and what linear-tabs stored.
  for (const path of [
    'packed',
    stubDir,
    tempDir,
    'Default/Sessions',
    'Default/IndexedDB'
  ])
    await rm(join(chromium.profile, path), {recursive: true, force: true})
  return chromium
}

/**
 * Chromium's helper processes outlive the main one by a moment and write into
 * the profile, so this waits for them to exit.
 */
async function waitForExit(profile: string): Promise<void> {
  await waitFor(
    async () =>
      (await Bun.$`pgrep --full ${profile}`.nothrow().quiet()).exitCode === 1 ||
      undefined,
    'Chromium to exit'
  )
}

/** polls until the check returns a value, or throws after the timeout. */
export async function waitFor<T>(
  check: () => Promise<T | undefined>,
  what: string,
  timeoutMillis = 10_000
): Promise<T> {
  const until = performance.now() + timeoutMillis
  let last: unknown
  for (;;) {
    const val = await check().catch((err: unknown) => {
      last = err
      return undefined
    })
    if (val !== undefined && val !== false) return val
    if (val !== undefined) last = val
    if (performance.now() > until)
      throw Error(`timed out waiting for ${what}; last: ${String(last)}`)
    await Bun.sleep(pollMillis)
  }
}
