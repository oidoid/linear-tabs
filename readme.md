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

Parsing turns a `.tabs` file into a document and back. The format, including indents, line endings, and error codes, is specified in [`docs/spec.md`](docs/spec.md).

- **[Model](src/core/model.ts):** the document: windows of groups and tabs, and tabs with their comments, each keeping the line it came from.
- **[Parser](src/core/parse.ts):** reads text into a document, or into every error by line.
- **[Serializer](src/core/serialize.ts):** writes a document back from its kept lines, so an unchanged document is written exactly as it was read.
- **[URL helpers](src/core/url.ts):** tell a URL from a group name, normalize it, and recognize new tab pages.

For example, this file holds two windows, split by the blank line:

```text
pin
  https://mail.example/ Mail
work
  https://docs.example/ Docs
    draft due Friday
  https://wiki.example/ Wiki

https://news.example/ News
```

Parsing splits the file into lines, reads each line's indent, tells what each line is, and builds the document tree. Every node keeps its raw line, so writing back leaves unchanged lines as they were:

```mermaid
flowchart LR
  file["<b>.tabs file</b><br>text"]
  lines["<b>Lines</b><br>raw text + indent"]
  kinds["<b>Classified lines</b><br>blank · group · tab · comment"]
  doc["<b>Doc</b><br>windows<br>└ groups<br>&nbsp;&nbsp;&nbsp;└ tabs"]
  file -- split --> lines
  lines -- classify --> kinds
  kinds -- build --> doc
  lines -. keep raw text .-> doc
```

## Sync Logic

Sync logic turns the file into browser changes and the browser back into the file. It's plain functions over a snapshot of the browser, so all of it runs in unit tests against a [fake browser](src/test/fake-browser.ts).

From the file to the browser:

1. **Snapshot:** the browser's windows, tabs, and groups, read at once as a [`Snap`](src/core/model.ts).
2. **Match:** [`match()`](src/core/match.ts) pairs each window, group, and tab in the file with one in the browser where it can, per [Tab and Group Reuse](#tab-and-group-reuse), so a matched tab is moved rather than reloaded.
3. **Diff:** [`diff()`](src/core/diff.ts) turns the pairing into a list of ops: create a window or tab, pin, ungroup, move, group, rename a group, and close. Placement is relative ("after this tab or group"), resolved against the live browser just before each op, so no tab lands inside another group.
4. **Execute:** [`apply()`](src/core/execute.ts) runs the ops in order, retrying a failed op once after 200 ms. Up to three passes of snapshot, diff, and execute run, so a partial apply still converges. If the browser still doesn't match, each op left is reported as a failure, so a browser that never matches is never taken for synced.

From the browser to the file, [`merge()`](src/core/merge.ts) builds the document from a snapshot, keeping each unchanged line's raw text, comments, blank-line gaps, indent style, and line endings. A line is rewritten only when its tab's URL or title changed. Comments and gaps are remembered by browser ID between merges, so they stay with their tab. A group name that would read as a tab or the pinned section is escaped, eg `Work\:` and `\pin`, so nothing written is misread.

Before a change applies, it can be shown for confirmation:

- **Counts:** [`readClosing()` and `readOpening()`](src/core/diff.ts) give the tabs and whole windows a file edit would close and open.
- **Listing:** [`listChanges()`](src/core/listing.ts) shows the change as a unified diff in `.tabs` form, `-` for closing and `+` for opening, with unchanged runs collapsed around one line of context. A write to the file is listed as a [line diff](src/core/text-diff.ts) of its text instead.

### Tab and Group Reuse

Linear Tabs always reuses what it can instead of closing and reopening it, so a page never reloads, and a group keeps its color and collapsed state:

- **Tabs** match by URL, never by title: the k-th copy of a URL in a window pairs with the k-th copy there, then leftovers pair across windows and move. Only the surplus copies of a URL close or open. All new tab pages (`chrome://newtab/`, `about:blank`, and the others) count as one URL.
- **Groups** match by the tabs they share, then by name, then by order within a window. A renamed group is renamed, a moved one moved, and a group whose tabs all changed keeps its ID.
- **Windows** match by the URLs they share, ties broken by tabs already in place. A window of only new tabs, such as the one Chromium opens at startup, is reused, and so is a window whose tabs all changed.

Chrome deletes a group once it's empty, so a group whose tabs all leave for other groups, keeping none and closing none, can't be kept. The same goes for a window whose tabs all leave before any tab arrives.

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
