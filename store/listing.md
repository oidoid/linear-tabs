# Chrome Web Store Listing

Text to paste into the developer dashboard, field by field. See the readme's Publish section for the steps around it.

## Store Listing

**Name:** Linear Tabs

**Summary** (132 characters at most):

> Your tabs, as one plaintext file. Edit the file, and the browser syncs; change the browser, and the file syncs.

**Category:** Productivity, Tools.

**Language:** English.

**Description:**

> Your tabs, as one plaintext file. Linear Tabs mirrors every browser window, tab, and tab group to a .tabs file, both ways.
>
> - Edit the file in any editor, and Linear Tabs opens, closes, moves, pins, and groups tabs to match.
> - Change tabs in the browser, and Linear Tabs rewrites the file.
> - Comments under a tab persist, and so does the file's formatting for anything unchanged.
>
> The file is plaintext: one tab per line as its URL and title, groups as indented blocks under their name, pinned tabs under "pin", and a blank line between windows. Keep it in a notes folder, sync it, search it, or put it under version control.
>
> An edit that would close or open many tabs or a window asks first, showing each change in context, and a change you start with a button, such as opening a file or restoring a backup, always asks; a file with errors pauses syncing and lists every error; when the file and the browser both change the same tab, the file wins and the browser's version is backed up; and the file's earlier text is backed up before each write.
>
> 100% offline. No accounts, no tracking, no network requests of any kind. All data stays on device. Linear Tabs reads only the one file you open or create, and ignores incognito windows.
>
> Linear Tabs is free and open source. If it helps you, consider sponsoring oidoid: https://github.com/sponsors/oidoid. Are you living linear?

**Official URL:** oidoid.com, picked from the list once it's verified in Search Console under the publishing account.

**Homepage URL:** <https://github.com/oidoid/linear-tabs/>.

**Support URL:** <https://github.com/oidoid/linear-tabs/issues>.

**Icon:** [`public/icon-128.png`](../public/icon-128.png).

**Screenshots** (1280 by 800, from `bun run screenshots`: each page laid out at 1280 by 800 as in a browser at 100%, captured at 2x, and downsampled once), in order:

1. [`screenshots/1-prompt-first-apply.jpg`](screenshots/1-prompt-first-apply.jpg): opening a file asks before the browser changes to match it.
2. [`screenshots/2-prompt-big-close.jpg`](screenshots/2-prompt-big-close.jpg): a big close asks first, with each change in context.
3. [`screenshots/3-opts-backups.jpg`](screenshots/3-opts-backups.jpg): the options page, with the file's backups.
4. [`screenshots/4-opts-parse-error.jpg`](screenshots/4-opts-parse-error.jpg): a file with errors pauses syncing and lists them.
5. [`screenshots/5-opts-backups-dark.jpg`](screenshots/5-opts-backups-dark.jpg): dark mode.

**Promo video:** the store only takes a YouTube URL. Upload [`docs/linear-tabs-demo.mp4`](../docs/linear-tabs-demo.mp4) to YouTube under the publishing account, with:

- **Title:** `Linear Tabs v<version> Demo`, eg `Linear Tabs v0.1.4 Demo`.
- **Description:**

  > Linear Tabs is a Chromium extension that mirrors every window, tab, and tab group to a .tabs file, both ways. Are you living linear?
  >
  > Install the extension from the Chrome Web Store at https://chromewebstore.google.com/detail/linear-tabs/ooceenghpgkcgpgaahjnmphfdpcpkkgm or get the source code at https://github.com/oidoid/linear-tabs.

- **Audience:** not made for kids.
- **License:** Standard YouTube License.
- **Visibility:** Public.

Then paste the video's URL in the listing's video field.

Re-record the video with `bun run demo-video`; the plan is in [Demo Video](#demo-video), below.

## Demo Video

A 26-second screen recording of the real extension, made by `bun run demo-video`: Chromium with Linear Tabs on the left, the `.tabs` file in VS Code on the right.

### Storyboard

Each caption is one short line at the bottom, and every key and click shows as a label above it. The recording starts with `linear.tabs` already linked.

| Beat | Time    | Shows                                                                                                                                                                                                                        | Caption                                                                         |
| ---- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| 1    | 0-3.5s  | Chromium (left) with four tabs, two in a Recipes group, and the same tabs as lines of `linear.tabs` in the editor (right).                                                                                                   | Your tabs, as one plaintext file.                                               |
| 2    | 3.5-13s | In the editor, a Trip group with two URLs typed at the end of the file, then File › Save, pausing on Save.                                                                                                                   | Add a group to the file and save it…                                            |
| 3    | 13-18s  | A click into Chromium (Linear Tabs reads the file when the browser gains focus); a Trip group opens with both tabs, and a click on Flights shows its page. The editor reloads the tabs' titles that Linear Tabs writes back. | …And the browser syncs.                                                         |
| 4    | 18-23s  | The Bread tab closed by its ✕; Bread's line leaves the file in the editor.                                                                                                                                                   | Close a tab, and its line leaves the file.                                      |
| 5    | 23-26s  | A card: icon, name, tagline, and URL.                                                                                                                                                                                        | Linear Tabs · Your tabs, as one plaintext file. · github.com/oidoid/linear-tabs |

## Privacy

**Single purpose:**

> Linear Tabs keeps the browser's windows, tabs, and tab groups and one plaintext file the user opens or creates in sync, in both directions.

**Permission justifications:**

- **`tabs`:** Reading every tab's URL and title, which is the whole job: Linear Tabs writes them to the user's .tabs file, and opens, closes, moves, and pins tabs to apply the user's edits to it. Without this permission, the tabs API hides both.
- **`tabGroups`:** Reading, creating, renaming, and moving tab groups, since the .tabs file lists each group with its tabs and the user can edit them there.
- **`file:///*` (optional host permission):** Never requested. Listing it only makes Chromium show "Allow access to file URLs" in the extension's details, off by default. A user whose .tabs file lists `file:` tabs can turn it on, so Linear Tabs can open them; it doesn't read those files.

**Remote code:** No remote code used. All code is self-contained.

**Data usage:** check Web history: Linear Tabs reads tab URLs and titles, though only on the user's computer, to write their file; nothing is collected or sent anywhere. It's a disclosure in the form, not a manifest permission. Then certify all three statements: the data isn't sold or transferred to third parties beyond the approved use cases, isn't used for anything unrelated to the single purpose, and isn't used for creditworthiness or lending.

**Privacy policy URL:** <https://github.com/oidoid/linear-tabs/blob/main/store/privacy.md>, from [`privacy.md`](privacy.md).
