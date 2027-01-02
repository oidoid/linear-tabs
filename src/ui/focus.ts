import {firstWord} from '../core/parse.ts'

/** what showing a line needs from the browser; false when it's gone. */
export type Focuser = {
  focusTab(tabID: number, winID: number): Promise<boolean>
  focusWin(winID: number): Promise<boolean>
}

/** a line whose click shows a tab, or without a tab's ID, a window. */
export type ShownLine = {text: string; winID: number; tabID?: number}

/** how far the mouse moves between press and release before it's a drag. */
const dragPx: number = 3

/** shows a line's tab or window; a note when it has closed since. */
export async function showLine(
  line: Readonly<ShownLine>,
  focuser: Readonly<Focuser>
): Promise<string | undefined> {
  const shown =
    line.tabID == null
      ? await focuser.focusWin(line.winID)
      : await focuser.focusTab(line.tabID, line.winID)
  return shown ? undefined : formatClosed(line.text)
}

export function formatClosed(text: string): string {
  return `Already closed: ${text}`
}

/** a tab's line, its URL styled. */
export function tabNodes(text: string, doc: Document): (Node | string)[] {
  const url = doc.createElement('span')
  url.className = 'url'
  url.textContent = firstWord(text)
  return [url, text.slice(url.textContent.length)]
}

/**
 * makes a line a button that shows its window or tab, or plain again. it's not
 * a `<button>`, whose text doesn't select and copy with the rest. its list
 * answers it, by `listenShow()`.
 */
export function setShows(
  el: HTMLElement,
  kind: 'Window' | 'Tab' | undefined
): void {
  if (!kind) {
    for (const name of ['role', 'tabindex', 'title']) el.removeAttribute(name)
    return
  }
  el.role = 'button'
  el.tabIndex = 0
  el.title = `Show this ${kind.toLowerCase()}.`
}

/**
 * calls back with each of a list's lines from `setShows()` that's clicked, or
 * that gets a key a `<button>` answers.
 */
export function listenShow(
  list: HTMLElement,
  show: (line: HTMLElement) => void
): void {
  let pressed: MouseEvent | undefined
  list.addEventListener('mousedown', ev => (pressed = ev))
  list.addEventListener('click', ev => {
    const line = lineOf(ev)
    // a drag across its text selects it, which also ends in a click. one with
    // no press, eg a screen reader's, has no detail.
    const drags =
      ev.detail > 0 &&
      pressed &&
      Math.hypot(ev.clientX - pressed.clientX, ev.clientY - pressed.clientY) >
        dragPx
    // Shift extends a selection to the click.
    if (line && !drags && !ev.shiftKey) show(line)
  })
  list.addEventListener('keydown', ev => {
    const line = lineOf(ev)
    if (!line || (ev.key !== 'Enter' && ev.key !== ' ')) return
    ev.preventDefault()
    show(line)
  })
}

/**
 * a Focuser over Chromium; a closed tab or window rejects, which reads as gone.
 */
export const chromeFocuser: Readonly<Focuser> = {
  async focusTab(tabID, winID) {
    try {
      await browser.tabs.update(tabID, {active: true})
      await browser.windows.update(winID, {focused: true})
      return true
    } catch {
      return false
    }
  },
  async focusWin(winID) {
    try {
      await browser.windows.update(winID, {focused: true})
      return true
    } catch {
      return false
    }
  }
}

function lineOf(ev: Event): HTMLElement | undefined {
  return (
    (ev.target as Element).closest<HTMLElement>('[role="button"]') ?? undefined
  )
}
