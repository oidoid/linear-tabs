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

// src/worker/browser-state.ts
class ChromeStrip {
  async opensFileURLs() {
    return await browser.extension.isAllowedFileSchemeAccess();
  }
  async querySnap() {
    const wins = await browser.windows.getAll({
      populate: true,
      windowTypes: ["normal"]
    });
    const normal = wins.filter((win) => !win.incognito);
    if (!normal.length)
      return { wins: [], groups: [] };
    const groups = await browser.tabGroups.query({});
    const winIDs = new Set(normal.map((win) => win.id));
    return {
      wins: normal.map((win) => ({
        id: win.id,
        activeTabID: win.tabs?.find((tab) => tab.active)?.id,
        tabs: (win.tabs ?? []).flatMap((tab) => {
          const url = parseURL(tab.url || tab.pendingUrl || "");
          if (url == null || tab.id == null)
            return [];
          return [
            {
              id: tab.id,
              url,
              title: readTitle(url, tab.title ?? ""),
              pinned: tab.pinned,
              groupID: tab.groupId
            }
          ];
        })
      })),
      groups: groups.filter((group) => winIDs.has(group.windowId)).map((group) => ({
        id: group.id,
        winID: group.windowId,
        title: group.title ?? ""
      }))
    };
  }
  async queryTab(tabID) {
    const tab = await browser.tabs.get(tabID);
    return { winID: tab.windowId, index: tab.index };
  }
  async queryGroup(groupID) {
    const tabs = await browser.tabs.query({ groupId: groupID });
    if (!tabs.length)
      throw Error(`group ${groupID} has no tabs`);
    const indexes = tabs.map((tab) => tab.index);
    return {
      winID: tabs[0].windowId,
      first: Math.min(...indexes),
      last: Math.max(...indexes)
    };
  }
  async createWin(seed) {
    const win = await browser.windows.create("tabID" in seed ? { tabId: seed.tabID } : seed.url == null ? {} : { url: seed.url });
    const tabID = win?.tabs?.[0]?.id;
    if (win?.id == null || tabID == null)
      throw Error("windows.create returned no window or tab");
    return { winID: win.id, tabID };
  }
  async createTab(winID, url) {
    const tab = await browser.tabs.create(url == null ? { windowId: winID, active: false } : { windowId: winID, url, active: false });
    if (tab.id == null)
      throw Error(`tabs.create returned no ID for ${url}`);
    return tab.id;
  }
  async setPinned(tabID, pinned) {
    await browser.tabs.update(tabID, { pinned });
  }
  async ungroup(tabIDs) {
    await browser.tabs.ungroup([...tabIDs]);
  }
  async moveGroup(groupID, winID, index) {
    await browser.tabGroups.move(groupID, { windowId: winID, index });
  }
  async moveTab(tabID, winID, index) {
    await browser.tabs.move(tabID, { windowId: winID, index });
  }
  async group(tabIDs, groupID, winID) {
    const tabIds = [...tabIDs];
    return await browser.tabs.group(groupID == null ? { tabIds, createProperties: { windowId: winID } } : { tabIds, groupId: groupID });
  }
  async setGroupTitle(groupID, title) {
    await browser.tabGroups.update(groupID, { title });
  }
  async closeTabs(tabIDs) {
    await browser.tabs.remove([...tabIDs]);
  }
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

// src/core/ask.ts
var bigEditTabs = 10;
function asksFirst(origin, size, settings) {
  switch (origin) {
    case "Restore":
    case "ClearBackups":
    case "Read":
    case "Write":
      return true;
    case "FirstApply":
    case "EndManualSync":
      return size.ops > 0;
    case "Edit":
      return !settings.dontAskBigApplies && (isBig(size.closing) || isBig(size.opening));
  }
}
function isBig(change) {
  return change.tabs > bigEditTabs || change.wins > 0;
}

// src/core/model.ts
var noGroupID = -1;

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

// src/core/execute.ts
var maxPasses = 3;
var retryDelayMillis = 200;
async function apply(doc, strip, start) {
  const urlsByTabID = new Map(start.wins.flatMap((win) => win.tabs.map((tab) => [tab.id, tab.url])));
  let ops = diff(start, doc);
  const closable = new Set(ops.flatMap((op) => op.type === "CloseTabs" ? op.tabs.filter((tab) => typeof tab === "number") : []));
  const plan = async () => {
    const snap = withURLs(await strip.querySnap(), urlsByTabID);
    return diff(snap, doc).flatMap((op) => {
      if (op.type !== "CloseTabs")
        return [op];
      const tabs = op.tabs.filter((tab) => typeof tab !== "number" || closable.has(tab));
      return tabs.length ? [{ ...op, tabs }] : [];
    });
  };
  let failures = [];
  for (let pass = 0;pass < maxPasses; pass++) {
    if (pass) {
      if (failures.length)
        await new Promise((resolve) => setTimeout(resolve, retryDelayMillis));
      ops = await plan();
    }
    if (!ops.length)
      return { failures: [], urlsByTabID };
    failures = await execute(ops, strip, urlsByTabID);
  }
  if (!failures.length)
    failures = (await plan()).map((op) => ({
      op,
      msg: `still doesn't match the file after ${maxPasses} tries`
    }));
  return { failures, urlsByTabID };
}
async function execute(ops, strip, urlsByTabID) {
  const ids = {};
  const failures = [];
  for (const op of ops) {
    try {
      await runOp(op, strip, ids, urlsByTabID);
    } catch (err) {
      if (err instanceof NeverCreatedError)
        continue;
      failures.push({ op, msg: err instanceof Error ? err.message : String(err) });
    }
  }
  return failures;
}

class NeverCreatedError extends Error {
}
async function runOp(op, strip, ids, urlsByTabID) {
  const id = (ref) => {
    if (typeof ref === "number")
      return ref;
    const resolved = ids[ref];
    if (resolved == null)
      throw new NeverCreatedError(`${ref} was never created`);
    return resolved;
  };
  switch (op.type) {
    case "CreateWin": {
      const seed = op.seed;
      const created = await strip.createWin(seed.type === "Move" ? { tabID: seed.tabID } : seed.type === "Open" ? { url: openURL(seed.url) } : { url: undefined });
      ids[op.win] = created.winID;
      if (seed.type !== "Move")
        ids[seed.tab] = created.tabID;
      if (seed.type === "Open")
        urlsByTabID.set(created.tabID, seed.url);
      return;
    }
    case "CreateTab": {
      const tabID = await strip.createTab(id(op.win), openURL(op.url));
      ids[op.tab] = tabID;
      urlsByTabID.set(tabID, op.url);
      return;
    }
    case "SetPinned":
      return await strip.setPinned(id(op.tab), op.pinned);
    case "Ungroup":
      return await strip.ungroup(op.tabIDs);
    case "MoveGroup": {
      const winID = id(op.win);
      const target = await readAnchorIndex(op.after, winID, strip, id);
      const group = await strip.queryGroup(op.groupID);
      if (group.winID !== winID)
        return await strip.moveGroup(op.groupID, winID, target);
      if (group.first === target)
        return;
      const index = group.first < target ? target - (group.last - group.first + 1) : target;
      return await strip.moveGroup(op.groupID, winID, index);
    }
    case "Move": {
      const winID = id(op.win);
      const target = await readAnchorIndex(op.after, winID, strip, id);
      const tab = await strip.queryTab(id(op.tab));
      if (tab.winID !== winID)
        return await strip.moveTab(id(op.tab), winID, target);
      if (tab.index === target)
        return;
      return await strip.moveTab(id(op.tab), winID, tab.index < target ? target - 1 : target);
    }
    case "Group": {
      const groupID = await strip.group(op.tabs.map(id), typeof op.group === "number" ? op.group : undefined, id(op.win));
      if (typeof op.group !== "number")
        ids[op.group] = groupID;
      return;
    }
    case "SetGroupTitle":
      return await strip.setGroupTitle(id(op.group), op.title);
    case "CloseTabs":
      return await strip.closeTabs(op.tabs.map(id));
  }
}
async function readAnchorIndex(anchor, winID, strip, id) {
  if (anchor.type === "Start")
    return 0;
  let found;
  if (anchor.type === "AfterTab") {
    const tab = await strip.queryTab(id(anchor.tab));
    found = { winID: tab.winID, last: tab.index };
  } else
    found = await strip.queryGroup(anchor.groupID);
  if (found.winID !== winID)
    throw Error(`anchor for window ${winID} is in window ${found.winID}`);
  return found.last + 1;
}
function openURL(url) {
  return isNewTab(url) ? undefined : url;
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

// src/core/serialize.ts
function serialize(doc) {
  if (isEmptyState(doc))
    return "";
  const lines = [];
  for (const [i, win] of doc.wins.entries()) {
    if (i)
      lines.push(...win.gap);
    for (const node of win.nodes) {
      const tabs = node.type === "Tab" ? [node] : node.tabs;
      if (node.type === "Group" && node.heading)
        lines.push(node.heading);
      for (const tab of tabs)
        lines.push(tab.line, ...tab.comments.map((comment) => comment.line));
    }
  }
  const text = lines.map((ln) => writeIndent(ln, doc.indent) + ln.text).join(doc.eol);
  return doc.eof ? text + doc.eol : text;
}
function writeIndent(ln, indent) {
  if (!ln.text)
    return ln.indent;
  return indent.repeat(readIndent(ln.indent, Infinity).indentLvl);
}
function isEmptyState(doc) {
  const [win] = doc.wins;
  const [node] = win?.nodes ?? [];
  return doc.wins.length === 1 && win.nodes.length === 1 && node?.type === "Tab" && isNewTab(node.url) && !node.comments.length;
}

// src/core/three-way.ts
function mergeThreeWay(base, file, browser2) {
  const bases = readUnits(base);
  const files = readUnits(file);
  const browsers = readUnits(browser2);
  const fileHunks = readHunks(bases, files);
  const browserHunks = readHunks(bases, browsers);
  const lost = [];
  const kept = [];
  let droppedTo = -1;
  for (const hunk of browserHunks) {
    const same = fileHunks.some((fileHunk) => sameHunk(fileHunk, hunk));
    if (!same && (hunk.lo === hunk.hi ? placeAdded(bases, fileHunks, browserHunks, kept, hunk) : hunk.lo >= droppedTo && !fileHunks.some((fileHunk) => clashes(fileHunk, hunk)))) {
      kept.push(hunk);
      continue;
    }
    if (same)
      continue;
    droppedTo = Math.max(droppedTo, hunk.span);
    if (!titlesOnly(bases.slice(hunk.lo, hunk.hi), hunk.units))
      lost.push({
        base: linesOf(bases.slice(hunk.lo, hunk.hi)),
        browser: linesOf(hunk.units)
      });
  }
  balance(bases, files, browsers, kept, lost);
  const items = settle(readItems(bases, fileHunks, kept), lost);
  return { lines: linesOf(items.map((item) => item.unit)), lost };
}
function readUnits(lines) {
  const units = [];
  for (let i = 0;i < lines.length; i++) {
    const kind = isBlank(lines[i]) ? readIndentLvl(lines[i + 1] ?? "") >= 1 && !isBlank(lines[i + 1]) ? "Heading" : "Blank" : isTabAt(lines, i) ? "Tab" : "Heading";
    const unit = { kind, lines: [lines[i]] };
    if (kind === "Tab") {
      const lvl = readIndentLvl(lines[i]);
      while (i + 1 < lines.length && !isBlank(lines[i + 1]) && readIndentLvl(lines[i + 1]) > lvl)
        unit.lines.push(lines[++i]);
    }
    units.push(unit);
  }
  return units;
}
function readHunks(bases, news) {
  const hunks = [];
  const common = commonLines(bases.map((unit) => keyOf2(unit)), news.map((unit) => keyOf2(unit)));
  const baseAts = new Set(common.map(([baseAt]) => baseAt));
  const newAts = new Set(common.map(([, newAt]) => newAt));
  const added = new Set(news.filter((_, at) => !newAts.has(at)).map(tabURLOf));
  const moved = new Set(bases.filter((_, at) => !baseAts.has(at)).map(tabURLOf).filter((url) => added.has(url)));
  let i = 0;
  let j = 0;
  for (const [baseAt, newAt] of [
    ...common,
    [bases.length, news.length]
  ]) {
    pushRun(hunks, bases, i, baseAt, news.slice(j, newAt), moved);
    i = baseAt + 1;
    j = newAt + 1;
  }
  return hunks;
}
function pushRun(hunks, bases, lo, hi, units, moved) {
  const pairKeyOf = (unit) => {
    const url = tabURLOf(unit);
    return url != null && moved.has(url) ? `Tab ${url}` : unit.kind;
  };
  let i = lo;
  let j = 0;
  for (const [baseAt, newAt] of [
    ...commonLines(bases.slice(lo, hi).map(pairKeyOf), units.map(pairKeyOf)).map(([baseAt, newAt]) => [lo + baseAt, newAt]),
    [hi, units.length]
  ]) {
    for (;i < baseAt; i++)
      hunks.push(readHunk(bases, i, i + 1, []));
    let end = j;
    while (end < newAt && isTabLike(units[end], units[j]))
      end++;
    for (const [from, to] of [[j, end], [end, newAt]])
      if (from < to)
        hunks.push(readHunk(bases, i, i, units.slice(from, to)));
    if (baseAt < hi)
      hunks.push(readHunk(bases, i, i + 1, [units[newAt]]));
    i = baseAt + 1;
    j = newAt + 1;
  }
}
function readHunk(bases, lo, hi, units) {
  let span = hi;
  const renamed = hi - lo === 1 && units.length === 1;
  if (!renamed) {
    for (let k = lo;k < hi; k++)
      if (bases[k].kind === "Heading")
        span = Math.max(span, groupEnd(bases, k));
  }
  return { lo, hi, units, span };
}
function clashes(fileHunk, hunk) {
  if (continues(fileHunk, hunk) || continues(hunk, fileHunk))
    return true;
  if (fileHunk.lo === fileHunk.hi)
    return hunk.lo < fileHunk.lo && fileHunk.lo < hunk.span;
  return fileHunk.lo < hunk.span && hunk.lo < fileHunk.span;
}
function continues(hunk, other) {
  const first = hunk.units[0];
  return other.span > other.hi && hunk.lo === other.span && first != null && lvlOf(first) >= 1;
}
function placeAdded(bases, fileHunks, browserHunks, kept, hunk) {
  const first = hunk.units[0];
  if (first.kind !== "Tab")
    return true;
  let k = hunk.lo - 1;
  for (;k >= 0; k--) {
    const browserHunk = findChange(browserHunks, k);
    if (browserHunk && !browserHunk.units.length)
      continue;
    const above = browserHunk?.units[0] ?? bases[k];
    if (!isTabLike(above, first))
      break;
    const landed = findLanded(bases, fileHunks, k);
    if (!landed)
      continue;
    hunk.after = browserHunk && kept.includes(browserHunk) ? above : landed;
    return true;
  }
  if (lvlOf(first) < 1 || k < 0)
    return true;
  const heading = findChange(fileHunks, k);
  if (!heading || heading.units.length) {
    const browserHunk = findChange(kept, k);
    hunk.after = (browserHunk ?? heading)?.units[0] ?? bases[k];
    return true;
  }
  for (let i = k + 1;i < heading.span; i++)
    if (findLanded(bases, fileHunks, i))
      return true;
  return false;
}
function findChange(hunks, k) {
  return hunks.find((hunk) => hunk.lo <= k && k < hunk.hi);
}
function findLanded(bases, fileHunks, k) {
  const change = findChange(fileHunks, k);
  if (!change)
    return bases[k];
  if (change.units.length)
    return change.units[0];
  const url = tabURLOf(bases[k]);
  return fileHunks.filter((hunk) => hunk.lo === hunk.hi).flatMap((hunk) => hunk.units).find((unit) => unit.kind === "Tab" && tabURLOf(unit) === url);
}
function balance(bases, files, browsers, kept, lost) {
  const inBase = countURLs(bases);
  const inFile = countURLs(files);
  const inBrowser = countURLs(browsers);
  const removed = countURLs(kept.flatMap(({ lo, hi }) => bases.slice(lo, hi)));
  const added = countURLs(kept.flatMap((hunk) => hunk.units));
  for (const url of new Set([...removed.keys(), ...added.keys()])) {
    const olds = inBase.get(url) ?? 0;
    const news = inBrowser.get(url) ?? 0;
    const closed = Math.max(0, Math.min(olds, inFile.get(url) ?? 0) - news);
    const opened = Math.max(0, news - olds);
    let net = (added.get(url) ?? 0) - (removed.get(url) ?? 0);
    for (;net < -closed; net++)
      restore(bases, kept, url);
    for (;net > opened; net--) {
      const hunk = kept.find(({ lo, hi, units }) => lo === hi && hasURL(units, url));
      const at = hunk.units.findIndex((unit) => tabURLOf(unit) === url);
      lost.push({ base: [], browser: hunk.units[at].lines });
      hunk.units = hunk.units.toSpliced(at, 1);
    }
  }
}
function sameHunk(l, r) {
  return l.lo === r.lo && l.hi === r.hi && l.units.length === r.units.length && l.units.every((unit, i) => keyOf2(unit) === keyOf2(r.units[i]));
}
function titlesOnly(olds, news) {
  return olds.length === news.length && olds.every((unit, i) => keyOf2(unit, true) === keyOf2(news[i], true));
}
function keyOf2(unit, untitled = false) {
  const [first, ...rest] = unit.lines;
  const head = untitled && unit.kind === "Tab" ? /^\s*\S+/.exec(first)[0] : first;
  return [unit.kind, head, ...rest].join(`
`);
}
function groupEnd(units, k) {
  let end = k + 1;
  while (end < units.length && units[end].kind === "Tab" && lvlOf(units[end]) >= 1)
    end++;
  return end;
}
function linesOf(units) {
  return units.flatMap((unit) => unit.lines);
}
function lvlOf(unit) {
  return readIndentLvl(unit.lines[0]);
}
function isTabLike(l, r) {
  return l.kind === "Tab" && r.kind === "Tab" && lvlOf(l) === lvlOf(r);
}
function tabURLOf(unit) {
  return unit.kind === "Tab" ? /\S+/.exec(unit.lines[0])[0] : undefined;
}
function hasURL(units, url) {
  return units.some((unit) => tabURLOf(unit) === url);
}
function countURLs(units) {
  const counts = new Map;
  for (const unit of units) {
    const url = tabURLOf(unit);
    if (url != null)
      counts.set(url, (counts.get(url) ?? 0) + 1);
  }
  return counts;
}
function restore(bases, kept, url) {
  const hunk = kept.find(({ lo, hi, units }) => lo < hi && tabURLOf(bases[lo]) === url && !hasURL(units, url));
  const heading = kept.find(({ lo, hi, span }) => hi < span && lo < hunk.lo && hunk.lo < span);
  if (heading)
    kept.splice(kept.indexOf(heading), 1);
  if (hunk.units.length)
    hunk.lo = hunk.hi;
  else
    kept.splice(kept.indexOf(hunk), 1);
}
function readItems(bases, fileHunks, kept) {
  const items = [];
  for (let i = 0;i <= bases.length; i++) {
    const added = readAdded(fileHunks, i, "File");
    const ours = readAdded(kept, i, "Browser");
    const gap = i && bases[i - 1].kind !== "Blank" && ours[0]?.unit.kind !== "Blank" ? added.findIndex(({ unit }) => unit.kind === "Blank") : -1;
    items.push(...added.toSpliced(gap < 0 ? added.length : gap, 0, ...ours));
    if (i === bases.length)
      break;
    const browserHunk = findChange(kept, i);
    const change = browserHunk ?? findChange(fileHunks, i);
    const side = browserHunk ? "Browser" : "File";
    for (const unit of change?.units ?? [bases[i]])
      items.push({ unit, side, added: false });
  }
  for (const { units, after } of kept.toReversed()) {
    if (!after || !units.length)
      continue;
    const at = items.findIndex(({ unit }) => unit === after);
    const inPlace = !items[at].added;
    const beside = after.kind === "Tab" ? after : units[0];
    let end = at + 1;
    while (inPlace && items[end]?.added && items[end].side === "File" && items[end].unit.kind !== "Blank" && (lvlOf(beside) < 1 || isTabLike(items[end].unit, beside)))
      end++;
    const indent = indentOf(beside);
    items.splice(end, 0, ...units.map((unit) => ({
      unit: reindent(unit, indent),
      side: "Browser",
      added: true
    })));
  }
  return items;
}
function readAdded(hunks, i, side) {
  return hunks.filter(({ lo, hi, after }) => lo === i && hi === i && !after).flatMap((hunk) => hunk.units.map((unit) => ({ unit, side, added: true })));
}
function settle(items, lost) {
  const settled = [];
  for (const item of items) {
    if (item.unit.kind !== "Tab" || lvlOf(item.unit) < 1 || takesTabs(settled.at(-1)?.unit)) {
      settled.push(item);
      continue;
    }
    let at = settled.length;
    while (at > 0 && settled[at - 1].side === "Browser" && settled[at - 1].unit.kind === "Tab" && lvlOf(settled[at - 1].unit) < 1)
      at--;
    if (item.side === "File" && takesTabs(settled[at - 1]?.unit))
      settled.splice(at, 0, item);
    else
      settled.push({ ...item, unit: reindent(item.unit, "") });
  }
  return settled.filter(({ unit, side }, i) => {
    const next = settled[i + 1]?.unit;
    if (unit.kind !== "Heading" || next?.kind === "Tab" && lvlOf(next) >= 1)
      return true;
    if (side === "Browser")
      lost.push({ base: [], browser: unit.lines });
    return false;
  });
}
function takesTabs(above) {
  return !above || above.kind === "Heading" || above.kind === "Tab" && lvlOf(above) >= 1;
}
function indentOf(unit) {
  return /^[ \t]*/.exec(unit.lines[0])[0];
}
function reindent(unit, indent) {
  const { length } = indentOf(unit);
  return { ...unit, lines: unit.lines.map((ln) => indent + ln.slice(length)) };
}

// src/worker/closed-comments.ts
var maxClosedTabs = 1000;

class ClosedComments {
  #commentsByURL = new Map;
  clear() {
    this.#commentsByURL.clear();
  }
  putBack(prev, snap, commentsByTabID) {
    const urls = new Set(commentedTabs(prev).map((tab) => tab.url));
    const ret = new Map(commentsByTabID);
    for (const tab of snap.wins.flatMap((win) => win.tabs)) {
      const comments = this.#commentsByURL.get(tab.url);
      if (!comments || urls.has(tab.url) || commentsByTabID.has(tab.id))
        continue;
      ret.set(tab.id, comments);
      urls.add(tab.url);
    }
    return ret;
  }
  onRead(base, doc) {
    if (!this.#commentsByURL.size)
      return;
    const counts = countComments(doc);
    for (const [text, num] of countComments(base))
      add(counts, text, -num);
    for (const [url, comments] of this.#commentsByURL) {
      const kept = comments.filter((comment) => (counts.get(comment.text) ?? 0) <= 0);
      if (kept.length)
        this.#commentsByURL.set(url, kept);
      else
        this.#commentsByURL.delete(url);
    }
  }
  onWrite(prev, doc) {
    const tabs = commentedTabs(doc);
    for (const tab of tabs)
      if (this.#commentsByURL.has(tab.url)) {
        const texts = new Set(tab.comments.map((comment) => comment.text));
        const comments = this.#commentsByURL.get(tab.url);
        if (comments.every((comment) => texts.has(comment.text)))
          this.#commentsByURL.delete(tab.url);
      }
    const byTab = new Map;
    const byComments = new Map;
    for (const tab of tabs) {
      add(byTab, tabKey(tab), 1);
      add(byComments, commentsKey(tab), 1);
    }
    const closed = commentedTabs(prev).filter((tab) => {
      if (!byTab.get(tabKey(tab)))
        return true;
      add(byTab, tabKey(tab), -1);
      add(byComments, commentsKey(tab), -1);
      return false;
    }).filter((tab) => {
      if (!byComments.get(commentsKey(tab)))
        return true;
      add(byComments, commentsKey(tab), -1);
      return false;
    });
    for (const tab of closed) {
      this.#commentsByURL.delete(tab.url);
      this.#commentsByURL.set(tab.url, tab.comments);
    }
    for (const url of this.#commentsByURL.keys()) {
      if (this.#commentsByURL.size <= maxClosedTabs)
        break;
      this.#commentsByURL.delete(url);
    }
  }
}
function add(counts, key, num) {
  counts.set(key, (counts.get(key) ?? 0) + num);
}
function commentedTabs(doc) {
  return (doc?.wins ?? []).flatMap((win) => tabsOf(win)).filter((tab) => tab.comments.length);
}
function countComments(doc) {
  const ret = new Map;
  for (const { text } of commentedTabs(doc).flatMap((tab) => tab.comments))
    add(ret, text, 1);
  return ret;
}
function commentsKey(tab) {
  return JSON.stringify(tab.comments.map((comment) => comment.text));
}
function tabKey(tab) {
  return `${tab.url} ${commentsKey(tab)}`;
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

// src/worker/throttle.ts
var debounceMillis = 500;
var maxWaitMillis = 1000;
var minWriteGapMillis = 1000;
var winCloseHoldMillis = 2000;

class Throttle {
  changes = 0;
  #store;
  #flush;
  #timer;
  #firstEventAt;
  #heldUntil = 0;
  constructor(store, flush) {
    this.#store = store;
    this.#flush = flush;
  }
  async isDirty() {
    return await this.#store.getSession("dirty") === true;
  }
  onWinClosing() {
    this.#heldUntil = Date.now() + winCloseHoldMillis;
  }
  isHeld() {
    return Date.now() < this.#heldUntil;
  }
  async onChange() {
    this.changes++;
    this.#firstEventAt ??= Date.now();
    await this.#store.setSession("dirty", true);
    await this.#store.setSession("lastEventAt", Date.now());
    await this.schedule();
  }
  async onFocusLost() {
    if (this.isHeld())
      return await this.schedule();
    if (await this.#readLastEventAt() != null)
      await this.#flush();
  }
  onFlush() {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#firstEventAt = undefined;
  }
  async onWrite() {
    await this.#store.setSession("lastWriteAt", Date.now());
  }
  async onSynced(changes) {
    if (changes !== this.changes)
      return;
    this.#firstEventAt = undefined;
    await this.#store.setSession("dirty", false);
    await this.#store.setSession("lastEventAt", undefined);
  }
  async schedule() {
    const now = Date.now();
    const lastWriteAt = await this.#store.getSession("lastWriteAt");
    const lastEventAt = await this.#readLastEventAt();
    if (lastEventAt == null)
      return;
    const at = Math.max(Math.min(lastEventAt + debounceMillis, (this.#firstEventAt ?? lastEventAt) + maxWaitMillis), (lastWriteAt ?? -Infinity) + minWriteGapMillis, this.#heldUntil);
    if (at <= now)
      return await this.#flush();
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => void this.schedule(), at - now);
  }
  async #readLastEventAt() {
    return await this.isDirty() ? await this.#store.getSession("lastEventAt") : undefined;
  }
}

// src/worker/sync.ts
var settleMillis = 1000;
var parseRecheckMillis = 300;
var maxRestarts = 3;
var maxParseRechecks = 3;
var fileSideOrigins = new Set([
  "Edit",
  "FirstApply",
  "Read",
  "EndManualSync"
]);
var noWinID = -1;
var storedKinds = {
  handle: "Link",
  stamp: "Link",
  rawBase: "Link",
  syncedHash: "Link",
  dontAskBigApplies: "Setting",
  firstApplyPending: "Link",
  disableBackups: "Setting",
  manualSyncOnly: "Setting",
  status: "Link",
  paused: "Link",
  approval: "Link",
  syncing: "Session",
  applying: "Session",
  dirty: "Session",
  lastEventAt: "Session",
  lastWriteAt: "Session",
  pendingConfirm: "Session",
  picked: "Session",
  promptWinID: "Session",
  commentsByTabID: "Session",
  gapsByWinID: "Session",
  urlsByTabID: "Session"
};
var linkLocalKeys = Object.keys(storedKinds).filter((key) => storedKinds[key] === "Link");
var sessionKeys = Object.keys(storedKinds).filter((key) => storedKinds[key] === "Session");

class Sync {
  #store;
  #strip;
  #ui;
  #openFile;
  #parseRecheckMillis;
  #settleMillis;
  #lock = new Lock;
  #throttle;
  #closedComments = new ClosedComments;
  #focusedWinID;
  #askedStamp;
  #stamp;
  #lastCreatedAt = Date.now();
  #started = false;
  #worked = false;
  #settling = 0;
  #checkedBrowser = false;
  #browserStarted = false;
  constructor(store, strip, ui, openFile, recheckMillis = parseRecheckMillis, restoreSettleMillis = settleMillis) {
    this.#store = store;
    this.#strip = strip;
    this.#ui = ui;
    this.#openFile = openFile;
    this.#parseRecheckMillis = recheckMillis;
    this.#settleMillis = restoreSettleMillis;
    this.#throttle = new Throttle(store, async () => await this.flush());
  }
  async readFromFile(force, reask = "Focus", by = "Auto") {
    await this.#locked(async () => await this.#readFile(force, reask, by));
  }
  async read() {
    if (!await this.#manualSync())
      return;
    await this.readFromFile("Force", "Focus", {
      origin: "Read",
      approved: undefined
    });
  }
  async write() {
    if (!await this.#manualSync())
      return;
    await this.#locked(async () => await this.#write(undefined));
  }
  async endManualSync() {
    if (!await this.#manualSync())
      return;
    const file = await this.#openFile();
    if (!file || !await file.hasAccess())
      return await this.#store.setLocal("manualSyncOnly", false);
    await this.readFromFile("Force", "Focus", {
      origin: "EndManualSync",
      approved: undefined
    });
  }
  async unlinkFile() {
    await this.#locked(async () => await this.#unlink());
  }
  async regranted() {
    if (await this.#manualSync())
      return await this.#locked(async () => await this.#matchFile(undefined));
    await this.readFromFile("Force");
  }
  async switchFile() {
    await this.#locked(async () => {
      this.#closedComments.clear();
      for (const key of [
        "commentsByTabID",
        "gapsByWinID",
        "urlsByTabID",
        "pendingConfirm"
      ])
        await this.#store.setSession(key, undefined);
      await this.#store.setLocal("paused", undefined);
      await this.#store.setLocal("rawBase", undefined);
      await this.#store.setLocal("syncedHash", undefined);
      const file = await this.#accessFile();
      if (!file)
        return;
      const current = await file.readText();
      await this.#store.setLocal("approval", undefined);
      const blank = isBlank(current.text);
      if (!blank && await this.#manualSync()) {
        await this.#store.setLocal("firstApplyPending", false);
        await this.#writeStamp(undefined);
        await this.#matchFile(current);
        return await this.#report("Linked", []);
      }
      await this.#store.setLocal("firstApplyPending", !blank);
      if (!blank)
        return await this.#fromFile(file, current);
      await this.#toFile(file, undefined, current, new Map, new Map);
      await this.#report("Synced", []);
    });
  }
  async restore(backupID) {
    await this.#locked(async () => await this.#askRestore(backupID, undefined));
  }
  async #askRestore(backupID, answeredTabIDs) {
    const backup = await this.#store.getBackup(backupID);
    const file = await this.#accessFile();
    if (!backup || !file)
      return;
    const parsed = parse(backup.text);
    const doc = parsed.type === "Doc" ? parsed : undefined;
    const snap = await this.#strip.querySnap();
    const ops = doc ? diff(snap, doc) : [];
    const refusedURLs = await this.#readRefusedURLs(ops);
    if (refusedURLs.length) {
      const stat = await this.#store.getLocal("status");
      return await this.#report("NotSynced", [
        ...stat?.problems.filter((problem) => problem.type !== "Failure") ?? [],
        ...refusedURLs.map((url) => ({
          type: "Failure",
          msg: `Can't restore the backup, since ${url} can't open until "Allow ` + 'access to file URLs" is on. Turn it on with Open Extension ' + "Details, then restore again."
        }))
      ]);
    }
    const closing = doc && readClosing(snap, doc);
    const opening = doc && readOpening(snap, doc);
    const closingTabIDs = readTabIDs(closing);
    const covered = answeredTabIDs != null && closingTabIDs.every((id) => answeredTabIDs.includes(id));
    const askedTabIDs = [
      ...new Set([...answeredTabIDs ?? [], ...closingTabIDs])
    ];
    if (covered || !asksFirst("Restore", {
      closing: countChange(closing),
      opening: countChange(opening),
      ops: ops.length
    }, await this.#askSettings()))
      return await this.#writeBackup(backupID, askedTabIDs);
    const confirmation = {
      hash: await hash(backup.text),
      closing: closing && toChange(closing),
      opening: opening && toChange(opening),
      lines: doc ? listChanges(snap, doc) : [],
      firstApply: doc && {
        filename: file.name,
        moves: countMoves(snap, doc)
      },
      origin: {
        type: "Restore",
        backupID,
        savedAt: backup.savedAt,
        filename: file.name,
        parses: doc != null,
        backsUp: await this.#store.getLocal("disableBackups") !== true
      },
      closingTabIDs: askedTabIDs
    };
    await this.#ask(confirmation, "Focus");
  }
  async clearBackups() {
    await this.#locked(async () => await this.#askClear(undefined));
  }
  async #clearBackups() {
    this.#closedComments.clear();
    await this.#store.clearBackups();
  }
  async #askClear(answeredHash) {
    const backups = await this.#store.queryBackups();
    if (!backups.length)
      return;
    const none = { tabs: 0, wins: 0 };
    if (!asksFirst("ClearBackups", { closing: none, opening: none, ops: 0 }, await this.#askSettings()))
      return await this.#clearBackups();
    const hash2 = await hash(`ClearBackups ${backups.map((backup) => backup.id).join(" ")}`);
    if (hash2 === answeredHash)
      return await this.#clearBackups();
    const confirmation = {
      hash: hash2,
      closing: undefined,
      opening: undefined,
      lines: [],
      firstApply: undefined,
      origin: { type: "ClearBackups", count: backups.length },
      closingTabIDs: []
    };
    await this.#ask(confirmation, "Focus");
  }
  async answer(key, ok) {
    await this.#locked(async () => {
      const pending = await this.#store.getSession("pendingConfirm");
      if (!pending || confirmScope(pending) !== key)
        return;
      if (!ok)
        return await this.#cancel(pending);
      await this.#store.setSession("pendingConfirm", undefined);
      const { hash, origin } = pending;
      const approval = { hash, closingTabIDs: pending.closingTabIDs };
      if (origin.type === "Read" || origin.type === "EndManualSync")
        return await this.#readFile("Force", "Focus", {
          origin: origin.type,
          approved: approval
        });
      if (origin.type === "Write")
        return await this.#write(hash);
      if (origin.type === "Restore")
        return await this.#askRestore(origin.backupID, pending.closingTabIDs);
      if (origin.type === "ClearBackups")
        return await this.#askClear(hash);
      await this.#store.setLocal("approval", approval);
      await this.#readFile("Force", "Focus", "Auto");
    });
  }
  async #writeBackup(backupID, closingTabIDs) {
    const backup = await this.#store.getBackup(backupID);
    const file = await this.#accessFile();
    if (!backup || !file)
      return;
    await this.#backup(file.name, (await file.readText()).text);
    await file.writeText(backup.text);
    const current = await file.readText();
    await this.#store.setLocal("approval", {
      hash: current.stamp.hash,
      closingTabIDs: [...closingTabIDs]
    });
    await this.#fromFile(file, current, "Focus", "Auto", "FileWins");
  }
  async #askSettings() {
    return {
      dontAskBigApplies: await this.#store.getLocal("dontAskBigApplies") === true
    };
  }
  async #ask(confirmation, reask) {
    const pending = await this.#store.getSession("pendingConfirm");
    const winID = await this.#store.getSession("promptWinID");
    if (!pending || replaces(confirmation.origin, pending.origin))
      await this.#store.setSession("pendingConfirm", confirmation);
    if (winID != null) {
      const same = pending?.origin.type === confirmation.origin.type && pending.hash === confirmation.hash;
      const show = same || reask === "Update" ? reask : "Focus";
      if (await this.#ui.showPrompt(winID, show))
        return;
      await this.#store.setSession("promptWinID", undefined);
      if (pending) {
        await this.#cancel(pending);
        if (!cancelUnlinks(confirmation.origin) || cancelUnlinks(pending.origin))
          return;
        await this.#store.setSession("pendingConfirm", confirmation);
      }
    }
    await this.#store.setSession("promptWinID", await this.#ui.openPrompt());
  }
  async showQuestion() {
    await this.#locked(async () => {
      if (!await this.#store.getSession("pendingConfirm"))
        return await this.#ui.refreshPages();
      const winID = await this.#store.getSession("promptWinID");
      if (winID != null && await this.#ui.showPrompt(winID, "Focus"))
        return;
      await this.#store.setSession("promptWinID", undefined);
      await this.#store.setSession("promptWinID", await this.#ui.openPrompt());
    });
  }
  async #cancel(confirmation) {
    if (cancelUnlinks(confirmation.origin))
      return await this.#unlink();
    await this.#store.setSession("pendingConfirm", undefined);
    await this.#ui.refreshPages();
  }
  async onWinRemoved(winID) {
    if (await this.#store.getSession("promptWinID") !== winID)
      return false;
    await this.#lock.run(async () => {
      if (await this.#store.getSession("promptWinID") !== winID)
        return;
      await this.#store.setSession("promptWinID", undefined);
      const pending = await this.#store.getSession("pendingConfirm");
      if (pending)
        await this.#cancel(pending);
    });
    return true;
  }
  async onBrowserEvent() {
    if (await this.#store.getSession("applying"))
      return;
    if (await this.#manualSync())
      return;
    if (!await this.#openFile())
      return;
    await this.#throttle.onChange();
  }
  async onTabURL(tabID, url) {
    const parsed = parseURL(url);
    if (parsed == null)
      return;
    await this.#lock.run(async () => {
      await this.#checkBrowser();
      const urls = await this.#store.getSession("urlsByTabID");
      if (urls)
        await this.#store.setSession("urlsByTabID", new Map(urls).set(tabID, parsed));
    });
  }
  onTabCreated() {
    this.#lastCreatedAt = Date.now();
  }
  onWinClosing() {
    this.#throttle.onWinClosing();
  }
  async onFocusChanged(winID) {
    const prev = this.#focusedWinID;
    this.#focusedWinID = winID;
    if (this.#settling > 0)
      return;
    if (await this.#manualSync()) {
      const file = winID === noWinID ? undefined : await this.autoSyncFile();
      if (file)
        await this.checkFile(file);
      return;
    }
    if (winID === noWinID)
      return await this.#throttle.onFocusLost();
    if (this.#throttle.isHeld())
      return;
    const returned = prev == null || prev === noWinID;
    await this.readFromFile("IfChanged", returned ? "Focus" : "Check");
    if (returned)
      await this.#finishPaused();
  }
  async autoSyncFile() {
    if (await this.#manualSync() && !await this.#manualReadOrigin())
      return;
    const file = await this.#openFile();
    if (!file)
      return;
    if (await file.hasAccess())
      return file;
    await this.#locked(async () => void await this.#accessFile());
    return;
  }
  async checkFile(file) {
    if (this.#settling > 0 || this.#throttle.isHeld())
      return;
    if (!await readChangedQuietly(file, await this.#readStamp()))
      return;
    const asked = this.#askedStamp;
    if (asked && !await readChangedQuietly(file, asked) && await this.#holds(asked.hash))
      return;
    if (await this.#manualSync())
      return await this.#updateQuestion();
    await this.readFromFile("IfChanged", "Check");
  }
  async start(kind, cleared) {
    this.#started = true;
    if (kind === "Startup" && this.#browserStarted)
      return;
    if (kind === "Startup")
      this.#browserStarted = true;
    this.#settling++;
    let manualSync;
    try {
      await cleared;
      if (kind === "Startup")
        await this.#forgetBrowser();
      await this.#ui.refreshPages();
      manualSync = await this.#manualSync();
      if (kind !== "Install" || manualSync) {
        this.#lastCreatedAt = Date.now();
        await this.#settle();
      }
    } finally {
      this.#settling--;
    }
    if (kind === "Install" && !manualSync)
      return await this.readFromFile("Force");
    if (kind === "Reload" && this.#browserStarted)
      return;
    await this.#readAtStart();
  }
  async #readAtStart() {
    if (await this.#manualSync())
      return await this.#locked(async () => await this.#matchFile(undefined));
    await this.readFromFile("Force");
  }
  #hasStarted() {
    return this.#started;
  }
  async #settle() {
    const startedAt = Date.now();
    this.#settling++;
    try {
      for (;; ) {
        const now = Date.now();
        if (now - this.#lastCreatedAt >= this.#settleMillis && !this.#throttle.isHeld() || now - startedAt >= this.#settleMillis * 10)
          break;
        await new Promise((resolve) => setTimeout(resolve, this.#settleMillis));
      }
    } finally {
      this.#settling--;
    }
  }
  async resume() {
    if (this.#started)
      return;
    await this.#lock.run(async () => {
      await this.#checkBrowser();
      const urlsByTabID = await this.#store.getSession("urlsByTabID");
      const kept = forgetStaleTabs({
        commentsByTabID: await this.#store.getSession("commentsByTabID") ?? new Map,
        urlsByTabID: urlsByTabID ?? new Map
      }, await this.#strip.querySnap());
      await this.#store.setSession("commentsByTabID", kept.commentsByTabID);
      if (urlsByTabID)
        await this.#store.setSession("urlsByTabID", kept.urlsByTabID);
    });
    if (await this.#awaitsStart() && !await this.#keepsFile()) {
      this.#lastCreatedAt = Date.now();
      await this.#settle();
      if (this.#hasStarted())
        return;
      if (await this.#awaitsStart())
        return await this.#readAtStart();
    }
    const allowed = await this.#fileURLsAllowed();
    if (await this.#manualSync()) {
      await this.#store.setSession("applying", false);
      if (allowed)
        await this.#locked(async () => await this.#unpause());
      return;
    }
    if (allowed)
      return await this.readFromFile("Force");
    const dirty = await this.#throttle.isDirty();
    if (!this.#worked && await this.#store.getSession("syncing")) {
      const applying = await this.#store.getSession("applying") === true;
      await this.#store.setSession("applying", false);
      if (readsOnResume(applying, dirty))
        return await this.readFromFile("Force");
    }
    if (dirty)
      await this.#throttle.schedule();
  }
  async #fileURLsAllowed() {
    const stat = await this.#store.getLocal("status");
    return (stat?.problems.some((problem) => problem.type === "FileURL") ?? false) && await this.#strip.opensFileURLs();
  }
  async #unpause() {
    await this.#store.setLocal("paused", undefined);
    await this.#report("NotSynced", []);
  }
  async flush() {
    this.#throttle.onFlush();
    if (this.#settling > 0)
      return;
    await this.#locked(async () => {
      if (this.#settling > 0)
        return;
      if (await this.#manualSync())
        return;
      if (!await this.#throttle.isDirty())
        return;
      const { changes } = this.#throttle;
      const snap = await this.#strip.querySnap();
      if (!snap.wins.length)
        return await this.#forgetWins(changes);
      if (this.#throttle.isHeld())
        return void this.#throttle.schedule();
      const file = await this.#accessFile();
      if (!file)
        return;
      const current = await file.readText();
      const stamp = await this.#store.getLocal("stamp");
      const changed = current.stamp.hash !== stamp?.hash;
      if (await this.#holds(current.stamp.hash))
        return;
      if (changed)
        return;
      if (await this.#store.getLocal("paused"))
        return;
      if (await this.#store.getLocal("rawBase") == null)
        return await this.#fromFile(file, current);
      const parsed = parse(current.text);
      await this.#toFile(file, parsed.type === "Doc" ? parsed : undefined, current, await this.#store.getSession("commentsByTabID") ?? new Map, await this.#store.getSession("gapsByWinID") ?? new Map, "Auto", { snap, changes });
      await this.#report("Synced", []);
    });
  }
  async #dropFileAsk() {
    if (fileAskHash(await this.#store.getSession("pendingConfirm")) != null)
      await this.#store.setSession("pendingConfirm", undefined);
  }
  async #holds(hash) {
    return fileAskHash(await this.#store.getSession("pendingConfirm")) === hash;
  }
  async #manualReadOrigin() {
    const type = (await this.#store.getSession("pendingConfirm"))?.origin.type;
    if (type !== "Read" && type !== "EndManualSync")
      return;
    if (await this.#store.getSession("promptWinID") != null)
      return type;
    return;
  }
  async #updateQuestion() {
    await this.#locked(async () => {
      const origin = await this.#manualReadOrigin();
      if (!origin)
        return;
      const by = { origin, approved: undefined };
      await this.#readFile("Force", "Update", by);
    });
  }
  async #locked(work) {
    this.#worked = true;
    await this.#lock.run(async () => {
      try {
        await this.#checkBrowser();
        await this.#store.setSession("syncing", true);
        await work();
      } catch (err) {
        await this.#report("NotSynced", [
          {
            type: "Failure",
            msg: err instanceof Error ? err.message : String(err)
          }
        ]);
      } finally {
        await this.#store.setSession("applying", undefined);
        await this.#store.setSession("syncing", undefined);
      }
    });
  }
  async #readFile(force, reask, by) {
    const file = await this.#accessFile();
    if (!file)
      return;
    if (force === "IfChanged" && !await file.readChanged(await this.#store.getLocal("stamp")))
      return;
    await this.#fromFile(file, await file.readText(), reask, by);
  }
  async #accessFile() {
    const file = await this.#openFile();
    if (!file)
      return;
    if (await file.hasAccess())
      return file;
    const stat = lostAccessStatus(file.name, await this.#store.getLocal("status"));
    await this.#store.setLocal("status", stat);
    await this.#ui.showStatus(stat);
    return;
  }
  async #manualSync() {
    return await this.#store.getLocal("manualSyncOnly") === true;
  }
  async #readStamp() {
    if (this.#stamp)
      return this.#stamp.val;
    const val = await this.#store.getLocal("stamp");
    this.#stamp ??= { val };
    return this.#stamp.val;
  }
  async #writeStamp(stamp) {
    await this.#store.setLocal("stamp", stamp);
    this.#stamp = { val: stamp };
  }
  async #matchFile(read) {
    const file = await this.#accessFile();
    if (!file)
      return;
    const parsed = parse((read ?? await file.readText()).text);
    if (parsed.type === "Failed")
      return;
    const session = readSession(parsed, await this.#strip.querySnap(), new Map);
    await this.#store.setSession("commentsByTabID", session.commentsByTabID);
    await this.#store.setSession("gapsByWinID", session.gapsByWinID);
    await this.#store.setSession("urlsByTabID", session.urlsByTabID);
  }
  async #write(approved) {
    const file = await this.#accessFile();
    if (!file)
      return;
    const current = await file.readText();
    const parsed = parse(current.text);
    const prev = parsed.type === "Doc" ? parsed : undefined;
    const { changes } = this.#throttle;
    const snap = await this.#strip.querySnap();
    const doc = merge(prev, snap, this.#closedComments.putBack(prev, snap, await this.#store.getSession("commentsByTabID") ?? new Map), await this.#store.getSession("gapsByWinID") ?? new Map);
    const text = serialize(doc);
    const hash2 = await hash(`Write
${current.stamp.hash}
${writeScope(doc)}`);
    const none = { tabs: 0, wins: 0 };
    if (asksFirst("Write", { closing: none, opening: none, ops: 0 }, await this.#askSettings()) && approved !== hash2) {
      const confirmation = {
        hash: hash2,
        closing: undefined,
        opening: undefined,
        lines: listTextChanges(current.text, text),
        firstApply: undefined,
        origin: {
          type: "Write",
          filename: file.name,
          backsUp: await this.#store.getLocal("disableBackups") !== true
        },
        closingTabIDs: []
      };
      return await this.#ask(confirmation, "Focus");
    }
    if (text === current.text)
      await this.#synced(current.stamp, text);
    else {
      await this.#backup(file.name, current.text);
      await this.#synced(await file.writeText(text), text);
      if (prev)
        this.#closedComments.onWrite(prev, doc);
      await this.#throttle.onWrite();
    }
    await this.#store.setLocal("paused", undefined);
    await this.#wrote(doc, snap, changes, new Map);
    await this.#report("Synced", []);
  }
  async #fromFile(file, current, reask = "Focus", by = "Auto", sides = "Merge", restarts = 0) {
    if (sides === "FileWins")
      await this.#store.setLocal("rawBase", undefined);
    const approval = by === "Auto" ? await this.#store.getLocal("approval") : by.approved;
    let result = parse(current.text);
    if (result.type === "Doc" && sides === "Merge" && by === "Auto" && await this.#browserWins(current.stamp.hash)) {
      await this.#settle();
      await this.#store.setLocal("paused", undefined);
      await this.#dropFileAsk();
      await this.#toFile(file, result, current, new Map, new Map);
      return await this.#report("Synced", []);
    }
    for (let i = 0;i < maxParseRechecks; i++) {
      if (approval?.hash === current.stamp.hash)
        break;
      if (!needsRecheck(result, await this.#strip.querySnap()))
        break;
      await new Promise((resolve) => setTimeout(resolve, this.#parseRecheckMillis));
      if (!await file.readChanged(current.stamp))
        break;
      current = await file.readText();
      result = parse(current.text);
    }
    if (result.type === "Failed") {
      if (reask === "Update")
        return await this.#writeStamp(current.stamp);
      await this.#dropFileAsk();
      await this.#writeStamp(current.stamp);
      await this.#store.setLocal("paused", true);
      const lines = current.text.split(/\r?\n/);
      return await this.#report("NotSynced", result.errors.map((err) => ({
        type: "Parse",
        ...err,
        text: lines[err.line - 1] ?? ""
      })));
    }
    this.#closedComments.onRead(await this.#readBase(), result);
    const snap = await this.#strip.querySnap();
    const firstApply = await this.#store.getLocal("firstApplyPending") === true;
    const { doc, lost } = sides === "Merge" && by === "Auto" && !firstApply ? await this.#mergeBrowser(result, snap) : { doc: result, lost: undefined };
    const closing = readClosing(snap, doc);
    const opening = readOpening(snap, doc);
    const ops = diff(snap, doc);
    const refusedURLs = await this.#readRefusedURLs(ops);
    if (refusedURLs.length) {
      await this.#dropFileAsk();
      await this.#writeStamp(current.stamp);
      await this.#store.setLocal("paused", true);
      return await this.#report("NotSynced", refusedURLs.map((url) => ({
        type: "FileURL",
        msg: `Can't open ${url} until "Allow access to file URLs" is on. Turn ` + "it on with Open Extension Details, or remove the line."
      })));
    }
    await this.#store.setLocal("paused", undefined);
    const origin = by !== "Auto" ? by.origin : firstApply ? "FirstApply" : "Edit";
    const approved = isApproved(approval, current.stamp.hash, closing);
    const answeredTabIDs = approval?.hash === current.stamp.hash ? approval.closingTabIDs : undefined;
    const pending = await this.#store.getSession("pendingConfirm");
    const firstTabIDs = (fileAskHash(pending) === current.stamp.hash ? pending?.firstTabIDs : undefined) ?? readTabIDs(closing);
    if (!approved && (answeredTabIDs || reask === "Update" || closing.tabs.some((tab) => !firstTabIDs.includes(tab.id)) || asksFirst(origin, {
      closing: countChange(closing),
      opening: countChange(opening),
      ops: ops.length
    }, await this.#askSettings()))) {
      const confirmation = {
        hash: current.stamp.hash,
        closing: toChange(closing),
        opening: toChange(opening),
        lines: listChanges(snap, doc),
        firstApply: origin === "Edit" ? undefined : { filename: file.name, moves: countMoves(snap, doc) },
        origin: { type: origin, filename: file.name },
        closingTabIDs: [
          ...new Set([...answeredTabIDs ?? [], ...readTabIDs(closing)])
        ],
        firstTabIDs
      };
      this.#askedStamp = current.stamp;
      return await this.#ask(confirmation, reask);
    }
    await this.#store.setSession("applying", true);
    const rawBase = await this.#store.getLocal("rawBase");
    const syncedHash = await this.#store.getLocal("syncedHash");
    if (ops.length) {
      await this.#store.setLocal("rawBase", undefined);
      await this.#store.setLocal("syncedHash", undefined);
    }
    let applied;
    try {
      if (restarts >= maxRestarts || isSameTabs(snap, await this.#strip.querySnap())) {
        if (lost != null)
          await this.#backup(file.name, lost);
        if (origin === "EndManualSync")
          await this.#store.setLocal("manualSyncOnly", false);
        applied = await apply(doc, this.#strip, snap);
        await this.#dropFileAsk();
        await this.#store.setLocal("firstApplyPending", false);
        await this.#store.setLocal("approval", undefined);
      } else {
        await this.#store.setLocal("rawBase", rawBase);
        await this.#store.setLocal("syncedHash", syncedHash);
      }
    } finally {
      await this.#store.setSession("applying", false);
    }
    if (!applied)
      return await this.#fromFile(file, current, reask, by, sides, restarts + 1);
    const { failures, urlsByTabID } = applied;
    const applySnap = await this.#strip.querySnap();
    if (failures.length) {
      await this.#writeStamp(current.stamp);
      await this.#store.setLocal("rawBase", serialize(readAppliedDoc(doc, applySnap, urlsByTabID)));
      const { changes } = this.#throttle;
      await this.#wrote(doc, applySnap, changes, urlsByTabID);
      const pauses = !await this.#manualSync();
      if (pauses)
        await this.#store.setLocal("paused", true);
      await this.#report(pauses ? "NotSynced" : "Synced", failures.map((failure) => ({
        type: "Failure",
        msg: describeFailure(failure)
      })));
    } else {
      const session = readSession(doc, applySnap, urlsByTabID);
      await this.#store.setLocal("rawBase", current.text);
      await this.#store.setSession("commentsByTabID", session.commentsByTabID);
      await this.#store.setSession("gapsByWinID", session.gapsByWinID);
      await this.#toFile(file, doc, current, session.commentsByTabID, session.gapsByWinID, by);
      await this.#report("Synced", []);
    }
  }
  async #finishPaused() {
    if (!await this.#store.getLocal("paused"))
      return;
    await this.#locked(async () => {
      if (this.#settling > 0)
        return;
      if (await this.#store.getLocal("rawBase") == null)
        return;
      const file = await this.#accessFile();
      if (!file)
        return;
      const current = await file.readText();
      const result = parse(current.text);
      if (result.type === "Failed")
        return;
      const snap = await this.#strip.querySnap();
      const { doc } = await this.#mergeBrowser(result, snap);
      if (diff(snap, doc).some((op) => readOpenedURL(op) != null))
        return;
      await this.#fromFile(file, current);
    });
  }
  async #readRefusedURLs(ops) {
    const urls = readFileURLs(ops);
    return urls.length && !await this.#strip.opensFileURLs() ? urls : [];
  }
  async #toFile(file, prev, read, commentsByTabID, gapsByWinID, by = "Auto", seen) {
    const changes = seen?.changes ?? this.#throttle.changes;
    const snap = seen?.snap ?? await this.#strip.querySnap();
    if (!snap.wins.length)
      return await this.#forgetWins(changes);
    const doc = merge(prev, snap, this.#closedComments.putBack(prev, snap, commentsByTabID), gapsByWinID);
    const text = serialize(doc);
    if (text === read.text)
      await this.#synced(read.stamp, text);
    else {
      await this.#backup(file.name, read.text);
      if (await file.readChanged(read.stamp))
        return await this.#fromFile(file, await file.readText(), "Focus", by);
      await this.#synced(await file.writeText(text), text);
      const replaced = parse(read.text);
      if (replaced.type === "Doc")
        this.#closedComments.onWrite(replaced, doc);
      await this.#throttle.onWrite();
    }
    await this.#wrote(doc, snap, changes, new Map);
  }
  async #wrote(doc, snap, changes, appliedURLsByTabID) {
    const session = readSession(doc, snap, appliedURLsByTabID);
    await this.#store.setSession("commentsByTabID", session.commentsByTabID);
    await this.#store.setSession("gapsByWinID", session.gapsByWinID);
    await this.#store.setSession("urlsByTabID", session.urlsByTabID);
    await this.#throttle.onSynced(changes);
  }
  async #synced(stamp, rawText) {
    await this.#writeStamp(stamp);
    await this.#store.setLocal("syncedHash", stamp.hash);
    await this.#store.setLocal("rawBase", rawText);
  }
  async #readBase() {
    const rawBase = await this.#store.getLocal("rawBase");
    const base = rawBase == null ? undefined : parse(rawBase);
    return base?.type === "Doc" ? base : undefined;
  }
  async #mergeBrowser(fileDoc, snap) {
    const baseDoc = snap.wins.length ? await this.#readBase() : undefined;
    if (!baseDoc) {
      const closing = readClosing(snap, fileDoc);
      return {
        doc: fileDoc,
        lost: closing.tabs.some((tab) => !isNewTab(tab.url)) ? serialize(merge(undefined, snap, new Map, new Map)) : undefined
      };
    }
    const browserDoc = merge(baseDoc, snap, this.#closedComments.putBack(baseDoc, snap, await this.#store.getSession("commentsByTabID") ?? new Map), await this.#store.getSession("gapsByWinID") ?? new Map);
    const merged = mergeThreeWay(readLines2(baseDoc, fileDoc), readLines2(fileDoc, fileDoc), readLines2(browserDoc, fileDoc));
    const result = parse(merged.lines.map((ln) => `${ln}
`).join(""));
    if (result.type === "Failed")
      return { doc: fileDoc, lost: serialize(browserDoc) };
    return {
      doc: { ...result, eol: fileDoc.eol, eof: fileDoc.eof },
      lost: merged.lost.length ? serialize(browserDoc) : undefined
    };
  }
  async #browserWins(hash) {
    return await this.#store.getLocal("rawBase") == null && await this.#store.getLocal("syncedHash") === hash;
  }
  async #keepsFile() {
    const { changes } = this.#throttle;
    if ((await this.#strip.querySnap()).wins.length)
      return false;
    await this.#forgetWins(changes);
    return true;
  }
  async #forgetWins(changes) {
    for (const key of [
      "commentsByTabID",
      "gapsByWinID",
      "urlsByTabID"
    ])
      await this.#store.setSession(key, undefined);
    await this.#store.setLocal("rawBase", undefined);
    await this.#store.setLocal("paused", undefined);
    await this.#throttle.onSynced(changes);
  }
  async #awaitsStart() {
    if (!await this.#openFile())
      return false;
    if (await this.#manualSync())
      return await this.#store.getSession("urlsByTabID") == null;
    return await this.#store.getLocal("rawBase") == null && fileAskHash(await this.#store.getSession("pendingConfirm")) == null && !await this.#store.getLocal("paused");
  }
  async #checkBrowser() {
    if (this.#checkedBrowser || this.#started)
      return;
    this.#checkedBrowser = true;
    const urlsByTabID = await this.#store.getSession("urlsByTabID");
    const gapsByWinID = await this.#store.getSession("gapsByWinID");
    if (!urlsByTabID || !gapsByWinID)
      return;
    const snap = await this.#strip.querySnap();
    if (!isNewBrowser({ urlsByTabID, gapsByWinID }, snap))
      return;
    for (const key of sessionKeys)
      await this.#store.setSession(key, undefined);
    await this.#forgetBrowser();
    await this.#ui.refreshPages();
  }
  async #forgetBrowser() {
    this.#closedComments.clear();
    await this.#store.setLocal("rawBase", undefined);
    await this.#store.setLocal("paused", undefined);
    await this.#store.setLocal("approval", undefined);
  }
  async #unlink() {
    this.#closedComments.clear();
    for (const key of linkLocalKeys)
      await this.#store.setLocal(key, undefined);
    for (const key of sessionKeys)
      await this.#store.setSession(key, undefined);
    await this.#ui.showStatus({
      filename: undefined,
      lastSyncAt: undefined,
      problems: []
    });
  }
  async #backup(filename, text) {
    if (await this.#store.getLocal("disableBackups") === true)
      return;
    if ((await this.#store.newestBackup())?.text === text)
      return;
    await this.#store.addBackup(filename, text);
  }
  async #report(outcome, problems) {
    const prev = await this.#store.getLocal("status");
    const file = await this.#openFile();
    const stat = {
      filename: file?.name,
      lastSyncAt: outcome === "Synced" ? Date.now() : outcome === "Linked" ? undefined : prev?.lastSyncAt,
      problems: [...problems]
    };
    await this.#store.setLocal("status", stat);
    await this.#ui.showStatus(stat);
  }
}
function readTabIDs(closing) {
  return closing?.tabs.map((tab) => tab.id) ?? [];
}
function toChange(change) {
  const { length: tabs } = change.tabs;
  const { length: wins } = change.wins;
  return tabs || wins ? { tabs, wins } : undefined;
}
function describeFailure(failure) {
  const op = failure.op;
  const url = readOpenedURL(op);
  return `${op.type}${url ? ` ${url}` : ""}: ${failure.msg}`;
}
function readAppliedDoc(doc, snap, urlsByTabID) {
  const applied = withURLs({
    ...snap,
    wins: snap.wins.map((win) => ({
      ...win,
      tabs: win.tabs.filter((tab) => urlsByTabID.has(tab.id))
    }))
  }, urlsByTabID);
  const session = readSession(doc, applied, new Map);
  return merge(doc, applied, session.commentsByTabID, session.gapsByWinID);
}
function readFileURLs(ops) {
  return ops.map(readOpenedURL).filter((url) => url != null).filter((url) => url.startsWith("file:"));
}
function readOpenedURL(op) {
  if (op.type === "CreateTab")
    return op.url;
  if (op.type === "CreateWin" && op.seed.type === "Open")
    return op.seed.url;
  return;
}
function countChange(change) {
  return {
    tabs: change?.tabs.length ?? 0,
    wins: change?.wins.filter((win) => !win.blank).length ?? 0
  };
}

