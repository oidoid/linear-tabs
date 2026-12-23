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

// src/worker/confirm-scope.ts
function confirmScope(confirmation) {
  const { lines, ...rest } = confirmation;
  return JSON.stringify({
    ...rest,
    lines: lines.filter((ln) => ln.mark !== " ").map((ln) => ({
      mark: ln.mark,
      kind: ln.kind,
      text: ln.kind === "Gap" || ln.kind === "Text" || ln.mark === "+" && ln.kind !== "Window" ? ln.text : undefined,
      winID: "winID" in ln ? ln.winID : undefined,
      tabID: "tabID" in ln ? ln.tabID : undefined
    }))
  });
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

// src/ui/prompt/focus.ts
async function showLine(line, focuser) {
  const shown = "tabID" in line ? await focuser.focusTab(line.tabID, line.winID) : "winID" in line ? await focuser.focusWin(line.winID) : true;
  return shown ? undefined : `Already closed: ${line.text}`;
}
function activatesButton(key) {
  return key === "Enter" || key === " ";
}
var chromeFocuser = {
  async focusTab(tabID, winID) {
    try {
      await browser.tabs.update(tabID, { active: true });
      await browser.windows.update(winID, { focused: true });
      return true;
    } catch {
      return false;
    }
  },
  async focusWin(winID) {
    try {
      await browser.windows.update(winID, { focused: true });
      return true;
    } catch {
      return false;
    }
  }
};

// src/ui/prompt/prompt.ts
var store = Store.open();
var shown = await store.getSession("pendingConfirm");
var answered;
var buttons = [
  ["yes", true],
  ["cancel", false]
];
if (!shown)
  await closeWin();
else {
  try {
    await render(shown);
    for (const [id, ok] of buttons) {
      const el = byID(id);
      el.addEventListener("click", fire(async () => {
        answered = confirmScope(shown);
        enableButtons(false);
        await sendMsg({ type: "ConfirmAnswer", key: answered, ok });
      }));
    }
    enableButtons(true);
    browser.runtime.onMessage.addListener((msg) => {
      if (isMsg(msg) && msg.type === "Status")
        fire(update)();
    });
  } finally {
    document.body.removeAttribute("data-loading");
  }
}
async function update() {
  const pending = await store.getSession("pendingConfirm");
  if (!pending)
    return await closeWin();
  if (JSON.stringify(pending) !== JSON.stringify(shown)) {
    await render(pending);
    shown = pending;
  }
  enableButtons(confirmScope(pending) !== answered);
}
function enableButtons(enabled) {
  for (const [id] of buttons)
    byID(id).disabled = !enabled;
}
async function render(confirmation) {
  const clearing = confirmation.origin.type === "ClearBackups";
  const lines = clearing ? (await store.queryBackups()).map(renderBackup) : confirmation.lines.length ? confirmation.lines.map(renderLine) : [noChanges(confirmation)];
  const { question, button } = formatConfirm(confirmation);
  document.title = `Linear Tabs: ${statusText(question)}`;
  byID("question").replaceChildren(...statusNodes(question, document));
  byID("intro").replaceChildren(...statusNodes(formatConfirmIntro(confirmation), document));
  const changes = byID("changes");
  changes.querySelector("h2").textContent = clearing ? "Backups" : formatChangesLabel(confirmation.closing, confirmation.opening);
  const list = changes.querySelector(".list");
  const focused = [...list.children].indexOf(document.activeElement);
  list.replaceChildren(...lines);
  if (focused >= 0)
    list.children[focused]?.focus();
  const others = confirmation.firstApply ? formatOtherItems(confirmation.firstApply) : [];
  byID("other").hidden = !others.length;
  byID("other").querySelector("ul").replaceChildren(...others.map((text) => {
    const item = document.createElement("li");
    item.textContent = text;
    return item;
  }));
  const yes = byID("yes");
  yes.textContent = button;
  yes.className = formatConfirmButtonClass(confirmation);
}
function renderLine(line) {
  const clickable = "winID" in line;
  const el = document.createElement("div");
  const change = {
    "-": "close",
    "+": "open",
    "→": "move",
    "↔": "move",
    "←": "move",
    " ": "context"
  }[line.mark];
  el.className = `line ${line.kind.toLowerCase()} ${change}`;
  const mark = el.appendChild(document.createElement("span"));
  mark.className = "mark";
  mark.textContent = line.mark;
  const label = formatMark(line);
  if (label != null) {
    mark.role = "img";
    mark.ariaLabel = label;
  }
  el.append(` ${line.indent}`);
  if (line.kind === "Tab") {
    const space = line.text.indexOf(" ");
    const url = document.createElement("span");
    url.className = "url";
    url.textContent = space < 0 ? line.text : line.text.slice(0, space);
    el.append(url);
    if (space >= 0)
      el.append(line.text.slice(space));
  } else
    el.append(line.text);
  if (clickable) {
    el.role = "button";
    el.tabIndex = 0;
    el.title = line.kind === "Window" ? "Show this window." : "Show this tab.";
    const show = fire(async () => {
      byID("note").textContent = await showLine(line, chromeFocuser) ?? "";
    });
    el.addEventListener("click", show);
    el.addEventListener("keydown", (ev) => {
      if (!activatesButton(ev.key))
        return;
      ev.preventDefault();
      show();
    });
  }
  return el;
}
function renderBackup(backup, i, backups) {
  const el = document.createElement("div");
  el.className = "line tab close";
  const mark = el.appendChild(document.createElement("span"));
  mark.className = "mark";
  mark.textContent = "-";
  el.append(` ${formatTime(backup.savedAt)}  ${backup.filename}  `);
  el.append(...formatBackupChange(readBackupChange(backups[i + 1]?.text, backup.text)).map((part) => {
    if (!part.sign)
      return part.text;
    const span = document.createElement("span");
    span.textContent = part.text;
    span.className = part.sign.toLowerCase();
    return span;
  }));
  return el;
}
function byID(id) {
  const el = document.getElementById(id);
  if (!el)
    throw Error(`no #${id} element`);
  return el;
}
async function closeWin() {
  const win = await browser.windows.getCurrent();
  if (win.id != null)
    await browser.windows.remove(win.id);
}
function noChanges(confirmation) {
  const el = document.createElement("div");
  el.className = "line gap context";
  el.textContent = formatNoChanges(confirmation.origin, confirmation.firstApply);
  return el;
}

//# debugId=E83B5AF1C29B472D64756E2164756E21
//# sourceMappingURL=prompt.js.map
