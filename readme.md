# <img src="public/icon.svg" alt="" width="32" height="32"> Linear Tabs

A Chrome extension to mirror every browser window, tab, and tab group to one plaintext `.tabs` file, both ways.

- Edit the file, and Linear Tabs opens, closes, moves, pins, and groups tabs to match.
- Change tabs in the browser, and Linear Tabs rewrites the file.
- Comments under a tab survive, and so does the file's formatting for anything unchanged.

## Terminology

- Window: a browser window. In the file, windows are separated by blank lines.
- Group: a tab group. In the file, a name line with its tabs indented under it. An unnamed group's name line is blank.
- Pinned group: a window's first group when it's named "pin". Its tabs are the window's pinned tabs.
- Tab: a browser tab. In the file, one line holding its URL and optionally its title.
- New tab page: the browser's empty page, eg `chrome://newtab/` or `about:blank`.
- Comment: a line indented under a tab. It stays with that tab.
- Blank: a blank line, empty or only whitespace. Blanks separate windows and open unnamed groups.
- Gap: the blank lines before a window, kept as written for formatting.
- Line: one line of the `.tabs` file.
- Raw line: a line's exact text as read. It's written back unchanged unless what it holds changed.
- Doc: the parsed file, as windows of groups and tabs, each keeping its raw line.
- Snap: a snapshot of browser state, with its windows, tabs, and groups read all at once. It's short-lived, taken for one sync and then dropped.
- Op: one browser operation, eg open, move, group, or close a tab.

## Use