class Lock {
  #tail = Promise.resolve();
  async run(work) {
    const prev = this.#tail;
    let release = () => {};
    this.#tail = new Promise((resolve) => release = resolve);
    try {
      await prev;
      await work();
    } finally {
      release();
    }
  }
}
function fileAskHash(pending) {
  return pending && fileSideOrigins.has(pending.origin.type) ? pending.hash : undefined;
}
function replaces(next, waiting) {
  if (cancelUnlinks(next))
    return true;
  if (next.type === "Restore" && waiting.type === "Restore")
    return next.backupID === waiting.backupID;
  return next.type === waiting.type;
}
function cancelUnlinks(origin) {
  return origin.type === "Edit" || origin.type === "FirstApply";
}
function isApproved(approval, hash, closing) {
  return approval?.hash === hash && closing.tabs.every((tab) => approval.closingTabIDs.includes(tab.id));
}
function needsRecheck(result, snap) {
  return result.type === "Failed" || readClosing(snap, result).tabs.length > 0;
}
function isNewBrowser(synced, snap) {
  return synced.urlsByTabID.size > 0 && snap.wins.length > 0 && !snap.wins.some((win) => synced.gapsByWinID.has(win.id) || win.tabs.some((tab) => synced.urlsByTabID.has(tab.id)));
}
function readsOnResume(applying, dirty) {
  return applying || !dirty;
}
function lostAccessStatus(filename, prev) {
  return {
    filename: undefined,
    lastSyncAt: prev?.lastSyncAt,
    problems: [
      {
        type: "Failure",
        msg: `Chromium dropped access to ${filename}. Open File… to allow it again.`
      }
    ]
  };
}
async function readChangedQuietly(file, stamp) {
  try {
    return await file.readChanged(stamp);
  } catch {
    return false;
  }
}
function writeScope(doc) {
  const toURL = (tab) => ({
    ...tab,
    line: { ...tab.line, text: tab.url }
  });
  return serialize({
    ...doc,
    wins: doc.wins.map((win) => ({
      ...win,
      nodes: win.nodes.map((node) => node.type === "Tab" ? toURL(node) : { ...node, tabs: node.tabs.map((tab) => toURL(tab)) })
    }))
  });
}
function readLines2(doc, like) {
  const text = serialize({ ...doc, indent: like.indent, eol: `
` });
  return text ? text.replace(/\n$/, "").split(`
`) : [];
}

