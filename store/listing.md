# Chrome Web Store Listing

Text to paste into the developer dashboard, field by field. See the readme's Publish section for the steps around it.

## Store Listing

**Name:** Linear Tabs

**Summary** (132 characters at most):

> Your tabs, as one plaintext file. Edit the file, and the browser follows; change the browser, and the file follows.

**Category:** Productivity, Tools.

**Language:** English.

**Description:**

> Your tabs, as one plaintext file. Linear Tabs mirrors every browser window, tab, and tab group to a .tabs file, both ways.
>
> - Edit the file in any editor, and Linear Tabs opens, closes, moves, pins, and groups tabs to match.
> - Change tabs in the browser, and Linear Tabs rewrites the file.
> - Comments under a tab survive, and so does the file's formatting for anything unchanged.
>
> The file is plain text: one tab per line as its URL and title, groups as indented blocks under their name, pinned tabs under "pin", and a blank line between windows. Keep it in a notes folder, sync it, search it, or put it under version control.
>
> Nothing is lost silently: an edit that would close or open many tabs or a window asks first, showing each change in context, and a change you start with a button, such as opening a file or restoring a backup, always asks; a file with errors pauses syncing and lists every error; when the file and the browser both change the same tab, the file wins and the browser's version is backed up; and the file's earlier text is backed up before each write.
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

**Promo video:** record with `bun run demo-video`, upload `linear-tabs-demo.mp4` to YouTube (the store only takes a YouTube URL), and paste the URL in the listing's video field. See [Demo Video](#demo-video), below.

## Demo Video

A 26-second screen recording of the real extension, made by `bun run demo-video`: Chromium on the left, the `.tabs` file in vim on the right.

### Best Practices

- **Optional, YouTube only:** the store needs only the icon and one screenshot; the promo video is optional and takes a YouTube URL, shown before the screenshots, per Google's [listing information guide](https://developer.chrome.com/docs/webstore/cws-dashboard-listing). [Google recommends](https://developer.chrome.com/docs/webstore/best-listing) a video of how the extension works, so people are onboarded on the listing.
- **Length:** under 30 seconds, one main promise. [Shopify](https://www.shopify.com/blog/product-video) advises 30 to 60; shorter keeps it to the core promise.
- **First seconds:** show the core value at once, with no logo intro or slow fade; the first two to three seconds decide whether people keep watching, per [Biteable](https://biteable.com/blog/best-practices-short-social-video/).
- **For newcomers:** someone who has never heard of Linear Tabs should follow it. An opening caption says what it is; after that, each change visibly updates the other side, and short captions name only what isn't self-evident.
- **No audio dependence:** most video autoplays muted, so on-screen captions carry the message, as [Biteable](https://biteable.com/blog/best-practices-short-social-video/) and [Shopify](https://www.shopify.com/blog/product-video) both note. No voice-over or music.
- **Shape:** 16:9 at 1920 by 1080, YouTube's standard player shape. The store docs give no size.
- **Light mode only:** Chromium, the pages, and the editor all record in light mode, so the video never switches themes. The screenshots cover dark mode.
- **Honest:** the real extension and real UI in one unedited take; made-up but plausible tabs (example.com sites), never personal data. [The listing rules](https://developer.chrome.com/docs/webstore/best-listing) forbid superlatives and misleading claims, so the captions avoid them too.

### Storyboard

Each caption is one short line in a white band at the bottom. Every key and click shows as a label above it, under the side it happens on.

| Beat | Time   | Shows                                                                                                                                                                                               | Caption                                                                         |
| ---- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| 1    | 0-4s   | Chromium (left) with four tabs, two in a Recipes group, and the same tabs as lines of `linear.tabs` in vim (right).                                                                                 | Linear Tabs keeps your browser tabs in a plaintext file.                        |
| 2    | 4-12s  | In vim, a Trip group with two URLs typed at the end of the file, then `Esc :w ⏎`.                                                                                                                   | Add a group to the file and save it…                                            |
| 3    | 12-17s | A click into Chromium (Linear Tabs reads the file when the browser gains focus); a Trip group opens with both tabs, and their titles appear in the file. A click on the Flights tab shows its page. | …and the browser follows.                                                       |
| 4    | 17-22s | The Bread tab closed by its ✕; its line leaves the file.                                                                                                                                            | Close a tab, and its line leaves the file.                                      |
| 5    | 22-26s | A card: icon, name, the line, and the URL.                                                                                                                                                          | Linear Tabs · Your tabs, as one plaintext file. · github.com/oidoid/linear-tabs |

Cut to fit under 30 seconds: the big-change prompt (Cancel on a list of closes) and the options page's backups (Diff and Restore…). The screenshots show both.

### Recording

`bun run demo-video [--out=dir/]` records it again, and writes `linear-tabs-demo.mp4` (full quality), `linear-tabs-demo-small.mp4` (compressed, for sharing), and a few stills to the folder, a new one in the OS temp folder by default:

- **Throwaway everything:** a new profile and `.tabs` file in a temporary folder, with made-up pages served by the script over the DevTools protocol, so nothing reaches the network; no real profile, history, or tabs.
- **A hidden screen:** a virtual X server (`Xvfb`, on the first free display from `:99`) records with `ffmpeg -f x11grab`. Every program starts with an empty environment besides `DISPLAY` (`env --ignore-environment`): no `WAYLAND_DISPLAY`, or Chromium draws on the owner's Wayland desktop, and no session bus, or its file picker opens through the desktop's portal on the owner's screen (both happened in a 2026-12-18 test).
- **A real file, linked for real:** before recording, the script clicks Create File… and types the path into Chromium's GTK save dialog with `xdotool`, so the extension holds a real handle to the file vim edits.
- **Real input:** keys and clicks are real X events from `xdotool`, typed at a human pace into `xterm` running `vim`, and clicked into Chromium. vim rereads the file every 150 ms, as an editor does when it regains focus, so the browser's writes show. The Flights tab and Bread's ✕ are at fixed positions measured from a still; the script fails if a different tab activates or closes.
- **Labels and captions:** the script logs each key and click with its time as it sends them, then burns them and the captions in with ffmpeg's `subtitles` filter, from one generated ASS subtitle file. The pointer isn't drawn; click labels say what's clicked.
- **Output:** H.264 MP4 at 1080p, 30 fps; checked by eye, then uploaded.

### Blockers

- **The YouTube upload needs the owner's account**, and so does pasting the URL into the dashboard. Unlisted works.

## Privacy

**Single purpose:**

> Linear Tabs keeps the browser's windows, tabs, and tab groups and one plaintext file the user opens or creates in sync, in both directions.

**Permission justifications:**

- **`tabs`:** Reading every tab's URL and title, which is the whole job: Linear Tabs writes them to the user's .tabs file, and opens, closes, moves, and pins tabs to apply the user's edits to it. Without this permission, the tabs API hides both.
- **`tabGroups`:** Reading, creating, renaming, and moving tab groups, since the .tabs file lists each group with its tabs and the user can edit them there.

**Remote code:** No, I am not using remote code. Every script is in the package.

**Data usage:** check **Web history**: Linear Tabs reads tab URLs and titles, though only on the user's computer, to write their file; nothing is collected or sent anywhere. It's a disclosure in the form, not a manifest permission. Then certify all three statements: the data isn't sold or transferred to third parties beyond the approved use cases, isn't used for anything unrelated to the single purpose, and isn't used for creditworthiness or lending.

**Privacy policy URL:** <https://github.com/oidoid/linear-tabs/blob/main/store/privacy.md>, which works once [`privacy.md`](privacy.md) is committed and pushed.
