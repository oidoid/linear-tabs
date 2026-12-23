// src/core/model.ts
var noGroupID = -1;

// src/core/url.ts
var newTabURLs = new Set([
  "chrome://newtab/",
  "chrome://new-tab-page/",
  "chrome://new-tab-page-third-party/",
  "about:blank",
  "edge://newtab/",
  "brave://newtab/"
]);
var newTabURL = "about:blank";
function isNewTab(url) {
  return newTabURLs.has(url) || newTabURLs.has(`${url}/`);
}
function isURL(text) {
  return !/\s/.test(text) && URL.canParse(text);
}
var chromiumSchemes = new Set([
  "brave:",
  "chrome:",
  "chrome-extension:",
  "chrome-untrusted:",
  "devtools:",
  "edge:",
  "isolated-app:"
]);
function parseURL(text) {
  const encoded = text.replace(/\s/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`);
  if (!URL.canParse(encoded))
    return;
  const url = new URL(encoded);
  if (chromiumSchemes.has(url.protocol) && url.host && !url.pathname)
    url.pathname = "/";
  return url.href;
}
function readTitle(url, title) {
  return isAddress(url, title) ? "" : title;
}
function isScheme(text) {
  return /^[^:]+:$/.test(text) && isURL(text);
}
function isAddress(url, title) {
  const { hostname, pathname, protocol } = new URL(url);
  if (protocol === "file:")
    return title === decodeEscapes(pathname.split("/").at(-1));
  if (!/^https?:$/.test(protocol))
    return spellURL(title) === spellURL(url);
  if (/^[^/?#]*\p{Lu}/u.test(title))
    return false;
  const spelled = spellURL(/^https?:/.test(title) ? title : `${protocol}//${title}`);
  return spelled === spellURL(url) || spelled === spellURL(`${protocol}//${hostname}`);
}
function spellURL(text) {
  return decodeEscapes(parseURL(text) ?? text).replace(/^https?:\/\/(?:[^/?#]*@)?(?:www\.)?/, "").replace(/\/$/, "");
}
function decodeEscapes(text) {
  return text.replace(/(?:%[\dA-F]{2})+/gi, (escapes) => {
    try {
      return decodeURIComponent(escapes);
    } catch {
      return escapes;
    }
  });
}
function isLikeHost(word) {
  return /[^.\s]\.[^.\s]/.test(word);
}

// src/core/match.ts
function match(doc, snap) {
  const wins = matchWins(doc, snap);
  let tabs = matchTabs(doc, snap, wins);
  if (pairLeftoverWins(doc, snap, wins, tabs))
    tabs = matchTabs(doc, snap, wins);
  return { wins, tabs, groups: matchGroups(doc, snap, wins, tabs) };
}
function withURLs(snap, urlsByTabID) {
  return {
    ...snap,
    wins: snap.wins.map((win) => ({
      ...win,
      tabs: win.tabs.map((tab) => ({
        ...tab,
        url: urlsByTabID.get(tab.id) ?? tab.url
      }))
    }))
  };
}
function tabsOf(win) {
  return win.nodes.flatMap((node) => node.type === "Tab" ? [node] : node.tabs);
}
function groupsOf(doc) {
  return doc.wins.flatMap((win) => win.nodes.filter((node) => node.type === "Group" && !node.pinned));
}
function keyOf(url) {
  return isNewTab(url) ? newTabURL : url;
}
function countKeys(urls) {
  const counts = new Map;
  for (const url of urls)
    counts.set(keyOf(url), (counts.get(keyOf(url)) ?? 0) + 1);
  return counts;
}
function matchWins(doc, snap) {
  const pairs = [];
  for (const [fileIndex, win] of doc.wins.entries()) {
    const fileTabs = tabsOf(win);
    const fileCounts = countKeys(fileTabs.map((tab) => tab.url));
    const pinned = new Set(win.nodes.flatMap((node) => node.type === "Group" && node.pinned ? node.tabs : []));
    const grouped = new Set(win.nodes.flatMap((node) => node.type === "Group" && !node.pinned ? node.tabs : []));
    for (const [snapIndex, winSnap] of snap.wins.entries()) {
      let overlap = 0;
      for (const [key, count] of countKeys(winSnap.tabs.map((tab) => tab.url)))
        overlap += Math.min(count, fileCounts.get(key) ?? 0);
      if (!overlap)
        continue;
      const aligned = fileTabs.filter((tab, i) => {
        const tabSnap = winSnap.tabs[i];
        return tabSnap && keyOf(tabSnap.url) === keyOf(tab.url) && tabSnap.pinned === pinned.has(tab) && tabSnap.groupID !== noGroupID === grouped.has(tab);
      }).length;
      pairs.push({ fileIndex, snapIndex, overlap, aligned });
    }
  }
  pairs.sort((l, r) => r.overlap - l.overlap || r.aligned - l.aligned || l.fileIndex - r.fileIndex || l.snapIndex - r.snapIndex);
  const wins = new Map;
  const used = new Set;
  for (const pair of pairs) {
    const win = doc.wins[pair.fileIndex];
    const winSnap = snap.wins[pair.snapIndex];
    if (wins.has(win) || used.has(winSnap))
      continue;
    wins.set(win, winSnap);
    used.add(winSnap);
  }
  const blanks = snap.wins.filter((winSnap) => !used.has(winSnap) && winSnap.tabs.every((tab) => isNewTab(tab.url)));
  for (const win of doc.wins) {
    if (wins.has(win))
      continue;
    const winSnap = blanks.shift();
    if (!winSnap)
      break;
    wins.set(win, winSnap);
  }
  return wins;
}
function pairLeftoverWins(doc, snap, wins, tabs) {
  const matchedTabs = new Set(tabs.values());
  const keptGroupIDs = new Set([...matchedTabs].map((tab) => tab.groupID));
  const stays = (tab) => !matchedTabs.has(tab) && (tab.groupID === noGroupID || !keptGroupIDs.has(tab.groupID));
  const used = new Set(wins.values());
  const leftovers = snap.wins.filter((winSnap) => !used.has(winSnap));
  let paired = false;
  for (const win of doc.wins) {
    if (wins.has(win))
      continue;
    const opens = tabsOf(win).some((tab) => !tabs.has(tab));
    const index = leftovers.findIndex((winSnap) => opens || winSnap.tabs.some(stays));
    if (index === -1)
      continue;
    wins.set(win, leftovers.splice(index, 1)[0]);
    paired = true;
  }
  return paired;
}
function matchTabs(doc, snap, wins) {
  const tabs = new Map;
  for (const [win, winSnap] of wins)
    pairTabs(tabs, tabsOf(win), winSnap.tabs);
  const matched = new Set(tabs.values());
  pairTabs(tabs, doc.wins.flatMap(tabsOf).filter((tab) => !tabs.has(tab)), snap.wins.flatMap((winSnap) => winSnap.tabs).filter((tab) => !matched.has(tab)));
  return tabs;
}
function pairTabs(tabs, fileTabs, snapTabs) {
  const queues = Map.groupBy(snapTabs, (tab) => keyOf(tab.url));
  for (const tab of fileTabs) {
    const tabSnap = queues.get(keyOf(tab.url))?.shift();
    if (tabSnap)
      tabs.set(tab, tabSnap);
  }
}
function matchGroups(doc, snap, wins, tabs) {
  const groups = groupsOf(doc);
  const pairs = [];
  for (const [fileIndex, group] of groups.entries()) {
    for (const [snapIndex, groupSnap] of snap.groups.entries()) {
      const shared = group.tabs.filter((tab) => tabs.get(tab)?.groupID === groupSnap.id).length;
      if (!shared)
        continue;
      const sameName = group.name === groupSnap.title;
      pairs.push({ group, groupSnap, fileIndex, snapIndex, shared, sameName });
    }
  }
  pairs.sort((l, r) => r.shared - l.shared || Number(r.sameName) - Number(l.sameName) || l.fileIndex - r.fileIndex || l.snapIndex - r.snapIndex);
  const matched = new Map;
  const used = new Set;
  for (const pair of pairs) {
    if (matched.has(pair.group) || used.has(pair.groupSnap))
      continue;
    matched.set(pair.group, pair.groupSnap);
    used.add(pair.groupSnap);
  }
  pairLeftoverGroups(doc, snap, wins, tabs, matched, used);
  return matched;
}
function pairLeftoverGroups(doc, snap, wins, tabs, matched, used) {
  const matchedTabs = new Set(tabs.values());
  for (const win of doc.wins) {
    const winSnap = wins.get(win);
    if (!winSnap)
      continue;
    const closingGroupIDs = new Set(winSnap.tabs.filter((tab) => !matchedTabs.has(tab)).map((tab) => tab.groupID));
    const leftovers = snap.groups.filter((groupSnap) => groupSnap.winID === winSnap.id && !used.has(groupSnap) && closingGroupIDs.has(groupSnap.id));
    const groups = win.nodes.filter((node) => node.type === "Group" && !node.pinned && !matched.has(node));
    for (const sameName of [true, false])
      for (const group of groups) {
        if (matched.has(group))
          continue;
        const index = leftovers.findIndex((groupSnap) => !sameName || groupSnap.title === group.name);
        if (index === -1)
          continue;
        const groupSnap = leftovers.splice(index, 1)[0];
        matched.set(group, groupSnap);
        used.add(groupSnap);
      }
  }
}

// src/core/diff.ts
function diff(snap, doc) {
  const matching = match(doc, snap);
  let count = 0;
  const newRef = () => `new-${count++}`;
  const winRefs = new Map;
  for (const win of doc.wins)
    winRefs.set(win, matching.wins.get(win)?.id ?? newRef());
  const tabRefs = new Map;
  for (const tab of doc.wins.flatMap(tabsOf))
    tabRefs.set(tab, matching.tabs.get(tab)?.id ?? newRef());
  const groupRefs = new Map;
  for (const group of groupsOf(doc))
    groupRefs.set(group, matching.groups.get(group)?.id ?? newRef());
  const staying = new Set;
  for (const [group, groupSnap] of matching.groups)
    for (const tab of group.tabs)
      if (matching.tabs.get(tab)?.groupID === groupSnap.id)
        staying.add(tab);
  const snapTabs = new Map(snap.wins.flatMap((win) => win.tabs.map((tab) => [tab.id, { tab, winID: win.id }])));
  const ops = [];
  const created = new Set;
  const blanks = [];
  const seeds = new Set;
  const touched = new Set;
  for (const win of doc.wins) {
    const winRef = winRefs.get(win);
    if (matching.wins.has(win))
      continue;
    touched.add(winRef);
    const tabs = tabsOf(win);
    const moving = tabs.find((tab) => matching.tabs.has(tab) && !staying.has(tab));
    const opening = tabs.find((tab) => !matching.tabs.has(tab));
    let seed;
    if (moving) {
      seeds.add(moving);
      seed = { type: "Move", tabID: matching.tabs.get(moving).id };
      touched.add(snapTabs.get(seed.tabID).winID);
    } else if (opening) {
      created.add(opening);
      seed = {
        type: "Open",
        tab: tabRefs.get(opening),
        url: opening.url
      };
    } else {
      const tab = newRef();
      blanks.push(tab);
      seed = { type: "Blank", tab };
    }
    ops.push({ type: "CreateWin", win: winRef, seed });
  }
  for (const win of doc.wins) {
    for (const tab of tabsOf(win)) {
      if (matching.tabs.has(tab) || created.has(tab))
        continue;
      created.add(tab);
      touched.add(winRefs.get(win));
      ops.push({
        type: "CreateTab",
        tab: tabRefs.get(tab),
        win: winRefs.get(win),
        url: tab.url
      });
    }
  }
  const ungroup = [];
  for (const win of doc.wins) {
    for (const node of win.nodes) {
      const group = node.type === "Group" && !node.pinned ? node : undefined;
      const pinned = node.type === "Group" && node.pinned;
      for (const tab of node.type === "Tab" ? [node] : node.tabs) {
        const tabSnap = matching.tabs.get(tab);
        const current = tabSnap ?? { pinned: false, groupID: noGroupID };
        if (current.pinned !== pinned) {
          touched.add(winRefs.get(win));
          if (tabSnap)
            touched.add(snapTabs.get(tabSnap.id).winID);
          ops.push({ type: "SetPinned", tab: tabRefs.get(tab), pinned });
        }
        const groupID = group && matching.groups.get(group)?.id;
        if (tabSnap && !pinned && !seeds.has(tab) && tabSnap.groupID !== noGroupID && tabSnap.groupID !== groupID) {
          touched.add(winRefs.get(win));
          touched.add(snapTabs.get(tabSnap.id).winID);
          ungroup.push(tabSnap.id);
        }
      }
    }
  }
  if (ungroup.length)
    ops.push({ type: "Ungroup", tabIDs: ungroup });
  const targetWins = new Map;
  for (const win of doc.wins)
    for (const tab of tabsOf(win)) {
      const tabSnap = matching.tabs.get(tab);
      if (tabSnap)
        targetWins.set(tabSnap.id, win);
    }
  const joins = [];
  const reorders = [];
  for (const win of doc.wins) {
    const winRef = winRefs.get(win);
    const groups = win.nodes.filter((node) => node.type === "Group" && !node.pinned);
    const joiners = new Map(groups.map((group) => [group, group.tabs.filter((tab) => !staying.has(tab))]));
    const inPlace = !touched.has(winRef) && groups.every((group) => matching.groups.has(group) && !joiners.get(group).length) && sameIDs(snap.wins.find((winSnap) => winSnap.id === winRef).tabs.filter((tab) => targetWins.get(tab.id) === win).map((tab) => tab.id), tabsOf(win).map((tab) => tabRefs.get(tab)));
    if (inPlace)
      continue;
    let after = { type: "Start" };
    let tail = { type: "Start" };
    for (const node of win.nodes) {
      const nodeStart = tail;
      const nodeTabs = node.type === "Tab" ? [node] : node.tabs;
      tail = { type: "AfterTab", tab: tabRefs.get(nodeTabs.at(-1)) };
      const groupSnap = node.type === "Group" && !node.pinned ? matching.groups.get(node) : undefined;
      if (node.type === "Group" && !node.pinned && groupSnap) {
        ops.push({
          type: "MoveGroup",
          groupID: groupSnap.id,
          win: winRef,
          after
        });
        after = { type: "AfterGroup", groupID: groupSnap.id };
        const tabs = joiners.get(node);
        for (const tab of tabs) {
          ops.push({
            type: "Move",
            tab: tabRefs.get(tab),
            win: winRef,
            after
          });
          after = { type: "AfterTab", tab: tabRefs.get(tab) };
        }
        if (tabs.length)
          joins.push({
            type: "Group",
            tabs: tabs.map((tab) => tabRefs.get(tab)),
            group: groupSnap.id,
            win: winRef
          });
        const joined = [
          ...node.tabs.filter((tab) => staying.has(tab)).sort((l, r) => indexOf(snap, l, matching.tabs) - indexOf(snap, r, matching.tabs)),
          ...tabs
        ];
        if (joined.some((tab, i) => tab !== node.tabs[i])) {
          let member = nodeStart;
          for (const tab of node.tabs) {
            reorders.push({
              type: "Move",
              tab: tabRefs.get(tab),
              win: winRef,
              after: member
            });
            member = { type: "AfterTab", tab: tabRefs.get(tab) };
          }
        }
        continue;
      }
      const tabs = node.type === "Tab" ? [node] : node.tabs;
      for (const tab of tabs) {
        ops.push({
          type: "Move",
          tab: tabRefs.get(tab),
          win: winRef,
          after
        });
        after = { type: "AfterTab", tab: tabRefs.get(tab) };
      }
      if (node.type === "Group" && !node.pinned)
        joins.push({
          type: "Group",
          tabs: tabs.map((tab) => tabRefs.get(tab)),
          group: groupRefs.get(node),
          win: winRef
        });
    }
  }
  ops.push(...joins, ...reorders);
  for (const group of groupsOf(doc)) {
    const groupSnap = matching.groups.get(group);
    if ((groupSnap?.title ?? "") === group.name)
      continue;
    ops.push({
      type: "SetGroupTitle",
      group: groupRefs.get(group),
      title: group.name
    });
  }
  const matched = new Set(matching.tabs.values());
  const closing = [
    ...snap.wins.flatMap((win) => win.tabs.filter((tab) => !matched.has(tab)).map((tab) => tab.id)),
    ...blanks
  ];
  if (closing.length)
    ops.push({ type: "CloseTabs", tabs: closing });
  return ops;
}
function readClosing(snap, doc) {
  const matching = match(doc, snap);
  const matchedTabs = new Set(matching.tabs.values());
  const reused = new Set(matching.wins.values());
  const tabs = snap.wins.flatMap((win) => win.tabs).filter((tab) => !matchedTabs.has(tab));
  const wins = snap.wins.flatMap((win, i) => !reused.has(win) && win.tabs.every((tab) => !matchedTabs.has(tab)) ? [
    {
      position: i + 1,
      tabs: win.tabs.length,
      blank: win.tabs.every((tab) => isNewTab(tab.url))
    }
  ] : []);
  return { tabs, wins };
}
function readOpening(snap, doc) {
  const matching = match(doc, snap);
  const tabs = doc.wins.flatMap(tabsOf).filter((tab) => !matching.tabs.has(tab));
  const wins = doc.wins.flatMap((win, i) => !matching.wins.has(win) ? [
    {
      position: i + 1,
      tabs: tabsOf(win).length,
      blank: tabsOf(win).every((tab) => isNewTab(tab.url))
    }
  ] : []);
  return { tabs, wins };
}
function isSameTabs(l, r) {
  return tabsKey(l) === tabsKey(r);
}
function countMoves(snap, doc) {
  const matching = match(doc, snap);
  const was = new Map;
  for (const winSnap of snap.wins)
    for (const [index, tabSnap] of winSnap.tabs.entries())
      was.set(tabSnap, { winID: winSnap.id, index });
  let moves = 0;
  for (const win of doc.wins) {
    const winID = matching.wins.get(win)?.id;
    const kept = [];
    for (const tab of tabsOf(win)) {
      const tabSnap = matching.tabs.get(tab);
      if (!tabSnap)
        continue;
      const from = was.get(tabSnap);
      if (from.winID === winID)
        kept.push(from.index);
      else
        moves++;
    }
    moves += kept.length - longestRising(kept);
  }
  return moves;
}
function longestRising(nums) {
  const tails = [];
  for (const num of nums) {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = lo + hi >> 1;
      if (tails[mid] < num)
        lo = mid + 1;
      else
        hi = mid;
    }
    tails[lo] = num;
  }
  return tails.length;
}
function sameIDs(current, target) {
  return current.length === target.length && current.every((id, i) => id === target[i]);
}
function indexOf(snap, tab, tabs) {
  const tabSnap = tabs.get(tab);
  for (const win of snap.wins) {
    const i = win.tabs.indexOf(tabSnap);
    if (i !== -1)
      return i;
  }
  return -1;
}
function tabsKey(snap) {
  return JSON.stringify([
    snap.wins.map((win) => [
      win.id,
      win.tabs.map((tab) => [tab.id, tab.url, tab.pinned, tab.groupID])
    ]),
    snap.groups.map((group) => [group.id, group.winID, group.title])
  ]);
}

// src/core/parse.ts
var hostHint = "; URLs need a scheme, eg https://example.com";
function parse(text) {
  return new Parser(readLines(text)).parse();
}

class Parser {
  #lines;
  #rawTexts;
  #errors = [];
  #wins = [];
  #gap = [];
  #nodes = [];
  #ctx = { type: "Top" };
  constructor(lines) {
    this.#lines = lines;
    this.#rawTexts = lines.map((ln) => ln.rawText);
  }
  parse() {
    const lines = this.#lines;
    const eol = detectEOL(lines);
    const indent = detectIndent(lines);
    const first = lines.findIndex((ln) => !ln.blank);
    if (first === -1)
      return newEmptyDoc(eol);
    const last = lines.findLastIndex((ln) => !ln.blank);
    if (lines[first].indentLvl)
      this.#openUnnamedGroup(undefined);
    for (let i = first;i <= last; i++) {
      const ln = lines[i];
      if (!ln.blank) {
        this.#readLine(ln);
        continue;
      }
      let next = i;
      while (lines[next].blank)
        next++;
      this.#readBlanks(lines.slice(i, next), lines[next]);
      i = next - 1;
    }
    const wins = this.#end();
    if (this.#errors.length)
      return {
        type: "Failed",
        errors: this.#errors.toSorted((l, r) => l.line - r.line)
      };
    return {
      type: "Doc",
      wins,
      eol,
      indent,
      eof: lines[last].ending !== undefined
    };
  }
  #readBlanks(blanks, next) {
    this.#close();
    if (!next.indentLvl)
      return this.#newWin(blanks);
    if (blanks.length > 1)
      this.#newWin(blanks.slice(0, -1));
    this.#openUnnamedGroup(blanks.at(-1));
  }
  #readLine(ln) {
    if (!ln.indentLvl)
      return this.#readTopLine(ln);
    const ctx = this.#ctx;
    if (ctx.type === "TopTab") {
      if (ln.indentLvl < 1)
        return this.#report(ln, "E3", "indented line under a tab with no whole indent level");
      ctx.comments.push(newComment(ln, 1));
      return;
    }
    if (ctx.type === "Top")
      throw Error("indented line outside a group or tab");
    ctx.hasLines = true;
    if (ln.indentLvl >= 2) {
      if (ctx.comments)
        ctx.comments.push(newComment(ln, 2));
      else
        this.#report(ln, "E3", "comment before the group's first tab");
      return;
    }
    ctx.comments = [];
    if (!Number.isInteger(ln.indentLvl))
      return this.#report(ln, "E3", "uneven indent: a level is two spaces or one tab");
    const tabLine = readTabLine(this.#rawTexts, ln);
    if (!tabLine) {
      const hint = isLikeHost(firstWord(ln.line.text)) ? hostHint : "";
      return this.#report(ln, "E2", `expected a tab in a group: a URL, then an optional title${hint}`);
    }
    ctx.tabs.push({
      type: "Tab",
      line: ln.line,
      ...tabLine,
      comments: ctx.comments
    });
  }
  #openUnnamedGroup(heading) {
    this.#ctx = {
      type: "Group",
      heading,
      name: "",
      tabs: [],
      comments: undefined,
      hasLines: false
    };
  }
  #end() {
    this.#close();
    this.#wins.push({ gap: this.#gap, nodes: this.#nodes });
    return this.#wins;
  }
  #readTopLine(ln) {
    this.#close();
    const tabLine = readTabLine(this.#rawTexts, ln);
    if (tabLine) {
      const comments = [];
      this.#nodes.push({ type: "Tab", line: ln.line, ...tabLine, comments });
      this.#ctx = { type: "TopTab", comments };
      return;
    }
    this.#ctx = {
      type: "Group",
      heading: ln,
      name: readGroupName(ln.rawText),
      tabs: [],
      comments: undefined,
      hasLines: false
    };
  }
  #close() {
    const ctx = this.#ctx;
    this.#ctx = { type: "Top" };
    if (ctx.type !== "Group")
      return;
    if (!ctx.hasLines && ctx.heading) {
      const hint = isLikeHost(firstWord(ctx.heading.rawText)) ? hostHint : "";
      this.#report(ctx.heading, "E1", `group "${trimName(ctx.heading.rawText)}" has no indented tab after it${hint}`);
    }
    this.#nodes.push(newGroup(ctx, this.#nodes.length === 0));
  }
  #newWin(blanks) {
    this.#wins.push({ gap: this.#gap, nodes: this.#nodes });
    this.#gap = blanks.map((ln) => ln.line);
    this.#nodes = [];
  }
  #report(ln, code, msg) {
    this.#errors.push({ line: ln.num, code, msg });
  }
}
function readIndentLvl(rawText) {
  let lvl = 0;
  for (let i = 0;; ) {
    if (rawText[i] === "\t") {
      lvl++;
      i++;
    } else if (rawText[i] === " " && rawText[i + 1] === " ") {
      lvl++;
      i += 2;
    } else if (rawText[i] === " ") {
      lvl += 0.5;
      i++;
    } else
      return lvl;
  }
}
function readIndent(raw, maxLevels) {
  let i = 0;
  let indentLvl = 0;
  while (indentLvl < maxLevels) {
    if (raw[i] === "\t")
      i++;
    else if (raw[i] === " " && raw[i + 1] === " ")
      i += 2;
    else
      break;
    indentLvl++;
  }
  return { indentLvl, indent: raw.slice(0, i) };
}
function isTabAt(lines, i) {
  if (!startsWithURL(lines[i]))
    return false;
  if (!isScheme(lines[i].trim()))
    return true;
  const lvl = readIndentLvl(lines[i]);
  for (let j = i + 1;j < lines.length; j++) {
    if (isBlank(lines[j]) || readIndentLvl(lines[j]) <= lvl)
      break;
    if (startsWithURL(lines[j]))
      return false;
  }
  return true;
}
function startsWithURL(ln) {
  const text = trimEnd(ln.replace(/^[ \t]+/, ""));
  const word = firstWord(text);
  return isURL(word) && (!isScheme(word) || word === text);
}
function isBlank(text) {
  return !text.trim();
}
function readGroupName(raw) {
  return trimName(raw).replace(/\\(.)/gs, (_, char) => char === "n" ? `
` : char === "r" ? "\r" : char);
}
function trimName(raw) {
  const text = trimEnd(raw);
  const slashes = /\\*$/.exec(text)[0].length;
  return slashes % 2 ? raw.slice(0, text.length + 1) : text;
}
function trimEnd(text) {
  return text.replace(/[ \t]+$/, "");
}
function readLines(text) {
  const pieces = text.split(`
`);
  if (pieces.at(-1) === "")
    pieces.pop();
  return pieces.map((piece, i) => {
    const lf = i < pieces.length - 1 || text.endsWith(`
`);
    const crlf = lf && piece.endsWith("\r");
    const rawText = crlf ? piece.slice(0, -1) : piece;
    const blank = isBlank(rawText);
    const { indent } = readIndent(rawText, Infinity);
    const rest = rawText.slice(indent.length);
    return {
      num: i + 1,
      rawText,
      ending: crlf ? "CRLF" : lf ? "LF" : undefined,
      blank,
      indentLvl: blank ? 0 : readIndentLvl(rawText),
      line: blank ? { indent: rawText, text: "" } : { indent, text: rest }
    };
  });
}
function detectEOL(lines) {
  let lf = 0;
  let crlf = 0;
  for (const ln of lines) {
    if (ln.ending === "LF")
      lf++;
    else if (ln.ending === "CRLF")
      crlf++;
  }
  return crlf > lf ? `\r
` : `
`;
}
function detectIndent(lines) {
  let tabs = 0;
  let spaces = 0;
  for (const ln of lines) {
    if (ln.blank)
      continue;
    if (ln.rawText.startsWith("\t"))
      tabs++;
    else if (ln.rawText.startsWith("  "))
      spaces++;
  }
  return tabs > spaces ? "\t" : "  ";
}
function newEmptyDoc(eol) {
  const tab = {
    type: "Tab",
    line: { indent: "", text: newTabURL },
    url: newTabURL,
    title: "",
    comments: []
  };
  return {
    type: "Doc",
    wins: [{ gap: [], nodes: [tab] }],
    eol,
    indent: "  ",
    eof: true
  };
}
function readTabLine(rawTexts, ln) {
  if (!isTabAt(rawTexts, ln.num - 1))
    return;
  const { text } = ln.line;
  const word = firstWord(text);
  const url = parseURL(word);
  if (url == null)
    return;
  return { url, title: trimEnd(text.slice(word.length).replace(/^[ \t]+/, "")) };
}
function firstWord(text) {
  return /^[^ \t]*/.exec(text)[0];
}
function newComment(ln, levels) {
  return {
    line: ln.line,
    text: ln.rawText.slice(readIndent(ln.rawText, levels).indent.length)
  };
}
function newGroup(ctx, first) {
  const heading = ctx.heading?.rawText;
  return {
    type: "Group",
    heading: ctx.heading?.line,
    name: ctx.name,
    pinned: first && heading != null && trimEnd(heading).toLowerCase() === "pin",
    tabs: ctx.tabs
  };
}