// src/worker/focus-poll.ts
var focusPollMillis = 1000;
var reuseFilePolls = 10;
async function readFocusedWinID(getLastFocused) {
  try {
    const win = await getLastFocused();
    return win.focused && win.id != null ? win.id : noWinID;
  } catch {
    return noWinID;
  }
}

class FocusPoll {
  #deps;
  #lock = new Lock;
  #last;
  #running = false;
  #again = false;
  #file;
  #filePolls = 0;
  #runs = 0;
  constructor(deps) {
    this.#deps = deps;
  }
  async run() {
    this.#runs++;
    this.#file = undefined;
    this.#again = true;
    if (this.#running)
      return;
    this.#running = true;
    try {
      while (this.#again) {
        this.#again = false;
        this.#last = undefined;
        while (await this.tick())
          await this.#deps.sleep(focusPollMillis);
      }
    } catch (err) {
      this.#deps.reportError(err);
    } finally {
      this.#running = false;
    }
  }
  async tick() {
    const file = await this.#findFile();
    if (!file)
      return false;
    await this.#lock.run(async () => {
      try {
        const winID = await this.#deps.focusedWinID();
        const last = this.#last;
        this.#last = winID;
        if (last != null && winID !== last)
          return await this.#deps.onFocusChanged(winID);
        if (winID !== noWinID)
          await this.#deps.checkFile(file);
      } catch (err) {
        this.#deps.reportError(err);
      }
    });
    return true;
  }
  async onFocusEvent(winID) {
    await this.#lock.run(async () => {
      const now = winID === noWinID ? await this.#deps.focusedWinID() : winID;
      if (winID === noWinID && now === this.#last)
        return;
      this.#last = now;
      await this.#deps.onFocusChanged(now);
    });
  }
  async #findFile() {
    const kept = this.#file;
    if (kept && this.#filePolls < reuseFilePolls && await kept.hasAccess()) {
      this.#filePolls++;
      return kept;
    }
    const runs = this.#runs;
    const file = await this.#deps.autoSyncFile();
    if (runs === this.#runs) {
      this.#file = file;
      this.#filePolls = 1;
    }
    return file;
  }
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

