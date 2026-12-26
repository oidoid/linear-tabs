# `.tabs` File Format

A `.tabs` file is UTF-8 text, split into lines. Each line is a tab, a group name, a comment, or blank. A blank line is empty or whitespace. Line order represents visual order. An indent level is two spaces or a ⇥ (tab character).

A tab is a URL, optionally followed by whitespace and a title. URLs must be parseable, have any whitespace encoded (eg, `%20`), and have a nonwhitespace character right after the scheme's colon, so `about:blank` starts a tab and `Work: Q3` doesn't. A line that's only a scheme, eg `data:` or `Work:`, is a tab unless a line under it starts with a URL, which makes it a group name. Titles are only for humans. Optional comments follow the lines beneath a tab, indented one level more than the tab.

At indent zero, a line that starts with a URL is a tab, and any other line is a group name, eg `Work: Q3`. A group's tabs follow it, indented one level. Groups must have at least one tab and don't nest. A group's name is optional: a blank line followed by indented tabs is an unnamed group.

Pinned tabs must appear as the first group within a window, named "pin" (case-insensitive).

Blank lines separate windows, except that a single blank line followed by indented tabs is an unnamed group in the same window.

```tabs
Pin
  https://a.example.com
    Comment.
  https://b.example.com Another Pinned Tab
https://c.example.com Example C
  A comment about the tab.
  Another comment.
Group 0
  https://d.example.com Example D
  https://e.example.com

  https://f.example.com Example F in an Unnamed Group, Same Window


  https://g.example.com Example G in an Unnamed Group, New Window

https://h.example.com Example H in a New Window
```

## Special Cases

- An empty or blank file is read as a single window with one new tab, which is written as an empty file unless pinned, grouped, or commented. A lone pinned or grouped new tab is written as an indented `about:blank` under its group, since an empty file would lose the pin or group. A commented new tab, even if pinned or grouped, is written like any other tab, with its comments. Any new tab URL, such as `about:blank` or `chrome://newtab/`, opens the browser's own new tab page.
- A parse error pauses syncing until the file is fixed. Each error names its line, counting from 1, and a code: E1 for a group name with no indented tab after it, E2 for a line in a group that isn't a tab, and E3 for an indent that doesn't fit.
- A file that isn't valid UTF-8 pauses syncing, and is never written, until it's saved as UTF-8.
- A `file:` tab that would have to open pauses syncing the same way while Chromium's "Allow access to file URLs" is off, before anything else in the file applies. Syncing resumes once the setting is on or the line is gone. One already open syncs like any other tab.
- Any other part of an edit that the browser refuses, eg a `javascript:` tab, pauses syncing too, once the rest has applied. Its line stays in the file until you change or remove it. A refused change that opens no tab, eg a move while you drag a tab, is tried again when you return to the browser.
- Leading and trailing blank lines are ignored on read and not written. Blank lines between windows are written back as they were, whitespace included.
- Lines may end with a line feed (LF), a carriage return and line feed (CR LF), or the end of the file. On write, every line ends with the file's more common ending, or LF on a tie or none. A file that ends without a line ending is written without one, and a new file ends with one.
- On write, every indent level becomes the file's more common one, judged by each indented line's first level, or two spaces on a tie or none. A blank line keeps its whitespace.
- A lone space in an indent is half a level, and a ⇥ is always a whole one. A line with a half level is an error (E3), except a comment, which keeps the whitespace past its level as part of its text.
- Comments and formatting are preserved on write for unchanged windows, tabs, and tab groups, except for normalization.
- A window that starts with an unnamed group needs at least two blank lines before it. The first window starts with one by indenting the file's first line.
- In group names, `\n` is a line feed, `\r` is a carriage return, and `\` before any other character is that character, so `Todo\:later` and `\pin` are group names, not a tab or pinned tabs, and `\\` is a backslash. Trailing whitespace is ignored unless escaped.
- A browser's group name is written exactly, with a `\` before outer whitespace, eg `\ Work\ `, so only an empty name is written as unnamed. In a title, line endings are written as `\n` and `\r`, and outer whitespace is dropped.
- A tab that's only a scheme, eg `data:`, is written without its title, since `data: Title` is a group name.
- Under a tab that's only a scheme, a comment that starts with a URL would make it a group name, so it's written with a `\` first, eg `\https://example.com`. The `\` stays part of the comment.
