import type {ListLine} from '../../core/listing.ts'

/** what showing a listed line needs from the browser; false when it's gone. */
export type Focuser = {
  focusTab(tabID: number, winID: number): Promise<boolean>
  focusWin(winID: number): Promise<boolean>
}

/**
 * shows a listed line's tab or window, leaving the confirm open and
 * pending; a note when it has closed since.
 */
export async function showLine(
  line: Readonly<ListLine>,
  focuser: Readonly<Focuser>
): Promise<string | undefined> {
  const shown =
    'tabID' in line
      ? await focuser.focusTab(line.tabID, line.winID)
      : 'winID' in line
        ? await focuser.focusWin(line.winID)
        : true
  return shown ? undefined : `Already closed: ${line.text}`
}

/**
 * whether a key activates a line that shows its tab or window, which is a div so its text still
 * selects: the keys a `<button>` answers.
 */
export function activatesButton(key: string): boolean {
  return key === 'Enter' || key === ' '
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