// src/worker/notify.ts
function badgeText(stat) {
  return stat.problems.length ? String(stat.problems.length) : "";
}

// src/worker/start.ts
function startKind(reason) {
  if (reason === "update")
    return "Reload";
  if (reason === "install")
    return "Install";
  return "Startup";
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

// src/worker/windows.ts
var winTypes = [
  "normal",
  "popup",
  "panel",
  "app",
  "devtools"
];

class WinWatch {
  #deps;
  #ignored = new Set;
  #ready;
  constructor(deps) {
    this.#deps = deps;
    this.#ready = (async () => {
      for (const win of await deps.getAll())
        if (isIgnoredWin(win) && win.id != null)
          this.#ignored.add(win.id);
    })();
  }
  async onWinEvent(winID, kind) {
    if (await this.#isIgnored(winID))
      return;
    if (kind === "TabCreated")
      this.#deps.onTabCreated();
    if (kind === "WinClosing")
      this.#deps.onWinClosing();
    await this.#deps.onBrowserEvent();
  }
  async onCreated(win) {
    await this.#ready;
    if (isIgnoredWin(win)) {
      if (win.id != null)
        this.#ignored.add(win.id);
      return;
    }
    await this.#deps.onBrowserEvent();
  }
  async onRemoved(winID) {
    await this.#ready;
    const ignored = this.#ignored.delete(winID);
    if (await this.#deps.onWinRemoved(winID))
      return;
    if (!ignored)
      await this.#deps.onBrowserEvent();
  }
  async #isIgnored(winID) {
    await this.#ready;
    return this.#ignored.has(winID);
  }
}
function findLostTab(tabs, promptURL) {
  const tab = tabs[0];
  return (tab?.pendingUrl ?? tab?.url) === promptURL ? undefined : tab?.id;
}
function isIgnoredWin(win) {
  return win.type !== "normal" || win.incognito;
}

