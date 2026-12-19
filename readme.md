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

Parsing turns a `.tabs` file into a document and back. The format, including indents, line endings, and error codes, is specified in [`docs/spec.md`](docs/spec.md).

- **Model** ([`model.ts`](src/core/model.ts)): the document: windows of groups and tabs, and tabs with their comments, each keeping the line it came from.
- **Parser** ([`parse.ts`](src/core/parse.ts)): reads text into a document, or into every error by line.
- **Serializer** ([`serialize.ts`](src/core/serialize.ts)): writes a document back from its kept lines, so an unchanged document is written exactly as it was read.
- **URL helpers** ([`url.ts`](src/core/url.ts)): tell a URL from a group name, normalize it, and recognize new tab pages.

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

`readLines()` splits it into a `RawLine` per line, with its number, ending, and indent level. `Parser` then reads each line by its level and what's open, and builds the `Doc`. Each tab, group header, and comment keeps its `Line`:

```mermaid
flowchart LR
  subgraph raw["readLines(): a RawLine each"]
    direction TB
    L1["1 · level 0 · pin"]
    L2["2 · level 1 · https://mail.example/ Mail"]
    L3["3 · level 0 · work"]
    L4["4 · level 1 · https://docs.example/ Docs"]
    L5["5 · level 2 · draft due Friday"]
    L6["6 · level 1 · https://wiki.example/ Wiki"]
    L7["7 · blank"]
    L8["8 · level 0 · https://news.example/ News"]
  end
  subgraph doc["Doc: eol LF, indent two spaces"]
    direction TB
    W1["Win 1"]
    G1["Group pin, pinned"]
    T1["Tab Mail"]
    G2["Group work"]
    T2["Tab Docs"]
    C1["Comment draft due Friday"]
    T3["Tab Wiki"]
    W2["Win 2, gap: line 7"]
    T4["Tab News"]
    W1 --> G1 --> T1
    W1 --> G2 --> T2 --> C1
    G2 --> T3
    W2 --> T4
  end
  L1 -- "readTopLine(): not a URL, so a group header; first in its window and named pin, so pinned" --> G1
  L2 -- "readLine(): a URL under a group, so a tab" --> T1
  L3 -- "readTopLine(): a group header" --> G2
  L4 -- "readLine(): a tab" --> T2
  L5 -- "readLine(): level 2 under a tab, so its comment" --> C1
  L6 -- "readLine(): a tab" --> T3
  L7 -- "readBlanks(): next line at level 0, so a new window" --> W2
  L8 -- "readTopLine(): a URL, so a tab outside any group" --> T4
```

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
