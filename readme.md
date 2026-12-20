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

- Browser to file: a change to tabs, groups, or windows marks the file out of date. Linear Tabs writes the whole file 500 ms after the last change, at most once a second, and right away when Chromium loses focus, so the file is current before you switch to your editor. Each write goes through Chromium's swap file, so an editor never sees half a write. Just before writing, it checks the file's modified time and size again: if you saved since it read the file, your save is kept, not overwritten, and merged when you return to Chromium. Unchanged lines keep their exact text, comments, and spacing, except for normalizing line endings and indents.
- File to browser: there's no file watcher; browsers don't offer one to extensions. Instead, Linear Tabs checks the file's modified time and size whenever a Chromium window gains focus.
- Keeping the handle: the handle is stored in the extension's IndexedDB, so it survives restarts, but the read and write grant doesn't, unless the user allowed it. Granting it again needs a click, so syncing waits for **Open File…**, which asks for the stored file with no picker.
- Losing the handle: clearing the extension's data deletes the handle with everything else, so syncing stops and the options page shows no file.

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

### Which Side Wins

Both, mostly: a sync merges the file's edits and the browser's changes since the last sync, so neither undoes the other.

- Linear Tabs keeps the text it last wrote or read as the base. A sync [diffs](src/core/three-way.ts) the base against the file for your edits, and against the browser, written in the base's lines, for tab changes, then applies both.
- A tab with its comments, a group's name line, and a blank line are each one unit, so changes to different units never conflict, eg closing one tab while commenting on its neighbor.
- When both sides changed the same unit, or one added to a group the other deleted, the file wins, and the browser's version is backed up first. Eg a tab closed in the browser whose line you commented on reopens, and a group renamed on both sides takes the file's name. A title change never wins, and isn't backed up.
- When the merge wouldn't parse, eg each side closed a different tab of a two-tab group, the file wins whole, with the same backup.
- A file edit is read when a Chromium window gains focus, not on a browser change while you're editing: the browser's changes wait, unwritten, and are merged when you return.
- The file wins whole with no base to merge: for a file just picked, a backup's Restore, and at browser startup, once session restore settles, since a nearly empty browser must never overwrite the file. Until restore settles, no browser change is written and no focus reads the file.
- A blank file just picked or created is written from the browser, never read as "close everything".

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