// src/worker/index.ts
var resumeDelayMillis = 500;
var store = Store.open();
var sync = new Sync(store, new ChromeStrip, { showStatus, openPrompt, showPrompt, refreshPages }, openFile);
var focusPoll = new FocusPoll({
  focusedWinID: async () => await readFocusedWinID(async () => await browser.windows.getLastFocused()),
  autoSyncFile: async () => await sync.autoSyncFile(),
  onFocusChanged: async (winID) => await sync.onFocusChanged(winID),
  checkFile: async (file) => await sync.checkFile(file),
  sleep: async (millis) => await new Promise((resolve) => setTimeout(resolve, millis)),
  reportError
});
var winWatch = new WinWatch({
  getAll: async () => await browser.windows.getAll({ windowTypes: winTypes }),
  onBrowserEvent: async () => await sync.onBrowserEvent(),
  onTabCreated: () => sync.onTabCreated(),
  onWinClosing: () => sync.onWinClosing(),
  onWinRemoved: async (winID) => await sync.onWinRemoved(winID)
});
browser.runtime.onStartup.addListener(fire(async () => await sync.start("Startup", store.clearSession())));
browser.runtime.onInstalled.addListener(fire(async (details) => await sync.start(startKind(details.reason), store.clearSession())));
browser.action.onClicked.addListener(() => void browser.runtime.openOptionsPage());
browser.runtime.onMessage.addListener(async (msg) => {
  if (!isMsg(msg))
    return;
  try {
    await onMsg(msg);
  } finally {
    focusPoll.run();
  }
});
browser.windows.onCreated.addListener(fire(async (win) => await winWatch.onCreated(win)), { windowTypes: winTypes });
browser.windows.onRemoved.addListener(fire(async (winID) => await winWatch.onRemoved(winID)), { windowTypes: winTypes });
browser.tabs.onCreated.addListener((tab) => fire(async () => await winWatch.onWinEvent(tab.windowId, "TabCreated"))());
browser.tabs.onUpdated.addListener((_tabID, change, tab) => fire(async () => {
  if (change.url != null || change.pinned != null || change.groupId != null || change.title != null)
    await winWatch.onWinEvent(tab.windowId, "Change");
})());
browser.tabs.onUpdated.addListener((tabID, change) => fire(async () => {
  if (change.url != null)
    await sync.onTabURL(tabID, change.url);
})());
browser.tabs.onRemoved.addListener((_tabID, info) => fire(async () => await winWatch.onWinEvent(info.windowId, info.isWindowClosing ? "WinClosing" : "Change"))());
browser.tabs.onMoved.addListener((_tabID, info) => fire(async () => await winWatch.onWinEvent(info.windowId, "Change"))());
browser.tabs.onAttached.addListener((_tabID, info) => fire(async () => await winWatch.onWinEvent(info.newWindowId, "Change"))());
browser.tabs.onDetached.addListener((_tabID, info) => fire(async () => await winWatch.onWinEvent(info.oldWindowId, "Change"))());
browser.tabs.onReplaced.addListener((addedTabID) => fire(async () => {
  const tab = await browser.tabs.get(addedTabID);
  await winWatch.onWinEvent(tab.windowId, "Change");
})());
for (const ev of [
  browser.tabGroups.onCreated,
  browser.tabGroups.onRemoved,
  browser.tabGroups.onMoved
])
  ev.addListener((group) => fire(async () => await winWatch.onWinEvent(group.windowId, "Change"))());