1. Click the Linear Tabs toolbar icon to open the options page.

   The page lists the file buttons one to a row, each with a short note beside it saying what it does, or why it's disabled. **View File** shows the file's current text below that list, read fresh each time it opens and again after each sync while open, even when it has parse errors; another click hides it. **Read File…** and **Write File…** are for [Manual Sync](#manual-sync). The buttons that use the file are disabled until one is picked, and while Chromium has dropped access to it.

2. Click **Create File…** (it suggests `linear.tabs`) or **Open File…**. An empty file is filled with the browser's windows right away. A file that isn't empty is read, and before the browser changes to match it, the prompt window lists what would close, open, move, or regroup and asks to apply it; a file that already matches the browser asks nothing.

   The options page's status names the file and when it last synced, eg **`weekend.tabs`** last synced 2026-12-17 Thu 3:30p, or why syncing is paused. Times read this way everywhere: the ISO date, the weekday, and a 12-hour clock, in local time.

3. Edit the file in any editor and save. When you click back into Chromium, Linear Tabs applies the edit.
4. Change tabs in Chromium. Linear Tabs writes the file 500 ms after the last change, at most once a second, and right away when Chromium loses focus.

Safety:

- A parse error pauses syncing until the file is fixed. The toolbar badge shows the number of errors, a desktop notification names the first error's line, and the options page lists every error under **Errors**.
- A file edit that would close more than 10 tabs or a window asks first, and so does one that would open more than 10 tabs or a new window. One edit that does both asks once, listing both. The prompt window shows each affected window in `.tabs` form, diff style: closing lines marked `-` in red, opening lines marked `+` in green, and their unchanged neighbors as muted context, with longer unchanged runs collapsed to `…`. Click a `-` line to show that tab or window, then come back to answer. **Apply** makes the changes. **Cancel**, or closing the prompt window, unsyncs the file: nothing is applied or written, the options page shows no file, and you open the file again to retry. A checkbox under **Settings** on the options page, unchecked by default, turns these questions off, for automatic syncs of your own file edits only; a change started by a button always asks: **Don't ask before a text edit closes or opens more than 10 tabs or a window.**
- Before a write or a restore, Linear Tabs backs up the file's current text, unless the newest backup already holds that text or **Disable backups.** is checked on the options page. The options page lists the last 50 backups, each with its **Diff** from the backup before it, counted by tab the way sync matches them, and windows by how many there are, a window of only a new tab included: eg `+1/-0 Windows, +3/-1 Tabs`, or **Rearranged** for moves, pins, and regrouping, **Text Only** for titles and comments, and **Errors** when either doesn't parse. Each also has **View**, which shows or hides its text under its row; **Diff**, which shows instead how it differs from the backup before it, `-` lines red and `+` lines green, or just Text Only when no line differs but its ending, as in Write File…'s confirm; and **Restore…**, which asks first, listing what would close and open. Several rows can be open at once. Checking **Disable backups.** under **Settings** stops new backups and keeps the saved ones, still listed and restorable; unchecking it resumes. **Clear Backups…**, above the list at its left, asks in the prompt window, listing each backup; its red **Delete** deletes them all, and Cancel or closing the window deletes nothing. It is disabled when there are none.
- If Chromium drops file access, as it does at a browser restart or extension reload, syncing stops and the options page shows no file. **Open File…** then first asks to allow the last file again, one click with no picker. Choose **Allow on every visit** there, if Chromium offers it, to skip that click at later restarts.

## Permissions and Privacy

Linear Tabs requires three permissions:

| Permission      | Why                                                                                              | Warning                                         |
| --------------- | ------------------------------------------------------------------------------------------------ | ----------------------------------------------- |
| `tabs`          | Reading every tab's URL and title, which is the whole job. Without it, `chrome.tabs` hides both. | Chrome warns it can read your browsing history. |
| `tabGroups`     | Reading, creating, renaming, and moving tab groups.                                              | None.                                           |
| `notifications` | Desktop notifications about errors, so a parse error is seen while you're in your editor.        | None.                                           |

100% offline. No accounts, no tracking, no network requests of any kind. All data stays on device.

Incognito windows, tabs, and tab groups are never synced.

## File Access

Linear Tabs reads and writes a file through Chromium's [File System Access API](https://developer.mozilla.org/en-US/docs/Web/API/File_System_API).

- Browser to file: a change to tabs, groups, or windows marks the file out of date. Linear Tabs writes the whole file 500 ms after the last change, at most once a second, and right away when Chromium loses focus, so the file is current before you switch to your editor. Each write goes through Chromium's swap file, so an editor never sees half a write. Just before writing, it checks the file's modified time and size again: if you saved since it read the file, your save is kept, not overwritten, and applied when you return to Chromium. Unchanged lines keep their exact text, comments, and spacing, except for normalizing line endings and indents.
- File to browser: there's no file watcher; browsers don't offer one to extensions. Instead, Linear Tabs checks the file's modified time and size whenever a Chromium window gains focus.
- Keeping the handle: the handle is stored in the extension's IndexedDB, so it survives restarts, but the read and write grant doesn't, unless the user allowed it. Granting it again needs a click, so syncing waits for **Open File…**, which asks for the stored file with no picker.
- Losing the handle: clearing the extension's data deletes the handle with everything else, so syncing stops and the options page shows no file.

### Manual Sync

A setting for syncing only when you ask. Check **Manual syncs only.** under **Settings** on the options page, and Linear Tabs stops syncing on its own: no reads on focus, at startup, or on reload, and no writes after a browser change or on losing focus. Instead you choose the direction each time, with two buttons listed under **View File**. They're always shown, but disabled until the setting is checked and a file is linked; each one's note says which is missing:

- **Read File…** makes the browser match the file.
- **Write File…** writes the browser to the file, after backing up its current text, unless **Disable backups.** is checked.

Each always asks first in the prompt window, even when nothing would change: Read File… shows what would close and open, as a file edit does, and Write File… shows the file's lines it would drop (`-`) and add (`+`). **Cancel** changes nothing and keeps the file linked. If the file or the browser changes before you answer, Apply asks again with the new diff.

**Open File…** only links the file: nothing is applied or written until you press Read File… or Write File…. **Create File…** still fills the new file with your windows and tabs right away, without asking, since a new file has nothing to lose. Comments in the file are kept across a browser restart: at startup, once session restore settles, Linear Tabs matches the file's comments to the browser's tabs without changing either, so a later Write File… keeps them, even for a tab that has since changed URL.

Unchecking the setting asks first, the file winning as at a browser start: the prompt window shows what would close and open, and sync runs on its own again once you Apply. Cancel keeps manual sync on. To keep the browser's tabs instead, press Write File… before unchecking. With nothing to change, unchecking asks nothing.

## Parsing

Parsing splits a `.tabs` file into lines and builds a document tree, keeping each line's raw text for writing back. The [spec](docs/spec.md) defines the format.

```mermaid
flowchart LR
  file["<b>.tabs file</b><br>text"]
  lines["<b>Lines</b><br>raw text + indent."]
  kinds["<b>Classified lines</b><br>blank · group · tab · comment"]
  doc["<b>Doc</b><br>windows<br>└ groups<br>&nbsp;&nbsp;&nbsp;└ tabs"]
  file -- split --> lines
  lines -- classify --> kinds
  kinds -- build --> doc
```

## .tabs ↔ Browser Sync

Sync starts by snapshotting browser state and matching the parsed file against it. Each window, group, and tab in the file is paired with one in the browser where it can be:

- Tabs pair by URL, never by title: copies of a URL pair in order within a window, then leftovers pair across windows. All new tab pages count as one URL.
- Groups pair by the tabs they share, then by name, then by position in the window.
- Windows pair by the URLs they share.

```mermaid
flowchart LR
  doc["<b>Doc</b><br>the parsed file."]
  snap["<b>Snap</b><br>the browser's windows, tabs, and groups."]
  matching["<b>Matching</b><br>file and browser pairs."]
  ops["<b>Ops</b><br>create · move · group · close"]
  browser["<b>Browser</b><br>matching the file."]
  next["<b>New Doc</b><br>the browser, in the file's lines."]
  doc -- match --> matching
  snap -- match --> matching
  matching -- diff --> ops
  ops -- execute --> browser
  matching -- merge --> next
```

From the file to the browser, the [diff](src/core/diff.ts) turns the pairing into ops: create, pin, move, group, rename, and close. Matched tabs are moved rather than reopened, so their pages never reload. The [executor](src/core/execute.ts) runs the ops, placing each tab relative to its neighbors in the live browser, so no tab lands inside another group. A failed op is retried on the next pass, after rereading the browser, up to three passes, then reported. For a confirm, the tabs and windows an edit would [close and open](src/core/diff.ts) are counted, and the [listing](src/core/listing.ts) shows the change as a unified diff in `.tabs` form, or as a [line diff](src/core/text-diff.ts) for a write to the file.

From the browser to the file, the [merge](src/core/merge.ts) builds a new document from the snapshot, keeping the file's lines wherever they still match: a line is rewritten only when its tab's URL or title changed. A group name that would read as a tab or the pinned group is escaped, eg `https\://a.example/` and `\pin`.

## Copyright and License

© oidoid.

### AGPL-3.0-only

This program is free software: you can redistribute it and/or modify it under
the terms of the GNU Affero General Public License as published by the Free
Software Foundation, either version 3 of the License, or (at your option) any
later version.

This program is distributed in the hope that it will be useful, but WITHOUT ANY
WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A
PARTICULAR PURPOSE. See the GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License along
with this program. If not, see <https://www.gnu.org/licenses/>.

```
╭>°╮┬┌─╮╭─╮┬┌─╮
╰──╯┴└─╯╰─╯┴└─╯
```
