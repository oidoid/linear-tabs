# Linear Tabs

## Permissions and Privacy

Linear Tabs requires three permissions:

| Permission      | Why                                                                                              | Warning                                         |
| --------------- | ------------------------------------------------------------------------------------------------ | ----------------------------------------------- |
| `tabs`          | Reading every tab's URL and title, which is the whole job. Without it, `chrome.tabs` hides both. | Chrome warns it can read your browsing history. |
| `tabGroups`     | Reading, creating, renaming, and moving tab groups.                                              | None.                                           |
| `notifications` | Desktop notifications about errors, so a parse error is seen while you're in your editor.        | None.                                           |

100% offline. No accounts, no tracking, no network requests of any kind. All data stays on device.

Private windows are never synced. Linear Tabs runs in them only if you turn on **Allow in Incognito** for it in `chrome://extensions`, and even then a private window's tabs never reach the `.tabs` file or its backups, and file edits never touch them.

## Parsing

Parsing splits a `.tabs` file into lines and builds a document tree, keeping each line's raw text for writing back. The [spec](docs/spec.md) defines the format.

```mermaid
flowchart LR
  file["<b>.tabs file</b><br>text"]
  lines["<b>Lines</b><br>raw text + indent"]
  kinds["<b>Classified lines</b><br>blank · group · tab · comment"]
  doc["<b>Doc</b><br>windows<br>└ groups<br>&nbsp;&nbsp;&nbsp;└ tabs"]
  file -- split --> lines
  lines -- classify --> kinds
  kinds -- build --> doc
```

## .tabs ↔ Browser Reconciliation

Reconciliation keeps the `.tabs` file and the browser in step, in both directions.

Reconciliation starts by snapshotting browser state and matching the parsed file against it. Each window, group, and tab in the file is paired with one in the browser where it can be:

- Tabs pair by URL, never by title: copies of a URL pair in order within a window, then leftovers pair across windows. All new tab pages count as one URL.
- Groups pair by the tabs they share, then by name, then by position in the window.
- Windows pair by the URLs they share.

```mermaid
flowchart LR
  doc["<b>Doc</b><br>the parsed file"]
  snap["<b>Snap</b><br>the browser's windows, tabs, and groups"]
  matching["<b>Matching</b><br>file and browser pairs"]
  ops["<b>Ops</b><br>create · move · group · close"]
  browser["<b>Browser</b><br>matching the file"]
  next["<b>New Doc</b><br>the browser, in the file's lines"]
  doc -- match --> matching
  snap -- match --> matching
  matching -- diff --> ops
  ops -- execute --> browser
  matching -- merge --> next
```

From the file to the browser, the [diff](src/core/diff.ts) turns the pairing into ops: create, pin, move, group, rename, and close. The [executor](src/core/execute.ts) runs them, placing each tab relative to its neighbors in the live browser, so no tab lands inside another group.

From the browser to the file, the [merge](src/core/merge.ts) builds a new document from the snapshot, keeping the file's lines wherever they still match.

Reconciliation guarantees:

- Unchanged lines are written exactly: a line is rewritten only when its tab's URL or title changed. Comments, blank-line gaps, indents, and line endings stay as they were.
- Tabs and groups are reused, not reopened: a matched tab is moved, so its page never reloads, and a matched group keeps its color and collapsed state.
- Nothing is reported synced that isn't: a failed op is retried once, and the browser is read and diffed again, up to three passes. Whatever still doesn't match is reported as a failure.
- Nothing written is misread: a group name that would read as a tab or the pinned section is escaped, eg `Work\:` and `\pin`.
- Changes can be confirmed first: the tabs and windows an edit would [close and open](src/core/diff.ts) are counted, and the [listing](src/core/listing.ts) shows the change as a unified diff in `.tabs` form, or as a [line diff](src/core/text-diff.ts) for a write to the file.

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