browser.tabGroups.onUpdated.addListener((group) => fire(async () => await winWatch.onWinEvent(group.windowId, "Change"))());
browser.windows.onFocusChanged.addListener(fire(async (winID) => await focusPoll.onFocusEvent(winID)));
setTimeout(fire(async () => {
  try {
    await sync.resume();
  } finally {
    focusPoll.run();
  }
}), resumeDelayMillis);
async function onMsg(msg) {
  switch (msg.type) {
    case "Picked":
      return await sync.switchFile();
    case "Regranted":
      return await sync.regranted();
    case "Unlink":
      await sync.unlinkFile();
      return await refreshPages();
    case "Read":
      return await sync.read();
    case "Write":
      return await sync.write();
    case "EndManualSync":
      await sync.endManualSync();
      return await refreshPages();
    case "Restore":
      return await sync.restore(msg.backupID);
    case "ClearBackups":
      return await sync.clearBackups();
    case "ShowQuestion":
      return await sync.showQuestion();
    case "ConfirmAnswer":
      await sync.answer(msg.key, msg.ok);
      return await refreshPages();
    case "Status":
      return;
  }
}
async function openFile() {
  const handle = await store.getLocal("handle");
  if (!handle)
    return;
  return {
    name: handle.name,
    hasAccess: async () => await hasAccess(handle),
    readChanged: async (stamp) => await readFileChanged(handle, stamp),
    readText: async () => await readFileText(handle),
    writeText: async (text) => await writeFileText(handle, text)
  };
}
async function showStatus(stat) {
  await browser.action.setBadgeText({ text: badgeText(stat) });
  await browser.action.setBadgeBackgroundColor({ color: "#c5221f" });
  await sendMsg({ type: "Status", status: stat });
}
async function refreshPages() {
  await sendMsg({
    type: "Status",
    status: await store.getLocal("status") ?? {
      filename: undefined,
      lastSyncAt: undefined,
      problems: []
    }
  });
}
async function openPrompt() {
  const win = await browser.windows.create({
    url: browser.runtime.getURL("prompt.html"),
    type: "popup",
    width: 520,
    height: 560
  });
  await refreshPages();
  return win?.id;
}
async function showPrompt(winID, reask) {
  try {
    const url = browser.runtime.getURL("prompt.html");
    const win = await browser.windows.get(winID, { populate: true });
    const lostTabID = findLostTab(win.tabs ?? [], url);
    if (lostTabID != null)
      await browser.tabs.update(lostTabID, { url });
    if (reask === "Focus")
      await browser.windows.update(winID, { focused: true });
  } catch {
    return false;
  }
  await refreshPages();
  return true;
}

//# debugId=5A2FB4564979F23064756E2164756E21
//# sourceMappingURL=index.js.map
