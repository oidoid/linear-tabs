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

**Screenshots** (1280 by 800, from `bun run screenshots`: the demo video's desktop laid out for this size, with the real extension and editor captured at 2x and downsampled once), in order:

1. [`screenshots/1-sync.jpg`](screenshots/1-sync.jpg): "Your tabs, as one plaintext file." Chromium's tabs beside the same tabs as lines in VS Code.
2. [`screenshots/2-delete.jpg`](screenshots/2-delete.jpg): "Delete lines to close tabs." 11 lines deleted, and Linear Tabs' prompt asking first.
3. [`screenshots/3-paste.jpg`](screenshots/3-paste.jpg): "Paste links to open them." A pasted Trip group, open in Chromium.
4. [`screenshots/4-sort.jpg`](screenshots/4-sort.jpg): "Sort lines to sort tabs." The lines and the tabs, both A to Z.
5. [`screenshots/5-backups.jpg`](screenshots/5-backups.jpg): "Backs up your file before changing it." The options page's backups, with a Diff open. It isn't "every change": Linear Tabs backs up the file before its own writes, not before your edits.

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

A 44-second screen recording of the real extension, made by `bun run demo-video`: Chromium with Linear Tabs on the left, and its `.tabs` file in VS Code on the right. Both stay in view the whole time, and the view never zooms, pans, or crops.

### Storyboard

One edit in the browser, then three in the file, each saved and then applied by a click into Chromium, since Linear Tabs reads the file when the browser gains focus. The recording starts with `linear.tabs` already linked.

| Beat | Time       | Shows                                                                                                                                                                                | Narration and caption                                                                            |
| ---- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| 1    | 0-6s       | Both windows: Chromium with 18 tabs, and the same tabs as lines of `linear.tabs`. The pointer goes from one to the other.                                                            | I have many tabs open in Chrome on the left. On the right, are the same tab URLs as a textfile.  |
| 2    | 6-11s      | A click on a page's link opens a tab, and its line appears in the file.                                                                                                              | They stay in sync. Open a new tab and it automatically saves to the textfile.                    |
| 3    | 11-18.5s   | The cleanup: Ctrl+Shift+End selects the 12 shopping tabs' lines, Delete removes them, and File > Save saves. A click into Chromium, and Linear Tabs asks before it closes that many. | It works both ways. Delete some lines from the textfile and click save.                          |
| 4    | 18.5-21.5s | A click on Apply, and the tabs vanish.                                                                                                                                               | Hit Apply and those tabs are now gone from Chrome.                                               |
| 5    | 21.5-28.5s | A Trip group typed at the end of the file, three links pasted under it, and File > Save. A click into Chromium, and the group opens.                                                 | Let’s make a new group, paste in a few links from a friend, click save, and they open in Chrome. |
| 6    | 28.5-34.5s | The seven tabs above the group selected, sorted with VS Code's Sort Lines Ascending, and saved. A click into Chromium, and the tabs shuffle into order.                              | Sort the lines, save, and the tabs sort too.                                                     |
| 7    | 34.5-39s   | A click into each window, which changes nothing but the focus.                                                                                                                       | Switching between the Chrome GUI and text makes tabs easy to manage.                             |
| 8    | 39-44.5s   | A card: icon, name, tagline, and github.com/oidoid/linear-tabs.                                                                                                                      | Linear Tabs. Your tabs, as one plaintext file.                                                   |

- **Narration:** a clip for each beat in [`narration/`](narration/), as recorded. The script cleans them: it repairs clipped peaks, cuts rumble and room noise, and evens out the loudness. To redo a line, replace its file, and its words in [`script.json`](narration/script.json), which the captions come from. A beat lasts at least as long as its clip, and its clicks land on the words that name them, so check the beat's times in [`demo-video.ts`](../bin/demo-video.ts) too.
- **Sound:** a press for every real key, cut from a recording of a real keyboard, [`keys.flac`](narration/keys.flac), and a made-up click for every mouse press, all well under the voice. No music.
- **Text on screen:** the caption says what the narration does, since social plays muted. Every key and click shows as a label above it. Everything that matters is big enough to read at half size.
- **Shape:** 1920 by 1080.
- **Readme:** it plays a GitHub upload, not the file in `docs/`. After re-recording, attach the small copy to a PR with `gh pr edit --attach=docs/linear-tabs-demo-small.mp4`, then put the `user-attachments` URL from the PR's description in [`readme.md`](../readme.md).
- **Honesty:** nothing is staged. The prompt is Linear Tabs' own, for an edit that closes more than ten tabs, and the other edits are too small to ask. Only the desktop, title bars, and pointer are drawn, and the windows placed, since no window manager runs on the hidden screen. The pages are made up.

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
