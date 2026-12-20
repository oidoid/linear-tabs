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

A group name typed by hand that starts with a URL, eg `Work: Q3` or `https://a.example/ notes`, reads as a tab, and its tabs as comments, since any scheme is a URL. Escape it, eg `Work\: Q3`.

The format is specified in [`docs/spec.md`](docs/spec.md).

If you like [Linear Text](https://lineartext.com/), you'll like Linear Tabs.

## Screenshots

The options page, in light and dark, and the prompt window asking before a newly opened file changes the browser.

<img src="docs/opts-backups.webp" width="760" alt="The options page syncing weekend.tabs: the file buttons, each with a short tip; the settings checkboxes; no errors; and three backups, the newest with its Diff open, Shop marked - and Maps marked +.">

<img src="docs/opts-backups-dark.webp" width="760" alt="The same options page in dark mode.">

<img src="docs/prompt-first-apply.webp" width="520" alt="The prompt window asking to apply weekend.tabs to the browser: a diff that closes the blank tab, marked -, and opens a window of pinned, grouped, and loose tabs, marked +, then Cancel and Apply buttons.">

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
- Snap: a snapshot of browser state, with its windows, tabs, and tab groups read all at once. It's short-lived, taken for one sync and then dropped.
- Op: one browser operation, eg open, move, group, or close a tab.

## Use Cases

Use Linear Tabs if you want to:

- **Edit tabs as plaintext.** Order, group, add, or prune windows, tabs, and tab groups with your text editor.
- **Keep a record.** The file is plaintext, so you can search it, diff it, and put it under version control to see how a session changed.
- **Annotate tabs.** Comments under a tab stay with it, so a reading list can carry notes about why each tab is open.

Don't use it if you want to:

- Sync tabs across devices. Linear Tabs only mirrors one browser's profile to a file on disk. It never syncs data to the cloud.
- Use Firefox or Safari. Linear Tabs currently only runs in Chromium-based browsers.
- Prohibit tab access to extensions. Linear Tabs reads every tab's URL and title.
- Keep incognito tabs in the file. Incognito mode is currently unsupported. Incognito windows, tabs, and tab groups are unsupported.

## Incognito

Incognito windows, tabs, and tab groups are never synced.

## Permissions and Privacy

100% offline. No accounts, no tracking, no network requests of any kind. All data stays on device.

- **No network requests:** no analytics, telemetry, or accounts, and no servers. A test checks that the built extension calls no network API and asks for no host access. Opening the tabs your file lists is the only traffic it causes, as if you'd opened them yourself.
- **Works offline:** syncing needs only the browser and your file.
- **Local only:** tab URLs and titles are read only to write your `.tabs` file. Besides that file, Linear Tabs keeps only the file handle, settings, backups of the file's earlier text, and sync state such as a pending confirmation, all in its own IndexedDB on your computer.
- **Incognito is ignored**, even when allowed, as described under [Incognito](#incognito).

The [privacy policy](store/privacy.md) says the same for the Chrome Web Store.

Linear Tabs requires two permissions, plus access to the one file you pick:

| Permission                      | Why                                                                                                                                                | How it's granted                                                             |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `tabs`                          | Reading every tab's URL and title, which is the whole job. Without it, `chrome.tabs` hides both. Chromium warns it can read your browsing history. | At install, from the manifest. Chromium shows the warning and you accept it. |
| `tabGroups`                     | Reading, creating, renaming, and moving tab groups.                                                                                                | At install, from the manifest, with no warning.                              |
| File access, granted on picking | Reading and writing the one file you pick. Linear Tabs asks for no other file or folder.                                                           | When you pick or create the file.                                            |

## File Access

Linear Tabs reads and writes a file through Chromium's [File System Access API](https://developer.mozilla.org/en-US/docs/Web/API/File_System_API).

- Browser to file: a change to windows, tabs, or tab groups marks the file out of date. Linear Tabs writes the whole file 500 ms after the last change, at most once a second, and right away when Chromium loses focus, so the file is current before you switch to your editor. Each write goes through Chromium's swap file, so an editor never sees half a write. Just before writing, it checks the file's modified time and size again: if you saved since it read the file, your save is kept, not overwritten, and applied when you return to Chromium. Unchanged lines keep their exact text, comments, and spacing, except for normalizing line endings and indents.
- File to browser: there's no file watcher; browsers don't offer one to extensions. Instead, Linear Tabs checks the file's modified time and size whenever a Chromium window gains focus.
- Keeping the handle: the handle is stored in the extension's IndexedDB, so it survives restarts, but the read and write grant doesn't, unless the user allowed it. Granting it again needs a click, so syncing waits for **Open File…**, which asks for the stored file with no picker.
- Losing the handle: clearing the extension's data deletes the handle with everything else, so syncing stops and the options page shows no file.

### The Focus Loop

| When                                                | Linear Tabs                                                                                |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| A window, tab, or tab group changes                 | Writes the file 500 ms after the last change, at most once a second.                       |
| Chromium reports losing focus                       | Writes a pending change right away.                                                        |
| Any Chromium window gains focus                     | Checks the file's modified time and size, and reads and applies it only if either changed. |
| Browser startup, extension reload, or a file picked | Reads the file.                                                                            |

None of these happen while **Manual syncs only.** is checked.

## Develop

### Install

Building needs [Bun](https://bun.sh); running needs Chromium 156 or later.

1. Build it: `bun install`, then `bun run build`.
2. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, and pick [`public/`](public/).

### Commands

| Command               | Use                                               |
| --------------------- | ------------------------------------------------- |
| `bun run test`        | Check everything before a PR.                     |
| `bun test`            | Run the unit tests.                               |
| `bun run test:e2e`    | Run the end-to-end tests in a headless Chromium.  |
| `bun lint`            | Lint.                                             |
| `bun run build`       | Build the extension into `public/`.               |
| `bun run screenshots` | Capture the readme and store screenshots.         |
| `bun run release`     | Release a new version, as in [Publish](#publish). |
| `bun run start`       | Rebuild on every change.                          |
| `bun fmt`             | Format everything.                                |

The [end-to-end tests](src/test/e2e/) drive Chromium over the DevTools protocol, with an origin-private file standing in for a picked one, since a test can't click a file picker. They check both sync directions, picking up edits on focus whether or not losing focus is reported, the parse-error pause, the first-apply, close, and open confirmations, clicking a listed tab to show it, Cancel and the X unsyncing the file, **View File**, the backups' **View**, **Diff**, and **Restore…**, **Disable backups.** and **Clear Backups…**, a tab opened just before a reload, the write lag, new tabs, long URLs, and how Chromium treats moves at group edges, pins, and group moves, each against the fake browser too. They're kept out of `bun run test` because they need Chromium and take longer.

The screenshots in this readme are real captures from [`bin/screenshots.ts`](bin/screenshots.ts), which drives the same harness through each screen with example.com URLs. The toolbar badge is browser UI, outside any page, so it isn't captured.

### Publish

Releases go to the Chrome Web Store by hand, from the zip `bun run release` makes; nothing uploads to the store automatically.

First submission, once:

- [ ] Register as a Chrome Web Store developer: a one-time $5 fee, in the [developer dashboard](https://chrome.google.com/webstore/devconsole).
- [ ] Commit and push [`store/privacy.md`](store/privacy.md), so its page, <https://github.com/oidoid/linear-tabs/blob/main/store/privacy.md>, serves the privacy policy field.
- [ ] Run `bun run release 0.1.0` (or another first version) and upload the zip it prints, under **Add new item**.
- [ ] Fill in the store listing from [`store/listing.md`](store/listing.md): summary, description, category, and the 128 px icon, [`public/icon-128.png`](public/icon-128.png).
- [ ] Add the screenshots: `bun run screenshots`, then upload [`store/screenshots/`](store/screenshots/) in order. Capture every screen in both light and dark mode: each `docs/` shot gets a `-dark` twin, and the store set mixes both within its limit of five. `bin/screenshots.ts` captures only one dark shot today, so it needs a dark pass over every screen first.
- [ ] Demo video: build `bun run demo-video`, which doesn't exist yet, record with it in light mode only, upload to YouTube (the store only takes a YouTube URL), paste the URL in the listing's video field. See [Demo Video](store/listing.md#demo-video).
- [ ] Fill in the privacy tab from [`store/listing.md`](store/listing.md): the single purpose, a justification for each permission, remote code, data usage, and the privacy policy URL.
- [ ] Submit for review. Extensions with `tabs` and file access can take days.

Each release:

1. `bun run release <version>`, with a version newer than the highest `v<version>` git tag, since the store rejects a repeated or older one; without one, it uses `package.json`'s. It checks the version first, runs `bun run test` and `bun run test:e2e`, writes the version to `package.json` and commits it only once they pass, then builds and zips `public/` and the license. Then it tags the commit `v<version>`, pushes the commit and tag together, makes a draft GitHub release with the zip, and prints the steps left.
2. Upload the zip in the dashboard, under **Package**, and update the listing and screenshots if they changed.
3. Submit for review.
4. Publish the draft GitHub release once the store accepts it.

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

Sync starts by snapshotting browser state and matching the parsed file against it. Each window, tab, and tab group in the file is paired with one in the browser where it can be:

- Tabs pair by URL, never by title: copies of a URL pair in order within a window, then leftovers pair across windows. All new tab pages count as one URL.
- Groups pair by the tabs they share, then by name, then by position in the window.
- Windows pair by the URLs they share.

```mermaid
flowchart LR
  doc["<b>Doc</b><br>the parsed file."]
  snap["<b>Snap</b><br>the browser's windows, tabs, and tab groups."]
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

## Contributing

Bug reports and feature requests are welcome. Linear Tabs is mostly closed to code contributions due to time constraints, so please open an issue for the bug or feature you'd like to contribute before starting work on it.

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
