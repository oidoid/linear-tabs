# <img src="public/icon.svg" alt="" width="32" height="32"> Linear Tabs

[![Linear Tabs on the Chrome Web Store](https://img.shields.io/chrome-web-store/v/ooceenghpgkcgpgaahjnmphfdpcpkkgm?logo=googlechrome&logoColor=white)](https://chromewebstore.google.com/detail/linear-tabs/ooceenghpgkcgpgaahjnmphfdpcpkkgm) [![Sponsor oidoid](https://img.shields.io/badge/Sponsor-oidoid-ea4aaa?logo=githubsponsors)](https://github.com/sponsors/oidoid)

https://github.com/user-attachments/assets/0c6e7812-81aa-4c17-917f-9d917884cfe6

Your tabs, as one plaintext file. A Chromium extension to mirror every browser window, tab, and tab group to a `.tabs` file, both ways. **[Install the extension from the Chrome Web Store.](https://chromewebstore.google.com/detail/linear-tabs/ooceenghpgkcgpgaahjnmphfdpcpkkgm)**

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

A group name typed by hand that starts with a URL, eg `Todo:later` or `https://a.example/ notes`, reads as a tab, and its tabs as comments. Any scheme counts if a nonwhitespace character comes right after its colon, so `Work: Q3` is fine as is, and so is `Work:` with a tab under it. Escape the others, eg `Todo\:later`.

The format is specified in [`docs/spec.md`](docs/spec.md).

If you like [Linear Text](https://lineartext.com/), you'll like Linear Tabs.

## Screenshots

Chromium, with its tabs as lines of a `.tabs` file in VS Code, then the options page, in light and dark.

<img src="docs/1-sync.webp" width="1280" alt="Chromium, with 16 tabs open, beside linear.tabs in VS Code, with a line for each tab: its URL and title. Caption: Your tabs, as one plaintext file.">

<img src="docs/2-delete.webp" width="1280" alt="The file in VS Code, down to five lines. Over Chromium, Linear Tabs' prompt asks to close 11 tabs, listing each lamp and rug marked -, above Cancel and Apply buttons. Caption: Delete lines to close tabs.">

<img src="docs/5-backups.webp" width="1280" alt="The options page in a Chromium tab, at Backups: the current file above its earlier versions, each with its time, size, and what changed, and View, Diff, and Restore… buttons. The current file's Diff is open, with To Lisbon marked - and Trail Map marked +. Caption: Backs up your file before changing it.">

<img src="docs/5-backups-dark.webp" width="1280" alt="The same options page in dark mode.">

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

- **No network requests:** no analytics, telemetry, or accounts, and no servers. A test checks that the built extension calls no network API, and that its only host access is the optional one below, which it never requests. Opening the tabs your file lists is the only traffic it causes, as if you'd opened them yourself.
- **Works offline:** syncing needs only the browser and your file.
- **Local only:** tab URLs and titles are read only to write your `.tabs` file. Besides that file, Linear Tabs keeps only the file handle, settings, backups of the file's earlier text and of a browser whose tabs reading the file closed, and sync state, such as a pending confirmation and one copy of the file's last synced text, all in its own IndexedDB on your computer. To put a closed tab's comments back if you reopen it, its address and comments are also kept, but only in memory, and are forgotten on Unlink File, Clear Backups…, a new file, or when Chromium quits.
- **Incognito is ignored**, even when allowed, as described under [Incognito](#incognito).

Linear Tabs requires two permissions, plus access to the one file you pick. A third is optional and never requested:

| Permission                      | Why                                                                                                                                                                                                       | How it's granted                                                             |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `tabs`                          | Reading every tab's URL and title, which is the whole job. Without it, `chrome.tabs` hides both. Chromium warns it can read your browsing history.                                                        | At install, from the manifest. Chromium shows the warning and you accept it. |
| `tabGroups`                     | Reading, creating, renaming, and moving tab groups. Chromium warns it can view and manage them.                                                                                                           | At install, from the manifest. Chromium shows the warning and you accept it. |
| File access, granted on picking | Reading and writing the one file you pick. Linear Tabs asks for no other file or folder.                                                                                                                  | When you pick or create the file.                                            |
| `file:///*`, optional           | Never requested, and it lets Linear Tabs read nothing. Listing it only makes Chromium show Allow access to file URLs, without which Chromium won't let Linear Tabs open the `file:` tabs your file lists. | Never. You can turn the setting on under Details in `chrome://extensions`.   |

## File Access

Linear Tabs reads and writes a file through Chromium's [File System Access API](https://developer.mozilla.org/en-US/docs/Web/API/File_System_API).

- Browser to file: a change to windows, tabs, or tab groups marks the file out of date. Linear Tabs writes the whole file soon after a change, at most once a second, and as soon as it sees Chromium lose focus, so the file is current moments after you switch to your editor. The exception is a closed window, whose lines leave the file two seconds later, even if you switch: quitting closes windows one at a time, and Chromium doesn't say it's quitting, so an earlier write would drop the windows closed first. Each write goes through Chromium's swap file, so an editor never sees half a write. A save landing just before a write is kept, as under [Races](#races). Unchanged lines keep their exact text, comments, and spacing, except for normalizing line endings and indents.
- File to browser: an extension's worker has no file watcher, since Chromium's `FileSystemObserver` runs only in pages. Instead, Linear Tabs checks the file's modified time and size when Chromium gains focus, and every second while it keeps focus, and reads the file only if either changed. It never applies a save while you're in another app, so an edit your editor saves halfway, eg by autosave, waits until you return. The options page shows each save within a second wherever you are, even in manual sync, in an open View File and in the Backups table's Current row, but applies nothing. A change from elsewhere, eg a sync tool, applies within a second while you browse.
- Keeping the handle: the handle is stored in the extension's IndexedDB, so it survives restarts, but the read and write grant doesn't, unless you choose Allow on every visit when you open or create the file. A one-time grant lasts only while one of the extension's pages is open, such as the options page: Chromium drops it once the last one closes, and the worker isn't a page, even while it polls focus. Granting it again needs a click, so syncing waits for Open File…. Picking the same file there resumes its sync, and Chromium usually offers Allow on every visit again.
- Asking for every visit: Chromium offers it only for a handle loaded from storage, never for one fresh from a picker. So a hidden frame shows the picker, the handle is stored, the frame is dropped along with its copy, and the page asks with the stored one. Open File… gets a second prompt, to save changes, since picking a file to open gives only read access. After Don't Allow, or in a session where you chose Allow this time, Chromium may show only a plain one-time prompt until Linear Tabs' pages have closed. The linked file gets only that prompt even once they've closed, since Linear Tabs still holds its handle, after Don't Allow, or if the options page closed since a restart, eg by another restart, without picking the file. To get the offer back, choose Save Changes, close the options page, and pick the file again.
- Resetting access: to make Chromium ask again after Allow on every visit, open `chrome://settings/content/filesystem` and choose Remove, the trash button, beside Linear Tabs' `chrome-extension://…` address. For the linked file, the plain prompt comes first, as after Don't Allow. Removing just the file, under the address's arrow, doesn't clear the choice, nor does Reset permissions or uninstalling, since Chromium keeps it in your profile, not the extension.
- Losing the handle: clearing the extension's data deletes the handle with everything else, so syncing stops and the options page shows no file.

### The Focus Loop

| When                                            | Linear Tabs                                                                                 |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------- |
| A window, tab, or tab group changes             | Writes the file soon after, at most once a second.                                          |
| Chromium loses focus                            | Writes a pending change.                                                                    |
| A window closes                                 | Waits two seconds from the last to close before reading or writing on its own.              |
| Any Chromium window gains focus                 | Checks the file's modified time and size, and reads and applies it only if either changed.  |
| Every second while a file syncs, focused or not | Asks Chromium which window has focus, and handles a change of focus as above.               |
| Then, only if Chromium has focus                | Checks the file the same way, so a save landing just after you return still applies.        |
| Extension reload, or a file picked              | Reads the file.                                                                             |
| Browser startup                                 | Writes the browser if the file is unchanged since the last sync, and reads the file if not. |

None of these happen while "Manual syncs only" is checked.

The exception is while a question about reading the file waits, from Read File… or from turning manual sync off. Linear Tabs then watches focus the same way, and a save updates the changes the question lists when you return to Chromium, or within a second if it lands just after. A save that doesn't parse leaves the list as it was. Nothing applies until you answer.

### Browser Startup

Chromium's own setting decides what opens, and Linear Tabs follows it, unless you edited the file while Chromium was closed:

- File unchanged since the last sync: Chromium's tabs win, and the file is written to match, after a backup.
  - If Chromium opens only a new tab page, the file is emptied, comments included. Pinned tabs stay, since Chromium brings them back anyway.
  - Ctrl+Shift+T brings the tabs back and writes them again, with their comments.
- File changed: the file wins, so its tabs open and any others close, asking first if that's a lot or the file is blank. Ctrl+Shift+T then opens the last session's tabs as well, and any doubles are written too.

Comments and blank lines stay with each tab Chromium brings back. Nothing syncs until no tab has opened for a second, or for 10 seconds at most, so a restore still going isn't written half done. If one pauses longer than that, its later tabs are added as they open, with their comments too.

Quitting keeps every window in the file, as long as Chromium closes each within two seconds of the last. Pages slow to close can take longer, up to half a second per stuck tab. The windows closed first then leave the file, though a backup keeps their lines, unless backups are off.

Quitting with a question open about the file's edit keeps the file linked, and the next start asks again. Closing that question yourself is Cancel, which unlinks the file.

Closing the last window while Chromium still runs, eg with an incognito window or a site's popup open, keeps the file as it is. The next window counts as a startup.

If Chromium dropped file access, all this waits for Open File…, and still compares the file with the last sync.

## Develop

### Install

Building needs [Bun](https://bun.sh); running needs Chromium 156 or later. The end-to-end tests also need Xvfb, a hidden screen, and xdotool, which types on it.

1. Build it: `bun install`, then `bun run build`.
2. Open `chrome://extensions`, turn on Developer mode, click Load unpacked, and pick [`public/`](public/).

### Commands

| Command               | Use                                               |
| --------------------- | ------------------------------------------------- |
| `bun run test`        | Check everything before a PR.                     |
| `bun test`            | Run the unit tests and the pages' jsdom tests.    |
| `bun run test:e2e`    | Run the end-to-end tests in a hidden Chromium.    |
| `bun lint`            | Lint.                                             |
| `bun run build`       | Build the extension into `public/`.               |
| `bun run screenshots` | Capture the readme and store screenshots.         |
| `bun run release`     | Release a new version, as in [Publish](#publish). |
| `bun run start`       | Rebuild on every change.                          |
| `bun fmt`             | Format everything.                                |

### Publish

Releases go to the Chrome Web Store by hand, from the zip `bun run release` makes; nothing uploads to the store automatically.

1. `bun run release <version>`, with a version newer than the highest `v<version>` git tag, since the store rejects a repeated or older one; without one, it uses `package.json`'s. It checks the version first, runs `bun run test` and `bun run test:e2e`, writes the version to `package.json` and commits it only once they pass, then builds and zips `public/`, following its links into the build, and the license into `dist/zips/`. Then it tags the commit `v<version>`, pushes the commit and tag together, makes a draft GitHub release with the zip, and prints the steps left.
2. Upload the zip in the [developer dashboard](https://chrome.google.com/webstore/devconsole), under Package, and update the listing and screenshots if they changed.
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

From the file to the browser, the [diff](src/core/diff.ts) turns the pairing into ops: create, pin, move, group, rename, and close. Matched tabs are moved rather than reopened, so their pages never reload. The [executor](src/core/execute.ts) runs the ops, placing each tab relative to its neighbors in the live browser, so no tab lands inside another group. A failed op is retried on the next pass, after rereading the browser, up to three passes, then reported. A tab whose URL changes meanwhile, eg by a redirect, still pairs with its line, so it opens once, and the file then takes the URL it landed on. For a confirm, the tabs and windows an edit would [close and open](src/core/diff.ts) are counted, and the [listing](src/core/listing.ts) shows the change as a unified diff in `.tabs` form, or as a [line diff](src/core/text-diff.ts) for a write to the file.

From the browser to the file, the [merge](src/core/merge.ts) builds a new document from the snapshot, keeping the file's lines wherever they still match: a line is rewritten only when its tab's URL or title changed. A group name that wouldn't read back exactly is escaped, eg `Todo\:later`, `\pin`, and `a\nb` for a line feed.

### Sync Loop

Every sync runs the same loop, whatever starts it. It never resumes halfway, only looks again:

```mermaid
flowchart LR
  look["<b>Look</b><br>the file and the browser now."]
  state["<b>State</b><br>what's stored, eg the last synced text."]
  next["<b>Next</b><br>the new state and one effect."]
  outcome["<b>Outcome</b><br>applied · written · refused · failed"]
  look -- decide --> next
  state -- decide --> next
  next -- "store, then act" --> outcome
  outcome -- "look again, if anything's left" --> look
```

- [Decide](src/worker/decide.ts) has every rule and nothing to wait for, so nothing can change under it.
- A tab or the file can still change before the [act](src/worker/sync.ts), so each act checks once more right before it changes anything. If it's too late, it does nothing, and the loop looks again.
- The new state is stored whole before the act, so Chromium can stop the worker anywhere. The next one only has to look.

### Races

Races are expected. You can change the browser and the file at the same moment, an extension can't lock either, and Chromium can stop the worker at any time. So the loop doesn't prevent races, it resolves them:

| When                                | Expect                                                                                                                                                                         |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| One side changed                    | The other side follows.                                                                                                                                                        |
| Both changed, in different places   | Both changes are kept.                                                                                                                                                         |
| Both changed the same tab or group  | The file wins, and a backup keeps the browser's side, unless only titles differ.                                                                                               |
| Both added the same URL             | It opens twice.                                                                                                                                                                |
| You save just before a write        | Your save is kept, and the browser's change is merged into it. Write File… asks again, and Restore… backs up your save first, or asks again if it isn't UTF-8.                 |
| You save during the write itself    | Your save is lost, with no backup. The file's modified time and size are checked last, so there's little time for it.                                                          |
| A tab changes while an edit applies | It looks again and merges the change. After three tries, eg as a page keeps changing its URL, it applies anyway, and the page keeps its newest.                                |
| The worker stops partway            | The next one looks again and finishes, asking again about a big edit. If it was opening a file's tabs for the first time, it closes any you opened since, after a backup.      |
| You quit partway                    | The next start compares both sides, as under [Browser Startup](#browser-startup). A tab opened too late to be written is gone, with no backup, if Chromium doesn't restore it. |

Some rare results are known and accepted:

- A tab opens twice, if the worker stops just after writing it and you then edit the file.
- A tab loses its comments, if it goes to another page just as the worker starts. A backup keeps them.
- A tab you just opened closes, if you also close a group that the file changed. A backup keeps it.
- Windows come back twice, if you quit just after pressing Apply.
- An error stays once a missing file is back, if you pressed a button while it was gone. The next change clears it.

Beyond these, a race is a bug only if it loses a tab or line with no question and no backup, skips a question Linear Tabs would otherwise ask, unlinks the file, or never lets the two sides settle. Turning backups off gives up that safety.

## Contributing

Bug reports and feature requests are welcome. Linear Tabs is mostly closed to code contributions due to time constraints, so please open an issue for the bug or feature you'd like to contribute before starting work on it.

Linear Tabs is free. If it helps you, consider [sponsoring oidoid](https://github.com/sponsors/oidoid).

## Copyright and License

© oidoid.

### AGPL-3.0-only

This program is free software: you can redistribute it and/or modify it under
the terms of the GNU Affero General Public License, version 3 only, as published
by the Free Software Foundation.

This program is distributed in the hope that it will be useful, but WITHOUT ANY
WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A
PARTICULAR PURPOSE. See the GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License along
with this program. If not, see <https://www.gnu.org/licenses/>.

```
╭>°╮┬┌─╮╭─╮┬┌─╮
╰──╯┴└─╯╰─╯┴└─╯
```
