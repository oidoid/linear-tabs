// a hidden X screen, for what headless Chromium lacks, eg its menu.
import {existsSync} from 'node:fs'
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {waitFor} from './chromium.ts'

/** an Xvfb screen; dispose to stop it. needs Xvfb and xdotool. */
export class HiddenDisplay {
  static async new(
    size: {readonly w: number; readonly h: number} = {w: 1280, h: 800}
  ): Promise<HiddenDisplay> {
    const home = await mkdtemp(join(tmpdir(), 'linear-tabs-display-'))
    const name = freeDisplay()
    const cmd = [
      'Xvfb',
      name,
      '-screen',
      '0',
      `${size.w}x${size.h}x24`,
      '-nolisten',
      'tcp'
    ]
    const display = new HiddenDisplay(
      name,
      home,
      Bun.spawn([...newXEnvCmd(name, home), ...cmd], {
        stdout: 'ignore',
        stderr: 'ignore'
      })
    )
    try {
      await waitFor(
        // Bun.file() doesn't see sockets.
        async () =>
          await Promise.resolve(existsSync(toSocketPath(name)) || undefined),
        'Xvfb'
      )
    } catch (err) {
      await display[Symbol.asyncDispose]()
      throw err
    }
    return display
  }

  /** eg, `:99`. */
  readonly name: string
  readonly #home: string
  readonly #proc: Bun.Subprocess

  private constructor(name: string, home: string, proc: Bun.Subprocess) {
    this.name = name
    this.#home = home
    this.#proc = proc
  }

  /** picks Exit in Chromium's menu by keyboard. the menu is native, not a page. */
  async pickExit(): Promise<void> {
    const wins = await this.#xdotool(
      'search',
      '--onlyvisible',
      '--class',
      'chromium'
    )
    const win = wins.split('\n')[0]!
    await this.#xdotool('windowraise', win)
    await this.#xdotool('windowfocus', win)
    await Bun.sleep(300)
    // no window manager runs, so a click is what activates the window.
    await this.#xdotool('mousemove', '400', '400', 'click', '1')
    await Bun.sleep(300)
    await this.#xdotool('key', 'alt+f')
    await Bun.sleep(700) // the menu opening.
    await this.#xdotool('key', 'x')
  }

  /** clicks a point on the screen, as a mouse does. */
  async click(x: number, y: number): Promise<void> {
    await this.#xdotool('mousemove', `${x}`, `${y}`, 'click', '1')
  }

  /**
   * types a path in Chromium's file picker, GTK's here, and presses its Open or
   * Save by its Alt key. Enter would close the picker with no file.
   */
  async pickFile(path: string, button: 'Open' | 'Save'): Promise<void> {
    const picker = await this.#focusPicker()
    // over the suggested name.
    if (button === 'Save') await this.#xdotool('key', 'ctrl+a')
    await this.#xdotool('type', path)
    await this.#closePicker(picker, button === 'Open' ? 'alt+o' : 'alt+s')
  }

  /** closes Chromium's file picker without picking. */
  async cancelPicker(): Promise<void> {
    const picker = await this.#focusPicker()
    await this.#closePicker(picker, 'Escape')
  }

  async [Symbol.asyncDispose](): Promise<void> {
    this.#proc.kill()
    await this.#proc.exited
    await rm(this.#home, {recursive: true, force: true})
  }

  /**
   * presses the key until the picker closes, since GTK ignores it at times, eg
   * while the picker lists a folder.
   */
  async #closePicker(picker: string, key: string): Promise<void> {
    await waitFor(async () => {
      if (!(await this.#searchPickers()).includes(picker)) return true
      await this.#xdotool('key', key)
      return undefined
    }, 'the file picker to close')
  }

  /** waits for the file picker and focuses it, since no window manager does. */
  async #focusPicker(): Promise<string> {
    const picker = await waitFor(
      async () => (await this.#searchPickers())[0],
      'the file picker'
    )
    await this.#xdotool('windowfocus', '--sync', picker)
    return picker
  }

  /** the open file pickers' window IDs. */
  async #searchPickers(): Promise<string[]> {
    const cmd = [
      ...newXEnvCmd(this.name, this.#home),
      'xdotool',
      'search',
      '--onlyvisible',
      '--name',
      // "Select a file this site can read", or to save, "Warning: this site can
      // see edits you make".
      'this site can '
    ]
    // xdotool fails when it finds none.
    const text = await Bun.$`${cmd}`.nothrow().quiet().text()
    return text.split('\n').filter(id => id !== '')
  }

  async #xdotool(...args: readonly string[]): Promise<string> {
    const cmd = [...newXEnvCmd(this.name, this.#home), 'xdotool', ...args]
    return (await Bun.$`${cmd}`.quiet().text()).trim()
  }
}

/** the lowest display number with no X server, eg, `:99`. */
function freeDisplay(): string {
  for (let num = 99; ; num++)
    if (
      !existsSync(toSocketPath(`:${num}`)) &&
      !existsSync(`/tmp/.X${num}-lock`)
    )
      return `:${num}`
}

/** an empty environment, so nothing reaches the owner's screen. */
function newXEnvCmd(display: string, home: string): string[] {
  return [
    'env',
    '--ignore-environment',
    `HOME=${home}`,
    `DISPLAY=${display}`,
    `PATH=${process.env['PATH']}`
  ]
}

function toSocketPath(display: string): string {
  return `/tmp/.X11-unix/X${display.slice(1)}`
}
