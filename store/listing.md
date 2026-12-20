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

**Homepage URL:** <https://github.com/oidoid/linear-tabs/>. **Support URL:** <https://github.com/oidoid/linear-tabs/issues>.

**Icon:** [`public/icon-128.png`](../public/icon-128.png).

**Screenshots** (1280 by 800, from `bun run screenshots`: each page laid out at 1280 by 800 as in a browser at 100%, captured at 2x, and downsampled once), in order:

1. [`screenshots/1-prompt-first-apply.jpg`](screenshots/1-prompt-first-apply.jpg): opening a file asks before the browser changes to match it.
2. [`screenshots/2-prompt-big-close.jpg`](screenshots/2-prompt-big-close.jpg): a big close asks first, with each change in context.
3. [`screenshots/3-opts-backups.jpg`](screenshots/3-opts-backups.jpg): the options page, with the file's backups.
4. [`screenshots/4-opts-parse-error.jpg`](screenshots/4-opts-parse-error.jpg): a file with errors pauses syncing and lists them.
5. [`screenshots/5-opts-backups-dark.jpg`](screenshots/5-opts-backups-dark.jpg): dark mode.

**Promo video:** Demo video: record with `bun run demo-video` (to build), upload to YouTube (the store only takes a YouTube URL), paste the URL in the listing's video field. The plan is in [Demo Video](#demo-video), below.

## Demo Video

Not recorded yet. This is the plan; `bun run demo-video` doesn't exist yet and would be built from it.

### Storyboard

About 45 seconds; each caption is one short line at the bottom. The recording starts with `linear.tabs` already linked.

| Beat | Time   | Shows                                                                                                                                                                                                           | Caption                                        |
| ---- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| 1    | 0-5s   | A text editor (left) and Chromium (right), side by side; the file lists the browser's two windows.                                                                                                              | Your tabs, as one plaintext file.              |
| 2    | 5-14s  | URLs copied from a notes file into the file under a new group name, `Ctrl+S`, then a click into Chromium, labeled like a key (Linear Tabs reads the file when a window gains focus); the group fills with tabs. | Edit the file, and the browser follows.        |
| 3    | 14-21s | A tab closed in the browser; its line leaves the file in the editor.                                                                                                                                            | Change the browser, and the file follows.      |
| 4    | 21-31s | Many lines deleted and saved; the prompt window lists the closes in red, then Cancel.                                                                                                                           | Big changes ask first, showing every line.     |
| 5    | 31-39s | The options page: a backup's Diff, then Restore… and its confirm.                                                                                                                                               | Every write is backed up, and can be restored. |
| 6    | 39-45s | A still card: icon, name, the line, and the URL.                                                                                                                                                                | Linear Tabs · github.com/oidoid/linear-tabs    |

## Privacy

**Single purpose:**

> Linear Tabs keeps the browser's windows, tabs, and tab groups and one plaintext file the user opens or creates in sync, in both directions.

**Permission justifications:**

- **`tabs`:** Reading every tab's URL and title, which is the whole job: Linear Tabs writes them to the user's .tabs file, and opens, closes, moves, and pins tabs to apply the user's edits to it. Without this permission, the tabs API hides both.
- **`tabGroups`:** Reading, creating, renaming, and moving tab groups, since the .tabs file lists each group with its tabs and the user can edit them there.

**Remote code:** No remote code used. All code is self-contained.

**Data usage:** check **Web history**: Linear Tabs reads tab URLs and titles, though only on the user's computer, to write their file; nothing is collected or sent anywhere. It's a disclosure in the form, not a manifest permission. Then certify all three statements: the data isn't sold or transferred to third parties beyond the approved use cases, isn't used for anything unrelated to the single purpose, and isn't used for creditworthiness or lending.

**Privacy policy URL:** <https://github.com/oidoid/linear-tabs/blob/main/store/privacy.md>, which works once [`privacy.md`](privacy.md) is committed and pushed.
