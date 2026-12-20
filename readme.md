# <img src="public/icon.svg" alt="" width="32" height="32"> Linear Tabs

A Chromium extension to mirror every browser window, tab, and tab group to one plaintext `.tabs` file, both ways.

- Edit the file, and Linear Tabs opens, closes, moves, pins, and groups tabs to match.
- Change tabs in the browser, and Linear Tabs rewrites the file.
- Comments under a tab survive, and so does the file's formatting for anything unchanged.

```tabs
Pin
  https://mail.example.com/ Inbox
https://docs.example.com/ Docs
  A comment about the Docs tab.
Reading
  https://bun.sh/ Bun
  https://nodejs.org/ Node.js

  https://example.com/ A tab in an unnamed group


https://example.org/ A tab in a second window
```

The format is specified in [`docs/spec.md`](docs/spec.md).

If you like [Linear Text](https://lineartext.com/), you'll like Linear Tabs.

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

## Use Cases

Use Linear Tabs if you want to:

- **Edit tabs as text.** Reorder, regroup, or prune dozens of tabs with your editor's search, cut, and paste instead of dragging them one at a time.
- **Keep a record.** The file is plaintext, so you can search it, diff it, and put it under version control to see how a session changed.
- **Annotate tabs.** Comments under a tab stay with it, so a reading list can carry notes about why each tab is open.
- **Plan sessions ahead.** Write a window of tabs before you need them, and the browser opens them when you save.

Don't use it if you want to:

- **Sync tabs across devices.** Linear Tabs mirrors one browser profile to one file. Pointing two browsers at the same synced file makes them fight over it; use your browser's own sync instead.
- **Use Firefox or Safari.** Linear Tabs runs only in [Chromium-based browsers](#browser-support).
- **Avoid granting tab access.** Linear Tabs reads every tab's URL and title. It keeps them on your computer, but if that access is a dealbreaker, this extension isn't for you.
- **Keep incognito tabs in the file.** Incognito windows are ignored, always.

### Browser Support

Linear Tabs needs Chromium 156 or later: Google Chrome, Chromium, Edge, Brave, Vivaldi, and other Chromium-based browsers should work, though only Chromium is tested. It doesn't work in Firefox or Safari, which don't implement the [File System Access API](https://developer.mozilla.org/en-US/docs/Web/API/File_System_API) that lets an extension keep reading and writing a file you picked.

## Install

Building needs [Bun](https://bun.sh); running needs a browser from [Browser Support](#browser-support).

1. Build it: `bun install`, then `bun run build`.
2. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, and pick [`public/`](public/).

## Incognito

Incognito windows, tabs, and tab groups are never synced.

- **Off by default:** Chromium runs Linear Tabs in incognito only if you turn on **Allow in Incognito** for it in `chrome://extensions`. Without it, Linear Tabs can't see incognito windows at all.
- **Ignored when allowed:** an incognito window's tabs, URLs, and titles never reach the `.tabs` file or its backups, and changing them never writes the file.
- **Untouched by file edits:** a file edit never closes, moves, pins, or regroups an incognito tab, and the tabs and windows it opens always go to normal windows.
- **Focus still counts:** with access allowed, switching to an incognito window from another app checks the file like any [Chromium window](#the-focus-loop), and an edit applies to normal windows only.

## Permissions and Privacy

100% offline. No accounts, no tracking, no network requests of any kind. All data stays on device.

- **No network requests:** no analytics, telemetry, or accounts, and no servers. A test checks that the built extension calls no network API and asks for no host access. Opening the tabs your file lists is the only traffic it causes, as if you'd opened them yourself.
- **Works offline:** syncing needs only the browser and your file.
- **Local only:** tab URLs and titles are read only to write your `.tabs` file. Besides that file, Linear Tabs keeps only the file handle, settings, backups of the file's earlier text, and sync state such as a pending confirmation, all in its own IndexedDB on your computer.
- **Incognito is ignored**, even when allowed, as described under [Incognito](#incognito).

Linear Tabs requires two permissions, plus access to the one file you pick:

| Permission                      | Why                                                                                                                                                | How it's granted                                                             |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `tabs`                          | Reading every tab's URL and title, which is the whole job. Without it, `chrome.tabs` hides both. Chromium warns it can read your browsing history. | At install, from the manifest. Chromium shows the warning and you accept it. |
| `tabGroups`                     | Reading, creating, renaming, and moving tab groups.                                                                                                | At install, from the manifest, with no warning.                              |
| File access, granted on picking | Reading and writing the one file you pick. Linear Tabs asks for no other file or folder.                                                           | When you pick or create the file.                                            |

## File Access

Linear Tabs reads and writes a file through Chromium's [File System Access API](https://developer.mozilla.org/en-US/docs/Web/API/File_System_API).

- Browser to file: a change to tabs, groups, or windows marks the file out of date. Linear Tabs writes the whole file 500 ms after the last change, at most once a second, and right away when Chromium loses focus, so the file is current before you switch to your editor. Each write goes through Chromium's swap file, so an editor never sees half a write. Just before writing, it checks the file's modified time and size again: if you saved since it read the file, your save is kept, not overwritten, and applied when you return to Chromium. Unchanged lines keep their exact text, comments, and spacing, except for normalizing line endings and indents.
- File to browser: there's no file watcher; browsers don't offer one to extensions. Instead, Linear Tabs checks the file's modified time and size whenever a Chromium window gains focus.
- Keeping the handle: the handle is stored in the extension's IndexedDB, so it survives restarts, but the read and write grant doesn't, unless the user allowed it. Granting it again needs a click, so syncing waits for **Open File…**, which asks for the stored file with no picker.
- Losing the handle: clearing the extension's data deletes the handle with everything else, so syncing stops and the options page shows no file.

### The Focus Loop

| When                                                | Linear Tabs                                                                                |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| A tab, group, or window changes                     | Writes the file 500 ms after the last change, at most once a second.                       |
| Chromium reports losing focus                       | Writes a pending change right away.                                                        |
| Any Chromium window gains focus                     | Checks the file's modified time and size, and reads and applies it only if either changed. |
| Browser startup, extension reload, or a file picked | Reads the file.                                                                            |

None of these happen while **Manual syncs only.** is checked.

Some window managers, eg GNOME on Wayland, never report Chromium losing focus to another app. The check doesn't depend on it: Chromium still reports a window gaining focus when you click back, and every such report checks the file. Without the loss report, a browser change is written by its 500 ms timer rather than at the switch.

A pending prompt window comes back to the front when you return from another app, but not when you move between Chromium windows, so you can look at the tabs it lists. Without a loss report, a return reads as a move.

If an edit seems missed, click another Chromium window, or switch to another app and back: each focus checks the file again.

## Design

### Safety

The file is the truth, but no edit can lose tabs silently:

- A parse error pauses syncing: nothing changes in the browser, and the file isn't written until it parses.
- An edit the browser can't fully match, eg a tab that fails to open, shows under **Errors** and on the badge, and the file is left as you wrote it, so a later browser change is what rewrites it.
- An edit that closes more than 10 tabs or a window whose every tab closes, or opens more than 10 tabs or a window that isn't only new tabs, asks first, in one prompt window listing them. A window of only new tabs, as Ctrl+N opens, never asks by itself. The don't-ask setting covers only automatic syncs of edits you make to the file yourself: a change started by a button always asks, so the first change after picking a file asks too, since a picked file may be stale. Until a file edit is answered, that version of the file is never overwritten, and a newer edit replaces the question. Cancelling a file edit, or closing the prompt window, unsyncs the file, so nothing applies, nothing is written, and nothing asks again until you open the file again.
- Every write and approved restore is preceded by a backup of the file's text, the last 50 kept, unless backups are disabled or the newest backup has the same text, so repeated writes over unchanged text don't push older versions out. Disabling backups keeps the saved ones.
- Nothing Linear Tabs writes is misread: a group name that would read as a tab or the pinned group is escaped, eg `Work\:` and `\pin`.

### Known Limits

- **A group whose tabs all leave for other groups**, keeping none and closing none, can't be kept, since Chromium deletes a group once it's empty. The same goes for a window whose tabs all leave before any tab arrives.
- **File access after a reload or restart** needs one **Open File…** click until you choose **Allow on every visit**, which Chromium offers only on that re-ask, not when you first pick the file, so expect one click after your first restart. From then on, access persists, even across uninstalling and reinstalling an unpacked copy: Chromium keeps the choice in its own site settings for the extension's ID, not in the extension's storage. A reinstall does forget the file itself, so choose it again. To revoke the choice, remove the extension's entry under File editing in Chromium's site settings.
- **A group name typed by hand** that starts with a URL, eg `Work: Q3` or `https://a.example/ notes`, reads as a tab, and its tabs as comments, since any scheme is a URL. Escape it, eg `Work\: Q3`. The close confirmation and backups cover a missed one.
- **`file://` URLs** open only with "Allow access to file URLs" on in the extension's settings; otherwise each is reported.
- **A window manager that reports no focus at all** misses file edits until Chromium's [focus](#the-focus-loop) changes, eg by clicking another Chromium window.
- **Titles that keep changing**, such as "(3) Inbox", cause a rewrite at most once a second.
- **A new tab extension** that reports its own URL isn't a new tab page, so a lone tab there is written as that URL rather than an empty file.

## Develop

| Command           | Does                                                                                                                                                                                               |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bun run test`    | Checks formatting, lints, type-checks with `bun check`, runs the unit tests, and builds.                                                                                                           |
| `bun test`        | Runs the unit tests only, against the fake browser in [`src/test/fake-browser.ts`](src/test/fake-browser.ts).                                                                                      |
| `bun lint`        | Lints, with the Bun version [`.bun-version`](.bun-version) pins.                                                                                                                                   |
| `bun run build`   | Bundles [`src/`](src/) into `public/dist/`, and writes `public/manifest.json` with the version stamped.                                                                                            |
| `bun run release` | Checks the version, runs the tests, builds, zips `public/` and the license, [`license.text`](license.text), into `dist/linear-tabs-<version>.zip`, then tags, pushes, and drafts a GitHub release. |
| `bun run start`   | Builds, then rebuilds on every change to `src/`.                                                                                                                                                   |
| `bun fmt`         | Formats everything.                                                                                                                                                                                |

The manifest's source is [`src/manifest.json`](src/manifest.json); the build copies it to `public/`, adding `version` from [`package.json`](package.json), the one place it's kept, and `version_name` as `v<version>+<commit time>.<commit>`, eg `v0.1.0+20261217T1453Z.1a2b3c4-dirty`, with the UTC time in ISO 8601 basic format, so `chrome://extensions` tells builds of one version apart; outside git, it leaves `version_name` out. [CI](.github/workflows/ci.yaml) runs `bun run test` on every push and pull request to `main`.

**Reload the extension after each build**: click the reload icon on Linear Tabs' card in `chrome://extensions`. A build rewrites `public/` in place, and until you reload, the running extension mixes old and new code, which can show errors there.

Not covered by automated tests, so check by hand: file access surviving a browser restart (it needs a real profile and file picker), real focus events on your window manager (GNOME on Wayland reports no loss of focus to another app, and others report no window between two Chromium windows, which only costs an extra file check), and "Allow access to file URLs".

### Publish

Releases go to the Chrome Web Store by hand, from the zip `bun run release` makes; nothing uploads to the store automatically.

1. `bun run release <version>`, with a version newer than the last zip in `dist/`, since the store rejects a repeated or older one; without one, it uses `package.json`'s. It checks the version first, runs `bun run test`, writes the version to `package.json` and commits it only once the tests pass, then builds and zips `public/` and the license. Then it tags the commit `v<version>`, pushes the commit and tag together, makes a draft GitHub release with the zip, and prints the steps left.
2. Upload the zip in the [developer dashboard](https://chrome.google.com/webstore/devconsole), under **Package**, and update the listing and screenshots if they changed.
3. Submit for review.
4. Publish the draft GitHub release once the store accepts it.

Keep the zips in `dist/`: the version check reads them to find the last release.

### Parsing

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

### .tabs ↔ Browser Sync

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

### Project Layout

- [`src/`](src/): the manifest's source, [`manifest.json`](src/manifest.json), File System Access types in `types/`, and tests that the name, icons, and privacy promises hold across the project.
- [`src/core/`](src/core/): the pure core, with the model, parser, writer, `diff`, `merge`, and the write schedule.
- [`src/worker/`](src/worker/): the service worker, with its listeners, the sync loop, file I/O, IndexedDB, and the Chromium adapter.
- [`src/ui/`](src/ui/): the pages, each in its own folder, [`opts/`](src/ui/opts/) and [`prompt/`](src/ui/prompt/), with their shared formatting.
- [`public/`](public/): the pages and icon (`icon.svg` and its `icon-*.png` sizes), plus the built manifest and bundles, loaded unpacked.
- [`src/test/`](src/test/): the fake browser, test helpers, and fixtures.
- [`bin/`](bin/): the scripts `package.json` runs from the repo root, for build and release, with their tests.
- [`docs/`](docs/): the format spec.
- [`license.text`](license.text): the license, AGPL-3.0.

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
