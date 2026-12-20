# Linear Tabs Privacy Policy

Linear Tabs keeps everything on your computer. It sends nothing anywhere: no analytics, no telemetry, no accounts, and no network requests of its own. It works fully offline. Incognito windows are ignored, even when you allow the extension in incognito: they never reach the file or its backups.

## What It Reads

- **Your windows, tabs, and tab groups**: their URLs, titles, order, pins, and group names, to write them to your `.tabs` file and to apply your edits to that file back to the browser.
- **The one file you open or create**: Linear Tabs reads and writes only the file you open or create with **Open File…** or **Create File…**, and no other file or folder.

## What It Stores

In the browser's own storage for the extension (IndexedDB), on your computer:

- the handle to your file, and your settings;
- sync state, such as when the file was last read and written;
- up to 50 backups of the file's earlier text. Turning backups off stops new ones; **Clear Backups…** on the options page deletes the saved ones.

Removing the extension deletes all of it. If you chose **Allow on every visit** for file access, Chromium keeps that choice in its own site settings, where you can remove it. The `.tabs` file stays where you put it, and it's yours.

## What It Shares

Nothing. Linear Tabs has no servers, sells no data, and shares no data with anyone. Opening the tabs your file lists is the only network traffic it causes, the same as opening them yourself.

## Contact

Questions about this policy: open an issue at <https://github.com/oidoid/linear-tabs/issues>.