// src/core/backup-change.ts
function readBackupChange(older, newer) {
  if (older == null)
    return { type: "Oldest" };
  const before = parse(older);
  const after = parse(newer);
  if (before.type === "Failed" || after.type === "Failed")
    return { type: "Errors" };
  const snap = snapOf(before);
  const closing = readClosing(snap, after);
  const opening = readOpening(snap, after);
  const wins = after.wins.length - before.wins.length;
  const closed = { wins: Math.max(0, -wins), tabs: closing.tabs.length };
  const opened = { wins: Math.max(0, wins), tabs: opening.tabs.length };
  if (closed.tabs || closed.wins || opened.tabs || opened.wins)
    return { type: "Counts", opened, closed };
  if (diff(snap, after).length)
    return { type: "Rearranged" };
  return older === newer ? { type: "None" } : { type: "TextOnly" };
}
function snapOf(doc) {
  let nextID = 1;
  const wins = [];
  const groups = [];
  for (const win of doc.wins) {
    const winID = nextID++;
    const tabs = [];
    for (const node of win.nodes) {
      let groupID = noGroupID;
      if (node.type === "Group" && !node.pinned) {
        groupID = nextID++;
        groups.push({ id: groupID, winID, title: node.name });
      }
      const pinned = node.type === "Group" && node.pinned;
      for (const tab of node.type === "Tab" ? [node] : node.tabs)
        tabs.push({
          id: nextID++,
          url: tab.url,
          title: tab.title,
          pinned,
          groupID
        });
    }
    wins.push({ id: winID, tabs, activeTabID: undefined });
  }
  return { wins, groups };
}

