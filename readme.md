# Linear Tabs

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

Linear Tabs reads and writes one file through Chromium's [File System Access API](https://developer.mozilla.org/en-US/docs/Web/API/File_System_API). It never sees a path, only a handle to the file you picked.

- Browser to file: a change to tabs, groups, or windows marks the file out of date. Linear Tabs writes the whole file 500 ms after the last change, at most once a second, and right away when Chromium loses focus, so the file is current before you switch to your editor. Each write goes through Chromium's swap file, so an editor never sees half a write. Just before writing, it checks the file's modified time and size again: if you saved since it read the file, your save is read and applied instead of overwritten. Unchanged lines keep their exact text, comments, and spacing.
- File to browser: there's no file watcher; browsers don't offer one to extensions. Instead, Linear Tabs checks the file's modified time and size whenever a Chromium window gains focus, whether you return from another app, such as your editor, or move between Chromium windows, and at browser startup and extension reload. A check costs one file stat; the file is read and applied only when it changed. So an edit takes effect when you return to the browser, not when you save.
- Keeping the handle: the handle is stored in the extension's IndexedDB, so it survives restarts, but the read and write grant doesn't, unless you allowed it on every visit. Granting it again needs a click, so syncing waits for **Open File…**, which asks for the stored file with no picker.

See [Which Side Wins](#which-side-wins) for what happens when both sides changed.

### The Focus Loop

| When                                                | Linear Tabs                                                                                |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| A tab, group, or window changes                     | Writes the file 500 ms after the last change, at most once a second.                       |
| Chromium reports losing focus                       | Writes a pending change right away.                                                        |
| Any Chromium window gains focus                     | Checks the file's modified time and size, and reads and applies it only if either changed. |
| Browser startup, extension reload, or a file picked | Reads the file.                                                                            |

None of these happen while syncing by hand.

Some window managers, eg GNOME on Wayland, never report Chromium losing focus to another app. The check doesn't depend on it: Chromium still reports a window gaining focus when you click back, and every such report checks the file. Without the loss report, a browser change is written by its 500 ms timer rather than at the switch.

A pending prompt window comes back to the front when you return from another app, but not when you move between Chromium windows, so you can look at the tabs it lists. Without a loss report, a return reads as a move.

## Design

### Which Side Wins

While syncing by hand, you choose: Read File… or Write File…. Otherwise:

- A file edit is read when any Chromium window [gains focus](#the-focus-loop), at startup (once session restore settles), and when a file is picked.
- A browser change is [written](#file-access) after 500 ms with no further changes, at most once a second, and right away when Chromium loses focus.
- When both changed, the later wins: the file's modified time against the first browser change since the last write. A title change never wins, because titles don't drive sync.
- A file just picked or created that's blank is written from the browser, never read as "close everything".
- After the extension reloads, by **Update** in `chrome://extensions` or Chromium updating it, the newer side wins too: the file only if its modified time or size changed since Linear Tabs last read or wrote it; otherwise the browser, so a tab opened just before the reload, within the write gap, reaches the file rather than closing. A reload waits for the same settle as a browser start, below, since a browser start may report an update too; then the start wins. A reload is told from a browser start by `runtime.onInstalled`'s `update` reason; at a browser start (`runtime.onStartup`) the file always wins, since session restore may not have brought every tab back, and a nearly empty browser must never overwrite it: until restore settles, no browser change is written and no focus reads the file.

### Safety

The file is the truth, but no edit can lose tabs silently:

- A parse error pauses syncing: nothing changes in the browser, and the file isn't written until it parses.
- An edit the browser can't fully match, eg a tab that fails to open, shows under **Errors** and on the badge, and the file is left as you wrote it, so a later browser change is what rewrites it.
- An edit that closes more than 10 tabs or a window whose every tab closes, or opens more than 10 tabs or a window that isn't only new tabs, asks first, in one prompt window listing them. Every question there is approved with **Apply**, except Clear Backups…, whose **Delete** is red, since it can't be undone. A window of only new tabs, as Ctrl+N opens, never asks by itself, but when the prompt window does show, it counts as a window there, as in the backups Diff column. The don't-ask settings cover only these automatic syncs of edits you make to the file yourself, as their notes say: a change started by a button always asks, whatever its size and the settings. So the first change after picking a file asks, since a picked file may be stale, and so do a backup's **Restore…**, **Read File…**, and **Write File…**, even when nothing would change. Until a file edit is answered, that version of the file is never overwritten, and a newer edit replaces the question in the open prompt window, so Apply and Cancel always answer what it shows. **Cancel**, or closing the prompt window, unsyncs the file, so nothing is applied, nothing is written, and nothing asks again until you open the file again; a Cancel of Restore…, Read File…, or Write File… instead changes nothing and keeps the file linked.
- Every write and approved restore is preceded by a backup of the file's text, the last 50 kept, unless backups are disabled or the newest backup has the same text, so repeated writes over unchanged text don't push older versions out. Disabling keeps the saved backups. A restore while they are off writes without saving the current text first, and its confirm says so. Only **Clear Backups…** deletes them, after asking.
- Nothing Linear Tabs writes is misread: a group name that would read as a tab or the pinned group is escaped, eg `Work\:` and `\pin`.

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

From the browser to the file, the [merge](src/core/merge.ts) builds a new document from the snapshot, keeping the file's lines wherever they still match: a line is rewritten only when its tab's URL or title changed. A group name that would read as a tab or the pinned group is escaped, eg `Work\:` and `\pin`.

## Storage

Everything lives in IndexedDB, in three stores:

- Local: the file handle (which extension storage can't hold), the settings, the last file stamp, the last status, whether a picked file's first change is still to ask, and the file version last approved in the prompt window.
- Session: sync state, comments by tab ID, and window gaps, cleared at browser start, since tab IDs last only a session. After a restart, comments re-attach by URL.
- Backups: the last 50 file versions.

All listeners register at the top of the service worker, so Chromium can wake it for them; state that must survive the worker stopping is in the session store.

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
