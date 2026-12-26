# Linear Tabs Privacy Policy

100% offline. No accounts, no tracking, and no network requests of any kind. All data stays on your computer.

- **No network requests**: no analytics, telemetry, or accounts, and no servers. Opening the tabs your file lists is the only traffic it causes, the same as opening them yourself.
- **Works offline**: syncing needs only the browser and your file.
- **Incognito is ignored**, even when you allow the extension in incognito: incognito windows, tabs, and tab groups never reach the file or its backups.

## Permissions

Linear Tabs requires two permissions, plus access to the one file you pick:

- **`tabs`**: reads every tab's URL and title, which is the whole job. Chromium warns that it can read your browsing history.
- **`tabGroups`**: reads, creates, renames, and moves tab groups. Chromium warns that it can view and manage them.
- **File access**: reads and writes only the one file you open or create with Open File… or Create File…, and no other file or folder.
- **`file:///*`**, optional: never requested, and it reads nothing. Listing it only makes Chromium show the setting Allow access to file URLs, which starts off. Turn it on if you want Linear Tabs to open the `file:` tabs your file lists.

## What It Reads

- **Your windows, tabs, and tab groups**: their URLs, titles, order, pins, and group names, to write them to your `.tabs` file and to apply your edits to that file back to the browser.
- **The one file you open or create**, and nothing else on your computer.

## What It Stores

In the browser's own storage for the extension (IndexedDB), on your computer:

- **Up to 100 backups** of the file's earlier text: the newest 50, however old, and up to 50 more, which the next backup deletes once they're over 27 days old. Turning backups off stops new ones; Clear Backups… on the options page deletes the saved ones.
- **The handle to your file**, and your settings.
- **Sync state**, such as one copy of the file's last synced text, and your open tabs' URLs and comments.

In memory only: **a closed tab's address and comments**, to put the comments back if you reopen it, forgotten on Unlink File, Clear Backups…, a new file, or when Chromium quits.

Removing the extension deletes all of it. If you chose Allow on every visit for file access, Chromium keeps that choice in its own site settings, where you can remove it. The `.tabs` file stays where you put it, and it's yours.

## What It Shares

Nothing. Linear Tabs has no servers, sells no data, and shares no data with anyone.

## Contact

Questions about this policy: open an issue at <https://github.com/oidoid/linear-tabs/issues>.