// src/core/time.ts
var weekdays = [
  "Sun",
  "Mon",
  "Tue",
  "Wed",
  "Thu",
  "Fri",
  "Sat"
];
function formatTime(millis) {
  const date = new Date(millis);
  const day = [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0")
  ].join("-");
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const clock = `${hours % 12 || 12}${minutes ? `:${String(minutes).padStart(2, "0")}` : ""}${hours < 12 ? "a" : "p"}`;
  return `${day} ${weekdays[date.getDay()]} ${clock}`;
}

// src/worker/file.ts
async function hasAccess(handle) {
  return await handle.queryPermission({ mode: "readwrite" }) === "granted";
}
async function readUsableName(handle) {
  if (!handle)
    return;
  if (await handle.queryPermission({ mode: "readwrite" }) !== "granted")
    return;
  try {
    await handle.getFile();
  } catch {
    return;
  }
  return handle.name;
}
async function readFileChanged(handle, stamp) {
  const file = await handle.getFile();
  return file.lastModified !== stamp?.lastModified || file.size !== stamp.size;
}
async function readFileText(handle) {
  const file = await handle.getFile();
  const text = await file.text();
  return {
    text,
    stamp: {
      lastModified: file.lastModified,
      size: file.size,
      hash: await hash(text)
    }
  };
}
async function writeFileText(handle, text) {
  const writable = await handle.createWritable();
  try {
    await writable.write(text);
  } finally {
    await writable.close();
  }
  return await writtenStamp(text, await handle.getFile());
}
async function writtenStamp(text, file) {
  const hashed = await hash(text);
  if (await file.text() !== text)
    return { lastModified: -1, size: -1, hash: hashed };
  return { lastModified: file.lastModified, size: file.size, hash: hashed };
}
async function hash(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

// src/worker/fire.ts
function fire(work) {
  return (...args) => void (async () => {
    try {
      await work(...args);
    } catch (err) {
      reportError(err);
    }
  })();
}

// src/worker/msgs.ts
async function sendMsg(msg) {
  try {
    await browser.runtime.sendMessage(msg);
  } catch {}
}
function isMsg(val) {
  return typeof val === "object" && val != null && "type" in val && typeof val.type === "string";
}

// src/worker/store.ts
var maxBackups = 50;
var dbName = "linear-tabs";
var dbVersion = 1;
function upgradeDB(db) {
  db.createObjectStore("local");
  db.createObjectStore("session");
  db.createObjectStore("backups", { keyPath: "id", autoIncrement: true });
}

class Store {
  static open() {
    return new Store(new Connection(async () => {
      const req = indexedDB.open(dbName, dbVersion);
      req.addEventListener("upgradeneeded", () => upgradeDB(req.result));
      return await done(req);
    }));
  }
  #db;
  constructor(db) {
    this.#db = db;
  }
  async getLocal(key) {
    return await done((await this.#tx("local", "readonly")).get(key));
  }
  async setLocal(key, val) {
    const store = await this.#tx("local", "readwrite");
    if (val === undefined)
      await done(store.delete(key));
    else
      await done(store.put(val, key));
  }
  async getSession(key) {
    return await done((await this.#tx("session", "readonly")).get(key));
  }
  async setSession(key, val) {
    const store = await this.#tx("session", "readwrite");
    if (val === undefined)
      await done(store.delete(key));
    else
      await done(store.put(val, key));
  }
  async clearSession() {
    await done((await this.#tx("session", "readwrite")).clear());
  }
  async addBackup(filename, text) {
    const store = await this.#tx("backups", "readwrite");
    store.add({ savedAt: Date.now(), filename, text });
    const keys = await done(store.getAllKeys());
    for (const key of keysToPrune(keys))
      store.delete(key);
    await committed(store.transaction);
  }
  async clearBackups() {
    await done((await this.#tx("backups", "readwrite")).clear());
  }
  async queryBackups() {
    const backups = await done((await this.#tx("backups", "readonly")).getAll());
    return backups.reverse();
  }
  async newestBackup() {
    const cursor = await done((await this.#tx("backups", "readonly")).openCursor(null, "prev"));
    return cursor?.value ?? undefined;
  }
  async getBackup(backupID) {
    return await done((await this.#tx("backups", "readonly")).get(backupID));
  }
  async #tx(name, mode) {
    return (await this.#db.get()).transaction(name, mode).objectStore(name);
  }
}
function keysToPrune(keys) {
  return keys.slice(0, Math.max(0, keys.length - maxBackups));
}
function committed(tx) {
  return new Promise((resolve, reject) => {
    const fail = () => reject(tx.error ?? Error("IndexedDB write failed"));
    tx.addEventListener("complete", () => resolve());
    tx.addEventListener("error", fail);
    tx.addEventListener("abort", fail);
  });
}
function done(req) {
  return new Promise((resolve, reject) => {
    req.addEventListener("success", () => resolve(req.result));
    req.addEventListener("error", () => reject(req.error ?? Error("IndexedDB request failed")));
  });
}

class Connection {
  #open;
  #db;
  constructor(open) {
    this.#open = open;
  }
  async get() {
    this.#db ??= this.#connect();
    return await this.#db;
  }
  async #connect() {
    let db;
    try {
      db = await this.#open();
    } catch (err) {
      this.#db = undefined;
      throw err;
    }
    const opened = this.#db;
    const drop = () => {
      if (this.#db === opened)
        this.#db = undefined;
    };
    db.addEventListener("close", drop);
    db.addEventListener("versionchange", () => {
      db.close();
      drop();
    });
    return db;
  }
}

// src/ui/format.ts
var fileButtonIDs = [
  "open",
  "create",
  "view",
  "read",
  "write",
  "unlink"
];
var noFileTip = "Open or create a file first.";
var manualSyncOffTip = "Turn on manual sync to use.";
var everyVisitTip = 'Choose "Allow on every visit" when asked, or syncing stops when this page closes.';
var buttonTitles = {
  backupView: "Show this backup's text.",
  backupHide: "Hide this backup's text.",
  backupDiff: "Show how this backup differs from the one before it: - lines it no longer had, + lines it added.",
  backupHideDiff: "Hide the differences.",
  backupNoDiff: "No earlier backup to compare with.",
  restore: "Write this backup's text to the file, after backing up its current text, and change the browser to match. Asks first, showing what would close and open.",
  restoreUnsaved: "Write this backup's text to the file without saving its current text, since backups are off, and change the browser to match. Asks first, showing what would close and open.",
  restoreNoFile: "Open or create a file first."
};
function formatSize(bytes) {
  return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`;
}
function formatFileStatus(state) {
  const name = state.filename;
  if (name == null)
    return [
      "No file picked. Open or create a ",
      { code: ".tabs" },
      " file to sync."
    ];
  const file = { name };
  const when = state.lastSyncAt && formatTime(state.lastSyncAt);
  const last = when ? ` Last synced ${when}.` : "";
  if (state.lostAccess)
    return [file, ` lost access: Open File… to pick it again.${last}`];
  if (state.paused)
    return [file, ` paused: fix the errors below.${last}`];
  if (state.confirming)
    return [file, ` waiting: answer the question in the prompt window.${last}`];
  const errors = state.problems.length ? ", with the errors below" : "";
  if (state.manualSync)
    return [
      file,
      ` syncs only when you press Read File… or Write ` + `File…${errors}.${when ? ` Last synced ${when}.` : " Not synced yet."}`
    ];
  return when ? [file, ` last synced ${when}${errors}.`] : ["Syncing ", file, `${errors}.`];
}
function statusText(stat) {
  return stat.map((part) => typeof part === "string" ? part : "name" in part ? part.name : part.code).join("");
}
function statusNodes(stat, doc) {
  return stat.map((part) => {
    if (typeof part === "string")
      return doc.createTextNode(part);
    if ("code" in part) {
      const code = doc.createElement("code");
      code.textContent = part.code;
      return code;
    }
    const strong = doc.createElement("strong");
    const code = strong.appendChild(doc.createElement("code"));
    code.textContent = part.name;
    return strong;
  });
}
function formatFileButtons(filename, manualSync, linked) {
  const needsFile = (tip) => filename == null ? { disabled: true, tip: noFileTip } : { disabled: false, tip };
  const manualSyncButton = (tip) => manualSync ? needsFile(tip) : { disabled: true, tip: manualSyncOffTip };
  return {
    open: {
      disabled: false,
      tip: manualSync ? `Pick a .tabs file to link; nothing syncs until Read File… or ` + `Write File…. ${everyVisitTip}` : `Pick a .tabs file to sync; the browser updates if you confirm. ` + `${everyVisitTip}`
    },
    create: {
      disabled: false,
      tip: 'Make a new .tabs file from your current tabs. Choose "Allow on ' + 'every visit" for it too.'
    },
    view: needsFile("Show or hide the file's current text."),
    read: manualSyncButton("Make the browser match the file, after you confirm."),
    write: manualSyncButton("Write the browser to the file, after you confirm. Backs up the " + "file's current text first, unless backups are disabled."),
    unlink: linked ? {
      disabled: false,
      tip: "Stop syncing and forget the file. The file and backups stay."
    } : { disabled: true, tip: noFileTip }
  };
}
function formatConfirm(confirmation) {
  const { closing, opening, firstApply, origin } = confirmation;
  if (origin.type === "ClearBackups")
    return { question: [formatClearBackups(origin.count)], button: "Delete" };
  if (origin.type === "Restore")
    return {
      question: [`Restore the backup from ${formatTime(origin.savedAt)}?`],
      button: "Apply"
    };
  if (origin.type === "Read")
    return {
      question: ["Make the browser match ", { name: origin.filename }, "?"],
      button: "Apply"
    };
  if (origin.type === "EndManualSync")
    return {
      question: [
        "Make the browser match ",
        { name: origin.filename },
        " and sync on its own again?"
      ],
      button: "Apply"
    };
  if (origin.type === "Write")
    return {
      question: ["Write the browser to ", { name: origin.filename }, "?"],
      button: "Apply"
    };
  if (firstApply)
    return {
      question: ["Apply ", { name: firstApply.filename }, " to the browser?"],
      button: "Apply"
    };
  if (closing && opening)
    return {
      question: [
        `Close ${formatChange(closing)} and open ${formatChange(opening)}?`
      ],
      button: "Apply"
    };
  if (opening)
    return { question: [`Open ${formatChange(opening)}?`], button: "Apply" };
  return {
    question: [`Close ${closing ? formatChange(closing) : "tabs"}?`],
    button: "Apply"
  };
}
function formatNoChanges(origin, firstApply) {
  if (origin.type === "Restore" && !origin.parses)
    return "The backup has parse errors, so the browser stays as it is.";
  if (origin.type === "Write")
    return "No changes: the file wouldn't change.";
  if (firstApply?.moves)
    return "Nothing opens or closes.";
  return "No changes: the browser wouldn't change.";
}
function formatMark(line) {
  if (line.mark === " ")
    return;
  if (line.mark === "→")
    return "moves here";
  if (line.mark === "↔")
    return "comes from another group";
  if (line.mark === "←")
    return "leaves its group";
  const shows = line.kind === "Tab" || line.kind === "Window";
  if (line.mark === "-")
    return shows ? "closes" : "removed";
  return shows ? "opens" : "added";
}
function formatConfirmButtonClass(confirmation) {
  return confirmation.origin.type === "ClearBackups" ? "primary destructive" : "primary";
}
function formatConfirmIntro(confirmation) {
  const { origin } = confirmation;
  if (origin.type === "ClearBackups")
    return ["This can't be undone. The file and the browser don't change."];
  if (origin.type === "Restore")
    return [
      "Restore writes the backup to ",
      { name: origin.filename },
      (origin.backsUp ? ", after backing up the file's current text" : "") + (origin.parses ? ", and the browser changes to match it." : ". It has parse errors, so syncing pauses until they're fixed.") + (origin.backsUp ? "" : " Backups are off, so the current text won't be saved first.") + " Cancel changes nothing."
    ];
  if (origin.type === "Read")
    return [
      "Read makes the browser match ",
      { name: origin.filename },
      ", then writes the file back in its usual form. Cancel changes nothing."
    ];
  if (origin.type === "EndManualSync")
    return [
      "Turning off manual sync makes the browser match ",
      { name: origin.filename },
      " first, as at a browser start; after that, sync runs on its own. " + "To keep the browser instead, Cancel and press Write File… first. " + "Cancel changes nothing."
    ];
  if (origin.type === "Write")
    return [
      "Write replaces ",
      { name: origin.filename },
      origin.backsUp ? "'s text with the browser's, after backing it up." : "'s text with the browser's. Backups are off, so the current " + "text won't be saved first.",
      " The browser doesn't change. Cancel changes nothing."
    ];
  const cancel = [
    " Cancel unsyncs the ",
    { name: origin.filename },
    " file and changes nothing; open it again to resync."
  ];
  return confirmation.firstApply ? [
    { name: confirmation.firstApply.filename },
    " was just loaded, so Linear Tabs asks before making the browser " + "match it.",
    ...cancel
  ] : ["Your file edit would make these changes.", ...cancel];
}
function formatChange(change) {
  return [
    change.wins && `${change.wins} ${change.wins === 1 ? "window" : "windows"}`,
    change.tabs && `${change.tabs} ${change.tabs === 1 ? "tab" : "tabs"}`
  ].filter(Boolean).join(" and ");
}
function formatChangeLabel(verb, change) {
  return `${verb} ${formatChange(change).replace(" and ", ", ")}`;
}
function formatChangesLabel(closing, opening) {
  return [
    "Changes",
    closing && formatChangeLabel("Closes", closing),
    opening && formatChangeLabel("Opens", opening)
  ].filter(Boolean).join(" · ");
}
function formatClearBackups(count) {
  return count === 1 ? "Delete the 1 backup?" : `Delete all ${count} backups?`;
}
function formatClearBackupsButton(count) {
  return count ? { disabled: false, title: "Delete every saved backup." } : { disabled: true, title: "No backups to clear." };
}
function formatOtherItems(firstApply) {
  const { moves } = firstApply;
  return moves ? [`Moves ${moves} ${moves === 1 ? "tab or group" : "tabs or groups"}.`] : [];
}
function formatRestoreButton(filename, backupsDisabled) {
  if (filename == null)
    return { disabled: true, title: buttonTitles.restoreNoFile };
  return {
    disabled: false,
    title: backupsDisabled ? buttonTitles.restoreUnsaved : buttonTitles.restore
  };
}
function formatBackupsKey(backupIDs, restore) {
  return JSON.stringify([backupIDs, restore]);
}
function formatBackupChange(change) {
  switch (change.type) {
    case "Oldest":
      return [plain("—")];
    case "Errors":
      return [plain("Errors")];
    case "None":
      return [plain("No Changes")];
    case "TextOnly":
      return [plain("Text Only")];
    case "Rearranged":
      return [plain("Rearranged")];
    case "Counts":
      return [
        ["Windows", change.opened.wins, change.closed.wins],
        ["Tabs", change.opened.tabs, change.closed.tabs]
      ].filter(([, added, removed]) => added || removed).flatMap(([kind, added, removed], i) => [
        ...i ? [plain(", ")] : [],
        { text: `+${added}`, sign: "Added" },
        plain("/"),
        { text: `-${removed}`, sign: "Removed" },
        plain(` ${kind}`)
      ]);
  }
}
function plain(text) {
  return { text, sign: undefined };
}

// src/core/merge.ts
var blankLine = { indent: "", text: "" };
function merge(prev, snap, commentsByTabID, gapsByWinID) {
  const matching = prev ? match(prev, snap) : undefined;
  const prevWins = new Map;
  const prevTabs = new Map;
  const prevGroups = new Map;
  if (prev && matching) {
    for (const [win, winSnap] of matching.wins)
      prevWins.set(winSnap, win);
    for (const win of prev.wins)
      for (const node of win.nodes)
        for (const tab of node.type === "Tab" ? [node] : node.tabs) {
          const tabSnap = matching.tabs.get(tab);
          if (tabSnap)
            prevTabs.set(tabSnap.id, {
              tab,
              indentLvl: node.type === "Tab" ? 0 : 1
            });
        }
    for (const [group, groupSnap] of matching.groups)
      prevGroups.set(groupSnap.id, group);
  }
  const unit = prev?.indent ?? "  ";
  const titles = new Map(snap.groups.map((group) => [group.id, group.title]));
  const ordered = [
    ...(prev?.wins ?? []).flatMap((win) => {
      const winSnap = matching?.wins.get(win);
      return winSnap ? [winSnap] : [];
    }),
    ...snap.wins.filter((winSnap) => !prevWins.has(winSnap))
  ].filter((winSnap) => winSnap.tabs.length);
  const wins = ordered.map((winSnap, i) => {
    const prevWin = prevWins.get(winSnap);
    const nodes = [];
    const newTab = (tabSnap, indentLvl) => writeTab(tabSnap, indentLvl, unit, prevTabs.get(tabSnap.id), commentsByTabID.get(tabSnap.id));
    const pinned = winSnap.tabs.filter((tab) => tab.pinned);
    if (pinned.length) {
      const prevPin = prevWin?.nodes[0];
      const heading = prevPin?.type === "Group" && prevPin.pinned ? prevPin.heading : undefined;
      nodes.push({
        type: "Group",
        heading: heading ?? { indent: "", text: "pin" },
        name: heading ? trimEnd(heading.text) : "pin",
        pinned: true,
        tabs: pinned.map((tab) => newTab(tab, 1))
      });
    }
    const unpinned = winSnap.tabs.filter((tab) => !tab.pinned);
    for (let j = 0;j < unpinned.length; ) {
      const groupID = unpinned[j].groupID;
      if (groupID === noGroupID) {
        nodes.push(newTab(unpinned[j], 0));
        j++;
        continue;
      }
      const tabs = [];
      for (;unpinned[j]?.groupID === groupID; j++)
        tabs.push(newTab(unpinned[j], 1));
      const name = titles.get(groupID) ?? "";
      const opensFile = i === 0 && !nodes.length;
      nodes.push({
        type: "Group",
        heading: writeGroupHeading(name, prevGroups.get(groupID), !nodes.length, opensFile),
        name,
        pinned: false,
        tabs
      });
    }
    const gap = gapsByWinID.get(winSnap.id) ?? prevWin?.gap ?? [];
    return { gap: i && !gap.length ? [blankLine] : [...gap], nodes };
  });
  return {
    type: "Doc",
    wins: markLoneNewTab(wins, unit),
    eol: prev?.eol ?? `
`,
    indent: unit,
    eof: prev?.eof ?? true
  };
}
function readSession(doc, snap, appliedURLsByTabID) {
  const matching = match(doc, withURLs(snap, appliedURLsByTabID));
  const commentsByTabID = new Map;
  for (const [tab, tabSnap] of matching.tabs)
    commentsByTabID.set(tabSnap.id, tab.comments);
  const urlsByTabID = new Map;
  const matchedIDs = new Set([...matching.tabs.values()].map((tab) => tab.id));
  for (const tab of snap.wins.flatMap((win) => win.tabs))
    if (matchedIDs.has(tab.id))
      urlsByTabID.set(tab.id, tab.url);
  const gapsByWinID = new Map;
  for (const [win, winSnap] of matching.wins)
    gapsByWinID.set(winSnap.id, win.gap);
  return { commentsByTabID, gapsByWinID, urlsByTabID };
}
function forgetStaleTabs(session, snap) {
  const live = new Map(snap.wins.flatMap((win) => win.tabs.map((tab) => [tab.id, tab.url])));
  const isLive = (tabID) => {
    const url = live.get(tabID);
    const saved = session.urlsByTabID.get(tabID);
    return url != null && saved != null && sameTabURL(saved, url);
  };
  return {
    commentsByTabID: new Map([...session.commentsByTabID].filter(([tabID]) => isLive(tabID))),
    urlsByTabID: new Map([...session.urlsByTabID].filter(([tabID]) => isLive(tabID)))
  };
}
function sameTabURL(l, r) {
  return l === r || isNewTab(l) && isNewTab(r);
}
function escapeGroupName(name) {
  let text = escapeEOLs(name.replaceAll("\\", "\\\\")).replace(/^\s|\s$/g, "\\$&");
  const word = /^[^ \t]*/.exec(text)[0];
  if (isURL(word) && !isScheme(word))
    text = word.replaceAll(":", "\\:") + text.slice(word.length);
  return text.toLowerCase() === "pin" ? `\\${text}` : text;
}
function markLoneNewTab(wins, unit) {
  const [win] = wins;
  const [node] = win?.nodes ?? [];
  const [tab] = node?.type === "Group" ? node.tabs : [];
  if (wins.length !== 1 || win.nodes.length !== 1 || node?.type !== "Group" || node.tabs.length !== 1 || !tab || !isNewTab(tab.url) || tab.comments.length)
    return wins;
  const marked = {
    ...tab,
    line: { indent: unit, text: newTabURL },
    title: ""
  };
  return [{ ...win, nodes: [{ ...node, tabs: [marked] }] }];
}
function tabLineText(url, title) {
  const text = fileTitle(url, title);
  return text ? `${url} ${text}` : url;
}
function fileTitle(url, title) {
  return isScheme(url) ? "" : escapeTitle(title);
}
function escapeTitle(title) {
  return escapeEOLs(title.trim());
}
function escapeEOLs(text) {
  return text.replaceAll(`
`, "\\n").replaceAll("\r", "\\r");
}
function writeTab(tabSnap, indentLvl, unit, prev, comments) {
  const same = prev && sameTabURL(prev.tab.url, tabSnap.url);
  const newTitle = fileTitle(tabSnap.url, tabSnap.title);
  const title = newTitle || (same ? prev.tab.title : "");
  const indent = unit.repeat(indentLvl);
  const kept = same && prev.tab.title === title;
  const line = kept ? {
    indent: prev.indentLvl === indentLvl ? prev.tab.line.indent : indent,
    text: prev.tab.line.text
  } : { indent, text: tabLineText(tabSnap.url, tabSnap.title) };
  return {
    type: "Tab",
    line,
    url: tabSnap.url,
    title,
    comments: (comments ?? prev?.tab.comments ?? []).map((comment) => writeComment(isScheme(tabSnap.url) ? escapeComment(comment) : comment, indentLvl + 1, unit))
  };
}
function escapeComment(comment) {
  if (!startsWithURL(comment.text))
    return comment;
  const escape = (text) => text.replace(/^[ \t]*/, "$&\\");
  return {
    line: { ...comment.line, text: escape(comment.line.text) },
    text: escape(comment.text)
  };
}
function writeComment(comment, indentLvl, unit) {
  const raw = comment.line.indent + comment.line.text;
  const levels = readIndent(raw, indentLvl);
  if (levels.indentLvl === indentLvl && raw.slice(levels.indent.length) === comment.text)
    return comment;
  return {
    line: { indent: unit.repeat(indentLvl), text: comment.text },
    text: comment.text
  };
}
function writeGroupHeading(name, prev, first, opensFile) {
  if (!name) {
    if (opensFile)
      return;
    return prev?.heading && !prev.heading.text ? prev.heading : blankLine;
  }
  const heading = prev?.heading;
  if (prev?.name === name && heading?.text && !(first && trimEnd(heading.text).toLowerCase() === "pin"))
    return { indent: "", text: heading.text };
  return { indent: "", text: escapeGroupName(name) };
}

// src/core/text-diff.ts
function diffLines(oldText, newText) {
  const olds = splitLines(oldText);
  const news = splitLines(newText);
  return toDiff(olds, news, commonLines(olds, news));
}
function commonLines(olds, news) {
  let start = 0;
  while (start < olds.length && start < news.length && olds[start] === news[start])
    start++;
  let end = 0;
  while (end < olds.length - start && end < news.length - start && olds[olds.length - 1 - end] === news[news.length - 1 - end])
    end++;
  const pairs = [];
  for (let i = 0;i < start; i++)
    pairs.push([i, i]);
  matchLines(olds, news, start, olds.length - end, start, news.length - end, pairs);
  for (let i = end;i > 0; i--)
    pairs.push([olds.length - i, news.length - i]);
  return pairs;
}
function collapseDiff(lines, ctxLines) {
  const keep = new Set;
  for (const [i, line] of lines.entries()) {
    if (line.mark === " ")
      continue;
    for (let near = i - ctxLines;near <= i + ctxLines; near++)
      keep.add(near);
  }
  const result = [];
  for (let i = 0;i < lines.length; ) {
    if (keep.has(i)) {
      result.push(lines[i]);
      i++;
      continue;
    }
    let next = i;
    while (next < lines.length && !keep.has(next))
      next++;
    if (next - i === 1)
      result.push(lines[i]);
    else
      result.push({ mark: " ", kind: "Gap", text: "…" });
    i = next;
  }
  return result;
}
var lineEndingsNote = {
  mark: " ",
  kind: "Gap",
  text: "Text Only"
};
function splitLines(text) {
  if (!text)
    return [];
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === "")
    lines.pop();
  return lines;
}
function toDiff(olds, news, matches) {
  const lines = [];
  let i = 0;
  let j = 0;
  for (const [oldAt, newAt] of [
    ...matches,
    [olds.length, news.length]
  ]) {
    while (i < oldAt)
      lines.push({ mark: "-", kind: "Line", text: olds[i++] });
    while (j < newAt)
      lines.push({ mark: "+", kind: "Line", text: news[j++] });
    if (i < olds.length && j < news.length) {
      lines.push({ mark: " ", kind: "Line", text: olds[i] });
      i++;
      j++;
    }
  }
  return lines;
}
function matchLines(olds, news, oldLo, oldHi, newLo, newHi, out) {
  if (oldLo === oldHi || newLo === newHi)
    return;
  if (oldHi - oldLo === 1) {
    for (let j = newLo;j < newHi; j++)
      if (olds[oldLo] === news[j])
        return void out.push([oldLo, j]);
    return;
  }
  const mid = oldLo + oldHi >> 1;
  const fore = lcsLengths(olds, news, oldLo, mid, newLo, newHi, 1);
  const back = lcsLengths(olds, news, mid, oldHi, newLo, newHi, -1);
  let split = newLo;
  let best = -1;
  for (let k = 0;k <= newHi - newLo; k++) {
    const sum = fore[k] + back[newHi - newLo - k];
    if (sum > best) {
      best = sum;
      split = newLo + k;
    }
  }
  matchLines(olds, news, oldLo, mid, newLo, split, out);
  matchLines(olds, news, mid, oldHi, split, newHi, out);
}
function lcsLengths(olds, news, oldLo, oldHi, newLo, newHi, step) {
  const width = newHi - newLo;
  let prev = new Uint32Array(width + 1);
  let next = new Uint32Array(width + 1);
  for (let n = 0;n < oldHi - oldLo; n++) {
    const old = olds[step === 1 ? oldLo + n : oldHi - 1 - n];
    for (let k = 1;k <= width; k++)
      next[k] = old === news[step === 1 ? newLo + k - 1 : newHi - k] ? prev[k - 1] + 1 : Math.max(prev[k], next[k - 1]);
    [prev, next] = [next, prev];
  }
  return prev;
}

// src/core/listing.ts
var ctxLines = 1;
var unit = "  ";
function listChanges(snap, doc) {
  const matching = match(doc, snap);
  const pairs = pair(snap, doc, matching);
  const docWinBySnap = new Map([...matching.wins].map(([win, snapWin]) => [snapWin, win]));
  const blocks = doc.wins.map((win) => listWin(pairs, win, matching.wins.get(win)));
  let at = 0;
  const placed = [];
  for (const snapWin of snap.wins) {
    const win = docWinBySnap.get(snapWin);
    if (win)
      at = doc.wins.indexOf(win) + 1;
    else
      placed.push({
        after: at,
        lines: closingWin(pairs, snapWin)
      });
  }
  const lines = [];
  for (let i = 0;i <= blocks.length; i++) {
    for (const block of placed)
      if (block.after === i)
        lines.push(...collapse(block.lines));
    const block = blocks[i];
    if (block?.some((ln) => ln.mark !== " "))
      lines.push(...collapse(block));
  }
  return lines;
}
function pair(snap, doc, matching) {
  const groups = new Map([...matching.groups].filter(([group, groupSnap]) => group.tabs.some((tab) => matching.tabs.get(tab)?.groupID === groupSnap.id)));
  const spots = new Map;
  for (const win of doc.wins)
    for (const node of win.nodes) {
      const block = node.type === "Tab" ? undefined : node.pinned ? "Pin" : groups.get(node)?.id ?? "New";
      for (const tab of node.type === "Tab" ? [node] : node.tabs) {
        const snapTab = matching.tabs.get(tab);
        if (snapTab)
          spots.set(snapTab, { win, block });
      }
    }
  return {
    tabs: matching.tabs,
    spots,
    groups,
    winIDs: new Map(snap.wins.flatMap((snapWin) => snapWin.tabs.map((tab) => [tab, snapWin.id]))),
    groupsByID: new Map(snap.groups.map((group) => [group.id, group]))
  };
}
function listWin(pairs, win, snapWin) {
  const runs = placeRuns(pairs, win, snapWin);
  const first = tabsOf(win)[0];
  const lines = [
    snapWin ? { mark: " ", indent: "", kind: "Window", text: winText(snapWin) } : {
      mark: "+",
      indent: "",
      kind: "Window",
      text: `Window - ${first ? first.title || first.url : ""}`
    }
  ];
  const shown = new Set;
  let last;
  const pushed = new Set;
  const pushRun = (run, placed) => {
    if (pushed.has(run))
      return;
    pushed.add(run);
    if (run.block != null && placed === "Apart" && run.block !== last)
      lines.push(blockLine(pairs, run.block, snapWin));
    for (const tab of run.tabs)
      lines.push(closingTab(pairs, tab));
    if (placed === "Beside" || run.block == null)
      return;
    shown.add(run.block);
    last = run.block;
  };
  for (const run of runs.first)
    pushRun(run, "Apart");
  for (const node of win.nodes) {
    const tabs = node.type === "Tab" ? [node] : node.tabs;
    for (const tab of tabs) {
      const block = goneBlock(pairs, pairs.tabs.get(tab), snapWin);
      if (block == null || shown.has(block))
        continue;
      lines.push(blockLine(pairs, block, snapWin));
      shown.add(block);
      if (node.type === "Tab")
        continue;
      last = block;
      for (const run of [...runs.apart.values()].flat())
        if (run.block === block)
          pushRun(run, "Apart");
    }
    if (node.type === "Group")
      lines.push(...groupLines(pairs, node));
    for (const tab of tabs) {
      const snapTab = pairs.tabs.get(tab);
      for (const run of (snapTab && runs.before.get(snapTab)) ?? [])
        pushRun(run, "Beside");
      lines.push(fileTab(pairs, tab, snapWin, node.type === "Tab" ? 1 : 2));
      last = node.type === "Tab" ? goneBlock(pairs, snapTab, snapWin) : undefined;
      for (const run of (snapTab && runs.after.get(snapTab)) ?? [])
        pushRun(run, "Beside");
    }
    for (const run of runs.apart.get(node) ?? [])
      pushRun(run, "Apart");
  }
  return lines;
}
function placeRuns(pairs, win, snapWin) {
  const places = {
    first: [],
    before: new Map,
    after: new Map,
    apart: new Map
  };
  if (!snapWin)
    return places;
  const here = snapWin.tabs.filter((tab) => pairs.spots.get(tab)?.win === win);
  const nodes = new Map(win.nodes.flatMap((node) => (node.type === "Tab" ? [node] : node.tabs).map((tab) => [pairs.tabs.get(tab), node])));
  for (const run of readRuns(pairs, snapWin, here)) {
    const mates = here.filter((tab) => run.block != null && blockOf(tab) === run.block && pairs.spots.get(tab).block === run.block);
    const isBefore = (tab) => snapWin.tabs.indexOf(tab) < run.index;
    const prevMate = mates.findLast(isBefore);
    const prev = here.findLast(isBefore);
    if (prevMate)
      push(places.after, prevMate, run);
    else if (mates[0])
      push(places.before, mates[0], run);
    else if (prev)
      push(places.apart, nodes.get(prev), run);
    else
      places.first.push(run);
  }
  return places;
}
function readRuns(pairs, snapWin, here) {
  const runs = [];
  const listed = new Set([...here, ...snapWin.tabs.filter((tab) => !pairs.spots.has(tab))].map(blockOf));
  let run;
  for (const [index, tab] of snapWin.tabs.entries()) {
    const block = blockOf(tab);
    if (pairs.spots.has(tab)) {
      run = undefined;
      if (listed.has(block) || goneBlock(pairs, tab, snapWin) == null)
        continue;
      listed.add(block);
      runs.push({ index, block, tabs: [] });
      continue;
    }
    if (!run || run.block !== block) {
      run = { index, block, tabs: [] };
      runs.push(run);
    }
    run.tabs.push(tab);
  }
  return runs;
}
function blockOf(tab) {
  if (tab.pinned)
    return "Pin";
  return tab.groupID === noGroupID ? undefined : tab.groupID;
}
function goneBlock(pairs, tab, snapWin) {
  if (!tab || !snapWin?.tabs.includes(tab))
    return;
  const block = blockOf(tab);
  return block != null && !isKept(pairs, block, snapWin) ? block : undefined;
}
function isKept(pairs, block, snapWin) {
  return snapWin.tabs.some((tab) => blockOf(tab) === block && pairs.spots.get(tab)?.block === block);
}
function blockLine(pairs, block, snapWin) {
  return {
    mark: isKept(pairs, block, snapWin) ? " " : "-",
    indent: unit,
    kind: "Group",
    text: typeof block === "number" ? groupText(pairs.groupsByID.get(block)?.title ?? "") : "pin"
  };
}
function groupLines(pairs, group) {
  const { heading, name, pinned, tabs } = group;
  const groupSnap = pairs.groups.get(group);
  const renamed = groupSnap && groupSnap.title !== name;
  const kept = pinned ? tabs.some((tab) => pairs.tabs.get(tab)?.pinned) : groupSnap && !renamed;
  const line = { indent: unit, kind: "Group" };
  return [
    ...renamed ? [{ ...line, mark: "-", text: groupText(groupSnap.title) }] : [],
    {
      ...line,
      mark: kept ? " " : "+",
      text: heading && trimName(heading.text) || (pinned ? "pin" : groupText(name))
    }
  ];
}
function groupText(name) {
  return name ? escapeGroupName(name) : "(unnamed group)";
}
function closingWin(pairs, snapWin) {
  const lines = [
    {
      mark: "-",
      indent: "",
      kind: "Window",
      text: winText(snapWin),
      winID: snapWin.id
    }
  ];
  let last;
  for (const run of readRuns(pairs, snapWin, [])) {
    if (run.block != null && run.block !== last)
      lines.push(blockLine(pairs, run.block, snapWin));
    last = run.block;
    for (const tab of run.tabs)
      lines.push(closingTab(pairs, tab));
  }
  return lines;
}
function winText(snapWin) {
  const active = snapWin.tabs.find((tab) => tab.id === snapWin.activeTabID) ?? snapWin.tabs[0];
  return `Window - ${active ? escapeTitle(active.title) || active.url : ""}`;
}
function closingTab(pairs, tab) {
  return {
    mark: "-",
    indent: unit.repeat(blockOf(tab) == null ? 1 : 2),
    kind: "Tab",
    text: tabLineText(tab.url, tab.title),
    winID: pairs.winIDs.get(tab),
    tabID: tab.id
  };
}
function fileTab(pairs, tab, snapWin, indentLvl) {
  const line = {
    indent: unit.repeat(indentLvl),
    kind: "Tab",
    text: tab.line.text.trim()
  };
  const snapTab = pairs.tabs.get(tab);
  if (!snapTab)
    return { ...line, mark: "+" };
  const ids = { winID: pairs.winIDs.get(snapTab), tabID: snapTab.id };
  const { block } = pairs.spots.get(snapTab);
  if (ids.winID !== snapWin?.id)
    return { ...line, ...ids, mark: "→" };
  const from = blockOf(snapTab);
  if (block === from)
    return { ...line, mark: " " };
  if (block == null)
    return { ...line, ...ids, mark: "←" };
  return { ...line, ...ids, mark: from == null ? "→" : "↔" };
}
function push(map, key, val) {
  map.set(key, [...map.get(key) ?? [], val]);
}
function collapse(span) {
  const keep = new Set([0]);
  for (const [i, line] of span.entries()) {
    if (line.mark === " ")
      continue;
    for (let near = i - ctxLines;near <= i + ctxLines; near++)
      if (near >= 0 && near < span.length)
        keep.add(near);
  }
  for (const i of [...keep]) {
    if (span[i].kind !== "Tab" || span[i].indent.length < 4)
      continue;
    for (let up = i - 1;up > 0; up--)
      if (span[up].kind === "Group") {
        keep.add(up);
        break;
      }
  }
  const lines = [];
  for (const [i, line] of span.entries()) {
    if (keep.has(i) || keep.has(i - 1) && (i + 1 === span.length || keep.has(i + 1)))
      lines.push(line);
    else if (keep.has(i - 1))
      lines.push({ mark: " ", indent: line.indent, kind: "Gap", text: "…" });
  }
  return lines;
}
function listTextChanges(oldText, newText) {
  const lines = diffLines(oldText, newText);
  const shown = lines.every((ln) => ln.mark === " ") ? oldText === newText ? [] : [lineEndingsNote] : collapseDiff(lines, ctxLines);
  return shown.map((ln) => ({
    mark: ln.mark,
    indent: "",
    kind: ln.kind === "Gap" ? "Gap" : "Text",
    text: ln.text
  }));
}

// src/ui/opts/backup-diff.ts
function backupDiffLines(backups, i) {
  const prev = backups[i + 1];
  if (!prev)
    return;
  const lines = diffLines(prev.text, backups[i].text);
  if (lines.every((line) => line.mark === " "))
    return prev.text === backups[i].text ? [] : [lineEndingsNote];
  return collapseDiff(lines, ctxLines);
}

// src/ui/opts/cancel.ts
async function unlessCancelled(work) {
  try {
    await work();
  } catch (err) {
    if (isCancel(err))
      return;
    throw err;
  }
}
function isCancel(err) {
  return typeof err === "object" && err != null && "name" in err && err.name === "AbortError";
}

// src/ui/opts/held-handle.ts
class HeldHandle {
  #handle;
  #read;
  constructor(read) {
    this.#read = read;
  }
  async read() {
    this.#handle = await this.#read();
    return this.#handle;
  }
}

// src/ui/opts/picker.ts
var pickerOpts = {
  types: [
    { description: "Linear Tabs", accept: { "application/x-tabs": [".tabs"] } }
  ],
  excludeAcceptAllOption: false,
  id: "linear-tabs"
};
async function pickStored(frame, showPicker, setPicked, readPicked) {
  await setPicked(await showPicker(frame.contentWindow));
  frame.replaceWith(frame.cloneNode());
  const handle = await readPicked();
  await setPicked(undefined);
  if (!handle)
    throw Error("the picked file was not stored");
  return handle;
}
async function linkPicked(handle, setHandle, announce) {
  if (await handle.requestPermission({ mode: "readwrite" }) !== "granted")
    return false;
  await setHandle(handle);
  await announce();
  return true;
}
async function openFile(showPicker, readLinked, setHandle, send) {
  const handle = await showPicker();
  const linked = await readLinked();
  const msg = {
    type: linked && await handle.isSameEntry(linked) ? "Regranted" : "Picked"
  };
  return await linkPicked(handle, setHandle, async () => await send(msg));
}

// src/ui/opts/opts.ts
var store = Store.open();
var held = new HeldHandle(async () => await store.getLocal("handle"));
var fileView = byID("view");
byID("open").addEventListener("click", fire(async () => {
  await unlessCancelled(async () => {
    await openFile(async () => await showPicker(async (win) => (await win.showOpenFilePicker(pickerOpts))[0]), async () => await held.read(), async (picked) => await store.setLocal("handle", picked), async (msg) => {
      await render();
      await sendMsg(msg);
    });
    await render();
  });
}));
byID("create").addEventListener("click", fire(async () => {
  await unlessCancelled(async () => {
    await pick(await showPicker(async (win) => await win.showSaveFilePicker({
      ...pickerOpts,
      suggestedName: "linear.tabs"
    })));
  });
}));
byID("dont-ask-big-applies").addEventListener("change", fire(async (ev) => {
  await store.setLocal("dontAskBigApplies", ev.currentTarget.checked);
}));
var backupsKey;
fileView.addEventListener("click", fire(async () => {
  setViewOpen(!isViewOpen());
  await readFileText2();
}));
byID("disable-backups").addEventListener("change", fire(async (ev) => {
  await store.setLocal("disableBackups", ev.currentTarget.checked);
  await render();
}));
byID("unlink").addEventListener("click", fire(async () => {
  await sendMsg({ type: "Unlink" });
  await render();
}));
for (const type of ["Read", "Write"])
  byID(type.toLowerCase()).addEventListener("click", fire(async () => await sendMsg({ type })));
byID("manual-sync-only").addEventListener("change", fire(async (ev) => {
  const box = ev.currentTarget;
  if (box.checked)
    await store.setLocal("manualSyncOnly", true);
  else {
    box.checked = true;
    await sendMsg({ type: "EndManualSync" });
  }
  await render();
}));
byID("clear-backups").addEventListener("click", fire(async () => await sendMsg({ type: "ClearBackups" })));
byID("extension-details").addEventListener("click", fire(async () => {
  await browser.windows.create({
    url: `chrome://extensions/?id=${browser.runtime.id}`,
    type: "popup"
  });
}));
byID("show-question").addEventListener("click", fire(async () => {
  await sendMsg({ type: "ShowQuestion" });
  await renderWaiting();
}));
browser.runtime.onMessage.addListener((msg) => {
  if (!isMsg(msg) || msg.type !== "Status")
    return;
  renderWaiting();
  render();
});
try {
  await Promise.all([renderWaiting(), render()]);
} finally {
  document.body.removeAttribute("data-loading");
  if (byID("waiting").open)
    byID("show-question").focus();
}
function isViewOpen() {
  return fileView.getAttribute("aria-expanded") === "true";
}
function setViewOpen(open) {
  fileView.setAttribute("aria-expanded", String(open));
  const pre = byID("file-text");
  pre.hidden = !open;
  if (!open)
    pre.textContent = "";
}
async function readFileText2() {
  if (!isViewOpen())
    return;
  const handle = await held.read();
  if (!handle)
    return;
  let text;
  try {
    text = await (await handle.getFile()).text();
  } catch (err) {
    text = `Can't read the file: ${err instanceof Error ? err.message : String(err)}`;
  }
  const pre = byID("file-text");
  if (!isViewOpen() || pre.textContent === text)
    return;
  const { scrollTop, scrollLeft } = pre;
  const pageScroll = window.scrollY;
  pre.textContent = text;
  pre.scrollTop = scrollTop;
  pre.scrollLeft = scrollLeft;
  window.scrollTo({ top: pageScroll });
}
async function showPicker(show) {
  return await pickStored(byID("picker"), show, async (picked) => await store.setSession("picked", picked), async () => await store.getSession("picked"));
}
async function pick(handle) {
  const msg = { type: "Picked" };
  await linkPicked(handle, async (picked) => await store.setLocal("handle", picked), async () => await sendMsg(msg));
  await render();
}
async function renderWaiting() {
  const waiting = await store.getSession("pendingConfirm") != null;
  const dialog = byID("waiting");
  if (waiting === dialog.open)
    return;
  if (waiting)
    dialog.showModal();
  else
    dialog.close();
}
async function render() {
  const [
    handle,
    stat,
    dontAskBigApplies,
    backups,
    pendingConfirm,
    backupsDisabled,
    manualSyncSetting,
    opensFileURLs,
    paused
  ] = await Promise.all([
    held.read(),
    store.getLocal("status"),
    store.getLocal("dontAskBigApplies"),
    store.queryBackups(),
    store.getSession("pendingConfirm"),
    store.getLocal("disableBackups"),
    store.getLocal("manualSyncOnly"),
    browser.extension.isAllowedFileSchemeAccess(),
    store.getLocal("paused")
  ]);
  const manualSync = manualSyncSetting === true;
  const filename = await readUsableName(handle);
  const fileStatus = formatFileStatus({
    filename: handle?.name,
    lostAccess: handle != null && filename == null,
    problems: stat?.problems ?? [],
    paused: paused === true,
    confirming: pendingConfirm != null,
    manualSync,
    lastSyncAt: stat?.lastSyncAt
  });
  byID("file").replaceChildren(...statusNodes(fileStatus, document));
  const fileButtons = formatFileButtons(filename, manualSync, handle != null);
  for (const id of fileButtonIDs) {
    const button = byID(id);
    const state = fileButtons[id];
    button.disabled = state.disabled;
    byID(`${id}-tip`).textContent = state.tip;
  }
  if (fileView.disabled)
    setViewOpen(false);
  byID("dont-ask-big-applies").checked = dontAskBigApplies === true;
  byID("disable-backups").checked = backupsDisabled === true;
  byID("manual-sync-only").checked = manualSync;
  renderErrors(stat);
  const mark = byID("file-urls");
  mark.textContent = opensFileURLs ? "✓" : "✗";
  mark.ariaLabel = opensFileURLs ? "On" : "Off";
  const disabled = backupsDisabled === true;
  byID("backups-about").hidden = disabled;
  byID("backups-disabled").hidden = !disabled;
  byID("no-backups").hidden = backups.length > 0;
  byID("backups-table").hidden = !backups.length;
  const clear = byID("clear-backups");
  const clearState = formatClearBackupsButton(backups.length);
  clear.disabled = clearState.disabled;
  clear.title = clearState.title;
  const restoreState = formatRestoreButton(filename, disabled);
  const key = formatBackupsKey(backups.map((backup) => backup.id), restoreState);
  if (key !== backupsKey) {
    backupsKey = key;
    renderBackups(backups, restoreState);
  }
  if (!fileView.disabled)
    await readFileText2();
}
function renderBackups(backups, restoreState) {
  const rows = byID("backups");
  rows.replaceChildren();
  for (const [i, backup] of backups.entries()) {
    const row = rows.insertRow();
    row.className = "backup";
    const time = row.insertCell();
    time.className = "compact";
    time.textContent = formatTime(backup.savedAt);
    row.insertCell().textContent = backup.filename;
    const size = row.insertCell();
    size.className = "compact";
    size.textContent = formatSize(new TextEncoder().encode(backup.text).length);
    row.insertCell().append(...formatBackupChange(readBackupChange(backups[i + 1]?.text, backup.text)).map((part) => {
      if (!part.sign)
        return part.text;
      const span = document.createElement("span");
      span.textContent = part.text;
      span.className = part.sign.toLowerCase();
      return span;
    }));
    const actions = row.insertCell();
    actions.className = "compact";
    const detailID = `backup-detail-${backup.id}`;
    const changes = backupDiffLines(backups, i);
    const view = detailButton("View", buttonTitles.backupView, detailID);
    const diff = detailButton("Diff", changes ? buttonTitles.backupDiff : buttonTitles.backupNoDiff, detailID);
    diff.disabled = !changes;
    actions.append(view, diff);
    for (const button of [view, diff])
      button.addEventListener("click", () => {
        const open = button.getAttribute("aria-expanded") !== "true";
        for (const other of [view, diff])
          other.setAttribute("aria-expanded", "false");
        view.title = buttonTitles.backupView;
        diff.title = changes ? buttonTitles.backupDiff : buttonTitles.backupNoDiff;
        document.getElementById(detailID)?.remove();
        if (!open)
          return;
        button.setAttribute("aria-expanded", "true");
        if (button === view)
          view.title = buttonTitles.backupHide;
        else
          diff.title = buttonTitles.backupHideDiff;
        row.after(detailRow(detailID, button === view ? backupText(backup.text) : backupDiff(changes)));
      });
    const restore = actions.appendChild(document.createElement("button"));
    restore.textContent = "Restore…";
    restore.title = restoreState.title;
    restore.disabled = restoreState.disabled;
    restore.addEventListener("click", fire(async () => {
      await sendMsg({ type: "Restore", backupID: backup.id });
      await render();
    }));
  }
}
function detailButton(label, title, detailID) {
  const button = document.createElement("button");
  button.textContent = label;
  button.title = title;
  button.className = "backup-toggle";
  button.setAttribute("aria-controls", detailID);
  button.setAttribute("aria-expanded", "false");
  return button;
}
function detailRow(id, content) {
  const row = document.createElement("tr");
  row.id = id;
  row.className = "backup-detail";
  const cell = row.insertCell();
  cell.colSpan = 5;
  cell.append(content);
  return row;
}
function backupText(text) {
  const pre = document.createElement("pre");
  pre.textContent = text;
  return pre;
}
function backupDiff(lines) {
  if (!lines.length) {
    const same = document.createElement("p");
    same.textContent = "No changes.";
    return same;
  }
  const list = document.createElement("div");
  list.className = "list";
  list.append(...lines.map((line) => {
    const el = document.createElement("div");
    const change = { "-": "close", "+": "open", " ": "context" }[line.mark];
    el.className = `line ${line.kind.toLowerCase()} ${change}`;
    const mark = el.appendChild(document.createElement("span"));
    mark.className = "mark";
    mark.textContent = line.mark;
    el.append(` ${line.text}`);
    return el;
  }));
  return list;
}
function renderErrors(stat) {
  const problems = stat?.problems ?? [];
  byID("no-errors").hidden = problems.length > 0;
  const list = byID("errors");
  list.replaceChildren(...problems.map((problem) => {
    const item = document.createElement("li");
    item.className = "error";
    item.textContent = formatProblem(problem);
    return item;
  }));
}
function formatProblem(problem) {
  switch (problem.type) {
    case "Parse":
      return `Line ${problem.line} (${problem.code}): ${problem.msg}. The line: ` + `${problem.text}`;
    case "Failure":
    case "FileURL":
      return problem.msg;
  }
}
function byID(id) {
  const el = document.getElementById(id);
  if (!el)
    throw Error(`no #${id} element`);
  return el;
}

//# debugId=488D2C0B2763C1C764756E2164756E21
//# sourceMappingURL=opts.js.map
