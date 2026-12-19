# Linear Tabs

## Permissions

Linear Tabs requires three permissions:

| Permission      | Why                                                                                              | Warning                                         |
| --------------- | ------------------------------------------------------------------------------------------------ | ----------------------------------------------- |
| `tabs`          | Reading every tab's URL and title, which is the whole job. Without it, `chrome.tabs` hides both. | Chrome warns it can read your browsing history. |
| `tabGroups`     | Reading, creating, renaming, and moving tab groups.                                              | None.                                           |
| `notifications` | Desktop notifications about errors, so a parse error is seen while you're in your editor.        | None.                                           |

100% offline. No accounts, no tracking, no network requests of any kind. All data stays on device.

## Parsing

The parser reads a `.tabs` file into a document of windows, groups, tabs, and comments, and the serializer writes a document back ([`parse.ts`](src/core/parse.ts), [`serialize.ts`](src/core/serialize.ts), [`model.ts`](src/core/model.ts)). The format is specified in [`docs/spec.md`](docs/spec.md).

- **Raw lines:** every window, group, tab, and comment keeps the line it came from, so writing an unchanged document reproduces the file exactly, and a change rewrites only the lines it touches.
- **Errors:** a file that doesn't parse yields every error, not just the first, each with its line number, a code (E1, E2, or E3), and a message, so all of them can be fixed in one pass.
- **Indents:** a tab or two spaces is one level, and a lone space is half of one. Only a comment may sit at a half level; any other line there is error E3. On write, every non-blank line is re-indented in the file's more common style, and blank lines keep their whitespace.
- **Line endings:** every line is written with the file's more common ending, LF or CRLF, and a missing final newline stays missing.
- **Empty files:** a file that's empty or holds only blank lines reads as one `about:blank` tab, which every browser has.

## Sync Logic

Sync logic turns the file into browser changes and the browser back into the file. It's plain functions over a snapshot of the browser, so all of it runs in unit tests against a fake browser ([`fake-browser.ts`](src/test/fake-browser.ts)).

From the file to the browser:

1. **Snapshot:** the browser's windows, tabs, and groups, read at once ([`model.ts`](src/core/model.ts)).
2. **Match:** each window, group, and tab in the file is paired with one in the browser where it can be ([`match.ts`](src/core/match.ts)), per [Tab and Group Reuse](#tab-and-group-reuse), so a matched tab is moved rather than reloaded.
3. **Diff:** the pairing becomes a list of ops: create a window or tab, pin, ungroup, move, group, rename a group, and close ([`diff.ts`](src/core/diff.ts)). Placement is relative ("after this tab or group"), resolved against the live browser just before each op, so no tab lands inside another group.
4. **Execute:** the ops run in order, and a failed op is retried once after 200 ms ([`execute.ts`](src/core/execute.ts)). Up to three passes of snapshot, diff, and execute run, so a partial apply still converges. If the browser still doesn't match, each op left is reported as a failure, so a browser that never matches is never taken for synced.

From the browser to the file, **merge** builds the document from a snapshot, keeping each unchanged line's raw text, comments, blank-line gaps, indent style, and line endings ([`merge.ts`](src/core/merge.ts)). A line is rewritten only when its tab's URL or title changed. Comments and gaps are remembered by browser ID between merges, so they stay with their tab. A group name that would read as a tab or the pinned section is escaped, eg `Work\:` and `\pin`, so nothing written is misread.

Before a change applies, it can be shown for confirmation:

- **Counts:** `readClosing()` and `readOpening()` give the tabs and whole windows a file edit would close and open ([`diff.ts`](src/core/diff.ts)).
- **Listing:** the change as a unified diff in `.tabs` form, `-` for closing and `+` for opening, with unchanged runs collapsed around one line of context ([`listing.ts`](src/core/listing.ts)). A write to the file is listed as a line diff of its text instead ([`text-diff.ts`](src/core/text-diff.ts)).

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
