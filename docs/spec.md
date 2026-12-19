# `.tabs` File Format

A `.tabs` file is split into lines. Each line is a tab, a group name, a comment, or blank. A blank line is empty or whitespace. Line order represents visual order. An indent level is two spaces or a ⇥ (tab character).

A tab is a URL, optionally followed by whitespace and a title. URLs must have any whitespace encoded (eg, `%20`), and be parseable. Titles are only for humans. Optional comments follow the lines beneath a tab, indented one level more than the tab.

At indent zero, a line that starts with a URL is a tab, and any other line is a group name. A group's tabs follow it, indented one level. Groups must have at least one tab and don't nest. A group's name is optional: a blank line followed by indented tabs is an unnamed group.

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

- An empty file is read as a single window with one new tab, and that browser state is written as an empty file. If that tab is pinned or grouped, an empty file would lose the pin or group, so it's written as an indented `about:blank` under its group. Any new tab URL, such as `about:blank` or `chrome://newtab/`, opens the browser's own new tab page.
- A parse error pauses syncing until the file is fixed.
- Leading and trailing blank lines are ignored on read and not written.
- Lines may end with a line feed (LF), a carriage return and line feed (CR LF), or the end of the file. Line endings are normalized on write to the file's detected style.
- Comments and formatting are preserved on write for unchanged windows, groups, and tabs, except for normalization.
- A window that starts with an unnamed group needs at least two blank lines before it. The first window starts with one by indenting the file's first line.
- In group names, `\` escapes the next character, so `Work\:` and `\pin` are group names, not a tab or pinned tabs, and `\\` is a backslash.
