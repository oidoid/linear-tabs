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
function isLikeHost(word) {
  return /[^.\s]\.[^.\s]/.test(word);
}

// src/worker/browser-state.ts
class ChromeStrip {
  async querySnap() {
    const [wins, groups] = await Promise.all([
      browser.windows.getAll({ populate: true, windowTypes: ["normal"] }),
      browser.tabGroups.query({})
    ]);
    const normal = wins.filter((win) => !win.incognito);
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
              title: tab.title ?? "",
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
function tabsOf(win) {
  return win.nodes.flatMap((node) => node.type === "Tab" ? [node] : node.tabs);
}
function groupsOf(doc) {
  return doc.wins.flatMap((win) => win.nodes.filter((node) => node.type === "Group" && !node.pinned));
}
function cleanName(text) {
  return text.replace(/[\r\n\t]/g, " ").trim();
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
      const sameName = cleanName(group.name) === cleanName(groupSnap.title);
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
        const index = leftovers.findIndex((groupSnap) => !sameName || cleanName(groupSnap.title) === cleanName(group.name));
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
    const name = cleanName(group.name);
    if (groupSnap ? cleanName(groupSnap.title) === name : name === "")
      continue;
    ops.push({
      type: "SetGroupTitle",
      group: groupRefs.get(group),
      title: name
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
function readOtherChanges(snap, doc, ops) {
  let pins = 0;
  let groups = 0;
  for (const op of ops) {
    if (op.type === "SetPinned" && typeof op.tab === "number")
      pins++;
    else if (op.type === "Group")
      groups += op.tabs.length;
    else if (op.type === "Ungroup")
      groups += op.tabIDs.length;
    else if (op.type === "SetGroupTitle")
      groups++;
  }
  return { moves: countMoves(snap, doc), pins, groups };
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

// src/core/execute.ts
var maxPasses = 3;
var retryDelayMillis = 200;
async function apply(doc, strip) {
  let ops = diff(await strip.querySnap(), doc);
  const closable = new Set(ops.flatMap((op) => op.type === "CloseTabs" ? op.tabs.filter((tab) => typeof tab === "number") : []));
  const plan = async () => diff(await strip.querySnap(), doc).flatMap((op) => {
    if (op.type !== "CloseTabs")
      return [op];
    const tabs = op.tabs.filter((tab) => typeof tab !== "number" || closable.has(tab));
    return tabs.length ? [{ ...op, tabs }] : [];
  });
  let failures = [];
  for (let pass = 0;pass < maxPasses; pass++) {
    if (pass) {
      if (failures.length)
        await new Promise((resolve) => setTimeout(resolve, retryDelayMillis));
      ops = await plan();
    }
    if (!ops.length)
      return [];
    failures = await execute(ops, strip);
  }
  if (failures.length)
    return failures;
  return (await plan()).map((op) => ({
    op,
    msg: `still doesn't match the file after ${maxPasses} tries`
  }));
}
async function execute(ops, strip) {
  const ids = {};
  const failures = [];
  for (const op of ops) {
    try {
      await runOp(op, strip, ids);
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
async function runOp(op, strip, ids) {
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
      return;
    }
    case "CreateTab":
      ids[op.tab] = await strip.createTab(id(op.win), openURL(op.url));
      return;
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
  #errors = [];
  #wins = [];
  #gap = [];
  #nodes = [];
  #ctx = { type: "Top" };
  constructor(lines) {
    this.#lines = lines;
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
    const tabLine = readTabLine(ln.line.text);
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
    const tabLine = readTabLine(ln.rawText);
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
      this.#report(ctx.heading, "E1", `group "${ctx.name}" has no indented tab after it${hint}`);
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
function readGroupName(raw) {
  return trimEnd(raw).replace(/\\(.)/gs, "$1");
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
    const blank = /^[ \t]*$/.test(rawText);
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
function readTabLine(text) {
  const word = firstWord(text);
  if (!isURL(word))
    return;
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
  const titles = new Map(snap.groups.map((group) => [group.id, cleanName(group.title)]));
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
function readSession(doc, snap) {
  const matching = match(doc, snap);
  const commentsByTabID = new Map;
  for (const [tab, tabSnap] of matching.tabs)
    commentsByTabID.set(tabSnap.id, tab.comments);
  const urlsByTabID = new Map;
  for (const tabSnap of matching.tabs.values())
    urlsByTabID.set(tabSnap.id, tabSnap.url);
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
  let text = name.replaceAll("\\", "\\\\");
  const word = /^[^ \t]*/.exec(text)[0];
  if (isURL(word))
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
  const name = cleanName(title);
  return name ? `${url} ${name}` : url;
}
function writeTab(tabSnap, indentLvl, unit, prev, comments) {
  const title = cleanName(tabSnap.title);
  const indent = unit.repeat(indentLvl);
  const kept = prev && sameTabURL(prev.tab.url, tabSnap.url) && prev.tab.title === title;
  const line = kept ? {
    indent: prev.indentLvl === indentLvl ? prev.tab.line.indent : indent,
    text: prev.tab.line.text
  } : { indent, text: tabLineText(tabSnap.url, tabSnap.title) };
  return {
    type: "Tab",
    line,
    url: tabSnap.url,
    title,
    comments: (comments ?? prev?.tab.comments ?? []).map((comment) => writeComment(comment, indentLvl + 1, unit))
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
  const matchedTabs = new Set(matching.tabs.values());
  const docWinBySnap = new Map([...matching.wins].map(([win, snapWin]) => [snapWin, win]));
  const blocks = [];
  for (const win of doc.wins) {
    const snapWin = matching.wins.get(win);
    const lines = snapWin ? reusedWin(snap, win, snapWin, matching.tabs, matchedTabs) : newWin(win);
    blocks.push(lines);
  }
  let at = 0;
  const placed = [];
  for (const snapWin of snap.wins) {
    const win = docWinBySnap.get(snapWin);
    if (win)
      at = doc.wins.indexOf(win) + 1;
    else
      placed.push({ after: at, lines: closingWin(snap, snapWin) });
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
function reusedWin(snap, win, snapWin, tabMatches, matchedTabs) {
  const active = snapWin.tabs.find((tab) => tab.id === snapWin.activeTabID) ?? snapWin.tabs[0];
  const after = new Map;
  const before = new Map;
  const add = (map, key, lines) => void map.set(key, [...map.get(key) ?? [], ...lines]);
  const blockedInFile = new Set;
  for (const node of win.nodes)
    if (node.type === "Group")
      for (const tab of node.tabs) {
        const snapTab = tabMatches.get(tab);
        if (snapTab)
          blockedInFile.add(snapTab);
      }
  const tabs = snapWin.tabs;
  for (let at = 0;at < tabs.length; ) {
    const tab = tabs[at];
    if (matchedTabs.has(tab)) {
      at++;
      continue;
    }
    const key = blockKey(tab);
    let end = at + 1;
    while (end < tabs.length && !matchedTabs.has(tabs[end]) && blockKey(tabs[end]) === key)
      end++;
    const run = tabs.slice(at, end);
    const mates = key == null ? [] : tabs.filter((other) => blockKey(other) === key && matchedTabs.has(other) && blockedInFile.has(other));
    const prevMate = mates.findLast((mate) => tabs.indexOf(mate) < at);
    const nextMate = mates.find((mate) => tabs.indexOf(mate) >= end);
    const indentLvl = key == null ? 1 : 2;
    const lines = run.map((closing) => closingTab(snapWin, closing, indentLvl));
    if (prevMate)
      add(after, prevMate, lines);
    else if (nextMate)
      add(before, nextMate, lines);
    else {
      const prev = tabs.slice(0, at).findLast((other) => matchedTabs.has(other));
      add(after, prev, key == null ? lines : [closingGroup(snap, tab), ...lines]);
    }
    at = end;
  }
  const lines = [
    {
      mark: " ",
      indent: "",
      kind: "Window",
      text: `Window - ${active ? cleanName(active.title) || active.url : ""}`
    },
    ...after.get(undefined) ?? []
  ];
  const pushTab = (text, snapTab, indentLvl) => {
    if (snapTab)
      lines.push(...before.get(snapTab) ?? []);
    lines.push(fileTab(text, snapTab ? " " : "+", indentLvl));
    if (snapTab)
      lines.push(...after.get(snapTab) ?? []);
  };
  for (const node of win.nodes) {
    if (node.type === "Tab") {
      pushTab(node.line.text, tabMatches.get(node), 1);
      continue;
    }
    const opens = node.tabs.every((tab) => !tabMatches.has(tab));
    lines.push(fileGroup(node.pinned, node.heading?.text, node.name, opens));
    for (const tab of node.tabs)
      pushTab(tab.line.text, tabMatches.get(tab), 2);
  }
  return lines;
}
function blockKey(tab) {
  return tab.pinned ? "pin" : tab.groupID !== noGroupID ? `${tab.groupID}` : undefined;
}
function closingGroup(snap, tab) {
  const title = snap.groups.find((group) => group.id === tab.groupID)?.title ?? "";
  return {
    mark: "-",
    indent: unit,
    kind: "Group",
    text: tab.pinned ? "pin" : escapeGroupName(cleanName(title))
  };
}
function newWin(win) {
  const first = tabsOf(win)[0];
  const lines = [
    {
      mark: "+",
      indent: "",
      kind: "Window",
      text: `Window - ${first ? first.title || first.url : ""}`
    }
  ];
  for (const node of win.nodes) {
    if (node.type === "Tab") {
      lines.push(fileTab(node.line.text, "+", 1));
      continue;
    }
    lines.push(fileGroup(node.pinned, node.heading?.text, node.name, true));
    for (const tab of node.tabs)
      lines.push(fileTab(tab.line.text, "+", 2));
  }
  return lines;
}
function closingWin(snap, snapWin) {
  const active = snapWin.tabs.find((tab) => tab.id === snapWin.activeTabID) ?? snapWin.tabs[0];
  const lines = [
    {
      mark: "-",
      indent: "",
      kind: "Window",
      text: `Window - ${active ? cleanName(active.title) || active.url : ""}`,
      winID: snapWin.id
    }
  ];
  let block;
  for (const tab of snapWin.tabs) {
    const key = blockKey(tab);
    if (key !== block && key != null)
      lines.push(closingGroup(snap, tab));
    block = key;
    lines.push(closingTab(snapWin, tab, key == null ? 1 : 2));
  }
  return lines;
}
function closingTab(snapWin, tab, indentLvl) {
  return {
    mark: "-",
    indent: unit.repeat(indentLvl),
    kind: "Tab",
    text: tabLineText(tab.url, tab.title),
    winID: snapWin.id,
    tabID: tab.id
  };
}
function fileTab(text, mark, indentLvl) {
  return { mark, indent: unit.repeat(indentLvl), kind: "Tab", text: text.trim() };
}
function fileGroup(pinned, heading, name, opens) {
  return {
    mark: opens ? "+" : " ",
    indent: unit,
    kind: "Group",
    text: heading?.trim() ?? (pinned ? "pin" : escapeGroupName(name))
  };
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

// src/core/schedule.ts
var debounceMillis = 500;
var minWriteGapMillis = 1000;
function nextFlushAt(now, lastWriteAt, lastEventAt, focus) {
  if (lastEventAt == null)
    return;
  if (focus === "Lost")
    return now;
  return Math.max(lastEventAt + debounceMillis, (lastWriteAt ?? -Infinity) + minWriteGapMillis);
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
  const fileHunks = readHunks(bases, readUnits(file));
  const lost = [];
  const stayed = [];
  const kept = [];
  let droppedTo = -1;
  for (const hunk of readHunks(bases, readUnits(browser2))) {
    const same = fileHunks.some((fileHunk) => sameHunk(fileHunk, hunk));
    if (!same && !(hunk.lo < droppedTo && hunk.hi > hunk.lo) && !fileHunks.some((fileHunk) => clashes(fileHunk, hunk))) {
      kept.push(hunk);
      continue;
    }
    if (!same)
      droppedTo = Math.max(droppedTo, hunk.span);
    for (let i = hunk.lo;i < hunk.hi; i++)
      stayed.push(tabKeyOf(bases[i]));
    if (same)
      continue;
    if (!titlesOnly(bases.slice(hunk.lo, hunk.hi), hunk.units))
      lost.push({
        base: bases.slice(hunk.lo, hunk.hi).flat(),
        browser: hunk.units.flat()
      });
  }
  for (const hunk of kept)
    hunk.units = hunk.units.filter((unit) => {
      const at = stayed.indexOf(tabKeyOf(unit));
      if (at < 0 || !isTab(unit[0]))
        return true;
      stayed.splice(at, 1);
      lost.push({ base: [], browser: unit });
      return false;
    });
  const hunks = [
    ...fileHunks.map((hunk) => ({ hunk, side: 0 })),
    ...kept.map((hunk) => ({ hunk, side: 1 }))
  ].sort((l, r) => l.hunk.lo - r.hunk.lo || Number(l.hunk.hi > l.hunk.lo) - Number(r.hunk.hi > r.hunk.lo) || l.side - r.side);
  const lines = [];
  let at = 0;
  for (const { hunk } of hunks) {
    lines.push(...bases.slice(at, hunk.lo).flat(), ...hunk.units.flat());
    at = Math.max(at, hunk.hi);
  }
  lines.push(...bases.slice(at).flat());
  return { lines, lost };
}
function readUnits(lines) {
  const units = [];
  for (let i = 0;i < lines.length; i++) {
    const unit = [lines[i]];
    if (isTab(lines[i])) {
      const lvl = readIndentLvl(lines[i]);
      while (i + 1 < lines.length && !isBlank(lines[i + 1]) && readIndentLvl(lines[i + 1]) > lvl)
        unit.push(lines[++i]);
    }
    units.push(unit);
  }
  return units;
}
function readHunks(bases, news) {
  const hunks = [];
  let i = 0;
  let j = 0;
  for (const [baseAt, newAt] of [
    ...commonLines(bases.map((unit) => keyOf2(unit)), news.map((unit) => keyOf2(unit))),
    [bases.length, news.length]
  ]) {
    pushRun(hunks, bases, i, baseAt, news.slice(j, newAt));
    i = baseAt + 1;
    j = newAt + 1;
  }
  return hunks;
}
function pushRun(hunks, bases, lo, hi, units) {
  let i = lo;
  let j = 0;
  for (const [baseAt, newAt] of [
    ...commonLines(bases.slice(lo, hi).map(kindOf), units.map(kindOf)).map(([baseAt, newAt]) => [lo + baseAt, newAt]),
    [hi, units.length]
  ]) {
    for (;i < baseAt; i++)
      hunks.push(readHunk(bases, i, i + 1, []));
    if (j < newAt)
      hunks.push(readHunk(bases, i, i, units.slice(j, newAt)));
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
      if (isHeading(bases, k))
        span = Math.max(span, groupEnd(bases, k));
  }
  return { lo, hi, units, span };
}
function clashes(fileHunk, hunk) {
  if (continues(fileHunk, hunk) || continues(hunk, fileHunk))
    return true;
  const fileInserts = fileHunk.lo === fileHunk.hi;
  const inserts = hunk.lo === hunk.hi;
  if (fileInserts && inserts)
    return false;
  if (fileInserts)
    return hunk.lo < fileHunk.lo && fileHunk.lo < hunk.span;
  if (inserts)
    return fileHunk.lo < hunk.lo && hunk.lo < fileHunk.span;
  return fileHunk.lo < hunk.span && hunk.lo < fileHunk.span;
}
function continues(hunk, other) {
  const deletes = !other.units.length || other.span > other.hi;
  const first = hunk.units[0]?.[0];
  return deletes && other.hi > other.lo && hunk.lo === other.span && first != null && readIndentLvl(first) >= 1;
}
function sameHunk(l, r) {
  return l.lo === r.lo && l.hi === r.hi && l.units.length === r.units.length && l.units.every((unit, i) => keyOf2(unit) === keyOf2(r.units[i]));
}
function titlesOnly(olds, news) {
  return olds.length === news.length && olds.every((unit, i) => keyOf2(unit, true) === keyOf2(news[i], true));
}
function keyOf2(unit, untitled = false) {
  const [first, ...rest] = unit;
  const head = untitled && isTab(first) ? /^\s*\S+/.exec(first)[0] : first;
  return [head, ...rest].join(`
`);
}
function tabKeyOf(unit) {
  return unit[0].trimStart();
}
function isHeading(units, k) {
  const ln = units[k][0];
  if (isBlank(ln)) {
    const next = units[k + 1]?.[0];
    return next != null && !isBlank(next) && readIndentLvl(next) >= 1;
  }
  return readIndentLvl(ln) === 0 && !isTab(ln);
}
function groupEnd(units, k) {
  let end = k + 1;
  while (end < units.length && !isBlank(units[end][0]) && readIndentLvl(units[end][0]) >= 1)
    end++;
  return end;
}
function kindOf(unit) {
  const ln = unit[0];
  return isBlank(ln) ? "Blank" : isTab(ln) ? "Tab" : "Heading";
}
function isTab(ln) {
  const word = /^\s*(\S+)/.exec(ln)?.[1];
  return word != null && isURL(word);
}
function isBlank(ln) {
  return !ln.trim();
}

// src/worker/confirm-scope.ts
function confirmScope(confirmation) {
  const { lines, ...rest } = confirmation;
  return JSON.stringify({
    ...rest,
    lines: lines.filter((ln) => ln.mark !== " ").map((ln) => ({
      mark: ln.mark,
      kind: ln.kind,
      text: ln.mark === "-" && ln.kind !== "Gap" && ln.kind !== "Text" ? undefined : ln.text,
      winID: "winID" in ln ? ln.winID : undefined,
      tabID: "tabID" in ln ? ln.tabID : undefined
    }))
  });
}

// src/worker/sync.ts
var settleMillis = 1000;
var parseRecheckMillis = 300;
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
  dontAskBigApplies: "Setting",
  firstApplyPending: "Link",
  disableBackups: "Setting",
  manualSyncOnly: "Setting",
  status: "Link",
  approval: "Link",
  syncing: "Session",
  applying: "Session",
  dirty: "Session",
  lastEventAt: "Session",
  lastWriteAt: "Session",
  paused: "Session",
  pendingConfirm: "Session",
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
  #timer;
  #focusedWinID;
  #askedStamp;
  #stamp;
  #lastCreatedAt = 0;
  #changes = 0;
  #started = false;
  #worked = false;
  #settling = 0;
  #browserStarted = false;
  constructor(store, strip, ui, openFile, recheckMillis = parseRecheckMillis, restoreSettleMillis = settleMillis) {
    this.#store = store;
    this.#strip = strip;
    this.#ui = ui;
    this.#openFile = openFile;
    this.#parseRecheckMillis = recheckMillis;
    this.#settleMillis = restoreSettleMillis;
  }
  async readFromFile(force, reask = "Focus", by = "Auto", sides = "Merge") {
    await this.#locked(async () => await this.#readFile(force, reask, by, sides));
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
      for (const key of [
        "commentsByTabID",
        "gapsByWinID",
        "urlsByTabID",
        "paused",
        "pendingConfirm"
      ])
        await this.#store.setSession(key, undefined);
      await this.#store.setLocal("rawBase", undefined);
      const file = await this.#accessFile();
      if (!file)
        return;
      const current = await file.readText();
      await this.#store.setLocal("approval", undefined);
      const blank = /^\s*$/.test(current.text);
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
    await this.#locked(async () => {
      const backup = await this.#store.getBackup(backupID);
      const file = await this.#accessFile();
      if (!backup || !file)
        return;
      const parsed = parse(backup.text);
      const doc = parsed.type === "Doc" ? parsed : undefined;
      const snap = await this.#strip.querySnap();
      const closing = doc && readClosing(snap, doc);
      const opening = doc && readOpening(snap, doc);
      if (!asksFirst("Restore", {
        closing: countChange(closing),
        opening: countChange(opening),
        ops: doc ? diff(snap, doc).length : 0
      }, await this.#askSettings()))
        return await this.#writeBackup(backupID, readTabIDs(closing));
      const confirmation = {
        hash: await hash(backup.text),
        closing: closing && toChange(closing),
        opening: opening && toChange(opening),
        lines: doc ? listChanges(snap, doc) : [],
        firstApply: undefined,
        origin: {
          type: "Restore",
          backupID,
          savedAt: backup.savedAt,
          filename: file.name,
          parses: doc != null,
          backsUp: await this.#store.getLocal("disableBackups") !== true
        },
        closingTabIDs: readTabIDs(closing)
      };
      await this.#ask(confirmation, "Focus");
    });
  }
  async clearBackups() {
    await this.#locked(async () => await this.#askClear(undefined));
  }
  async #askClear(answeredHash) {
    const backups = await this.#store.queryBackups();
    if (!backups.length)
      return;
    const none = { tabs: 0, wins: 0 };
    if (!asksFirst("ClearBackups", { closing: none, opening: none, ops: 0 }, await this.#askSettings()))
      return await this.#store.clearBackups();
    const hash2 = await hash(`ClearBackups ${backups.map((backup) => backup.id).join(" ")}`);
    if (hash2 === answeredHash)
      return await this.#store.clearBackups();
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
        return await this.#readFile("Force", "Focus", { origin: origin.type, approved: approval }, "Merge");
      if (origin.type === "Write")
        return await this.#write(hash);
      if (origin.type === "Restore")
        return await this.#writeBackup(origin.backupID, pending.closingTabIDs);
      if (origin.type === "ClearBackups")
        return await this.#askClear(hash);
      await this.#store.setLocal("approval", approval);
      await this.#readFile("Force", "Focus", "Auto", "Merge");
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
    await this.#store.setSession("pendingConfirm", confirmation);
    if (winID != null) {
      const same = pending?.origin.type === confirmation.origin.type && pending.hash === confirmation.hash;
      if (await this.#ui.showPrompt(winID, same ? reask : "Focus"))
        return;
      await this.#store.setSession("promptWinID", undefined);
      if (pending)
        return await this.#cancel(pending);
    }
    await this.#store.setSession("promptWinID", await this.#ui.openPrompt());
  }
  async #cancel(confirmation) {
    if (confirmation.origin.type === "Edit" || confirmation.origin.type === "FirstApply")
      return await this.#unlink();
    await this.#store.setSession("pendingConfirm", undefined);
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
    this.#changes++;
    await this.#store.setSession("dirty", true);
    await this.#store.setSession("lastEventAt", Date.now());
    await this.#schedule("Kept");
  }
  async onTabURL(tabID, url) {
    const parsed = parseURL(url);
    if (parsed == null)
      return;
    await this.#lock.run(async () => {
      const urls = await this.#store.getSession("urlsByTabID");
      if (urls)
        await this.#store.setSession("urlsByTabID", new Map(urls).set(tabID, parsed));
    });
  }
  onTabCreated() {
    this.#lastCreatedAt = Date.now();
  }
  async onFocusChanged(winID) {
    const prev = this.#focusedWinID;
    this.#focusedWinID = winID;
    if (this.#settling > 0 || await this.#manualSync())
      return;
    if (winID === noWinID)
      return await this.#schedule("Lost");
    await this.readFromFile("IfChanged", prev == null || prev === noWinID ? "Focus" : "Check");
  }
  async autoSyncFile() {
    if (await this.#manualSync())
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
    if (this.#settling > 0)
      return;
    if (!await readChangedQuietly(file, await this.#readStamp()))
      return;
    const asked = this.#askedStamp;
    if (asked && !await readChangedQuietly(file, asked) && await this.#holds(asked.hash))
      return;
    if (await this.#manualSync())
      return;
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
      manualSync = await this.#manualSync();
      if (kind !== "Install" || manualSync)
        await this.#settle();
    } finally {
      this.#settling--;
    }
    if (kind === "Install" && !manualSync)
      return await this.readFromFile("Force");
    if (kind === "Reload" && this.#browserStarted)
      return;
    if (manualSync)
      return await this.#locked(async () => await this.#matchFile(undefined));
    if (kind === "Reload")
      return await this.readFromFile("Force");
    await this.readFromFile("Force", "Focus", "Auto", "FileWins");
  }
  async #settle() {
    const startedAt = Date.now();
    this.#lastCreatedAt = startedAt;
    this.#settling++;
    try {
      for (;; ) {
        const now = Date.now();
        if (now - this.#lastCreatedAt >= this.#settleMillis || now - startedAt >= this.#settleMillis * 10)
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
      const kept = forgetStaleTabs({
        commentsByTabID: await this.#store.getSession("commentsByTabID") ?? new Map,
        urlsByTabID: await this.#store.getSession("urlsByTabID") ?? new Map
      }, await this.#strip.querySnap());
      await this.#store.setSession("commentsByTabID", kept.commentsByTabID);
      await this.#store.setSession("urlsByTabID", kept.urlsByTabID);
    });
    if (await this.#manualSync()) {
      await this.#store.setSession("applying", false);
      return;
    }
    const dirty = await this.#store.getSession("dirty") === true;
    if (!this.#worked && await this.#store.getSession("syncing")) {
      const applying = await this.#store.getSession("applying") === true;
      await this.#store.setSession("applying", false);
      if (readsOnResume(applying, dirty))
        return await this.readFromFile("Force");
    }
    if (dirty)
      await this.#schedule("Kept");
  }
  async flush() {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    if (this.#settling > 0)
      return;
    await this.#locked(async () => {
      if (this.#settling > 0)
        return;
      if (await this.#manualSync())
        return;
      if (!await this.#store.getSession("dirty"))
        return;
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
      if (await this.#store.getSession("paused"))
        return;
      const parsed = parse(current.text);
      await this.#toFile(file, parsed.type === "Doc" ? parsed : undefined, current, await this.#store.getSession("commentsByTabID") ?? new Map, await this.#store.getSession("gapsByWinID") ?? new Map);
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
  async #schedule(focus) {
    const now = Date.now();
    const at = nextFlushAt(now, await this.#store.getSession("lastWriteAt"), await this.#store.getSession("dirty") ? await this.#store.getSession("lastEventAt") : undefined, focus);
    if (at == null)
      return;
    if (at <= now)
      return await this.flush();
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => void this.flush(), at - now);
  }
  async #locked(work) {
    this.#worked = true;
    await this.#lock.run(async () => {
      await this.#store.setSession("syncing", true);
      try {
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
  async #readFile(force, reask, by, sides) {
    const file = await this.#accessFile();
    if (!file)
      return;
    if (force === "IfChanged" && !await file.readChanged(await this.#store.getLocal("stamp")))
      return;
    await this.#fromFile(file, await file.readText(), reask, by, sides);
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
    const session = readSession(parsed, await this.#strip.querySnap());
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
    const changes = this.#changes;
    const snap = await this.#strip.querySnap();
    const doc = merge(parsed.type === "Doc" ? parsed : undefined, snap, await this.#store.getSession("commentsByTabID") ?? new Map, await this.#store.getSession("gapsByWinID") ?? new Map);
    const text = serialize(doc);
    const hash2 = await hash(`Write
${current.stamp.hash}
${text}`);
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
      await this.#store.setSession("lastWriteAt", Date.now());
    }
    await this.#store.setSession("paused", false);
    await this.#wrote(doc, snap, changes);
    await this.#report("Synced", []);
  }
  async #fromFile(file, current, reask = "Focus", by = "Auto", sides = "Merge") {
    if (sides === "FileWins")
      await this.#store.setLocal("rawBase", undefined);
    let result = parse(current.text);
    for (let i = 0;i < maxParseRechecks; i++) {
      if (!needsRecheck(result, await this.#strip.querySnap()))
        break;
      await new Promise((resolve) => setTimeout(resolve, this.#parseRecheckMillis));
      if (!await file.readChanged(current.stamp))
        break;
      current = await file.readText();
      result = parse(current.text);
    }
    if (result.type === "Failed") {
      await this.#dropFileAsk();
      await this.#writeStamp(current.stamp);
      await this.#store.setSession("paused", true);
      const lines = current.text.split(/\r?\n/);
      return await this.#report("NotSynced", result.errors.map((err) => ({
        type: "Parse",
        ...err,
        text: lines[err.line - 1] ?? ""
      })));
    }
    await this.#store.setSession("paused", false);
    const snap = await this.#strip.querySnap();
    const firstApply = await this.#store.getLocal("firstApplyPending") === true;
    const { doc, lost } = sides === "Merge" && by === "Auto" && !firstApply ? await this.#mergeBrowser(result, snap) : { doc: result, lost: undefined };
    const closing = readClosing(snap, doc);
    const opening = readOpening(snap, doc);
    const ops = diff(snap, doc);
    const origin = by !== "Auto" ? by.origin : firstApply ? "FirstApply" : "Edit";
    const approval = by === "Auto" ? await this.#store.getLocal("approval") : by.approved;
    const approved = isApproved(approval, current.stamp.hash, closing);
    if (asksFirst(origin, {
      closing: countChange(closing),
      opening: countChange(opening),
      ops: ops.length
    }, await this.#askSettings()) && !approved) {
      const confirmation = {
        hash: current.stamp.hash,
        closing: toChange(closing),
        opening: toChange(opening),
        lines: listChanges(snap, doc),
        firstApply: origin === "Edit" ? undefined : { filename: file.name, ...readOtherChanges(snap, doc, ops) },
        origin: { type: origin, filename: file.name },
        closingTabIDs: readTabIDs(closing)
      };
      this.#askedStamp = current.stamp;
      return await this.#ask(confirmation, reask);
    }
    await this.#dropFileAsk();
    if (lost != null)
      await this.#backup(file.name, lost);
    if (origin === "EndManualSync")
      await this.#store.setLocal("manualSyncOnly", false);
    await this.#store.setLocal("firstApplyPending", false);
    await this.#store.setLocal("approval", undefined);
    await this.#store.setSession("applying", true);
    let failures;
    try {
      failures = await apply(doc, this.#strip);
    } finally {
      await this.#store.setSession("applying", false);
    }
    if (failures.length) {
      await this.#synced(current.stamp, current.text);
      const changes = this.#changes;
      await this.#wrote(doc, await this.#strip.querySnap(), changes);
    } else {
      const session = readSession(doc, await this.#strip.querySnap());
      await this.#toFile(file, doc, current, session.commentsByTabID, session.gapsByWinID, by);
    }
    await this.#report("Synced", failures.map((failure) => ({
      type: "Failure",
      msg: describeFailure(failure)
    })));
  }
  async #toFile(file, prev, read, commentsByTabID, gapsByWinID, by = "Auto") {
    const changes = this.#changes;
    const snap = await this.#strip.querySnap();
    const doc = merge(prev, snap, commentsByTabID, gapsByWinID);
    const text = serialize(doc);
    if (text === read.text)
      await this.#synced(read.stamp, text);
    else {
      if (await file.readChanged(read.stamp))
        return await this.#fromFile(file, await file.readText(), "Focus", by);
      await this.#backup(file.name, read.text);
      await this.#synced(await file.writeText(text), text);
      await this.#store.setSession("lastWriteAt", Date.now());
    }
    await this.#wrote(doc, snap, changes);
  }
  async #wrote(doc, snap, changes) {
    const session = readSession(doc, snap);
    await this.#store.setSession("commentsByTabID", session.commentsByTabID);
    await this.#store.setSession("gapsByWinID", session.gapsByWinID);
    await this.#store.setSession("urlsByTabID", session.urlsByTabID);
    if (changes !== this.#changes)
      return;
    await this.#store.setSession("dirty", false);
    await this.#store.setSession("lastEventAt", undefined);
  }
  async #synced(stamp, rawText) {
    await this.#writeStamp(stamp);
    await this.#store.setLocal("rawBase", rawText);
  }
  async #mergeBrowser(fileDoc, snap) {
    const rawBase = await this.#store.getLocal("rawBase");
    const baseDoc = rawBase == null ? undefined : parse(rawBase);
    if (baseDoc?.type !== "Doc")
      return { doc: fileDoc, lost: undefined };
    const browserDoc = merge(baseDoc, snap, await this.#store.getSession("commentsByTabID") ?? new Map, await this.#store.getSession("gapsByWinID") ?? new Map);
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
  async #unlink() {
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
  const url = op.type === "CreateTab" ? op.url : op.type === "CreateWin" && op.seed.type === "Open" ? op.seed.url : undefined;
  if (url?.startsWith("file:"))
    return `couldn't open ${url}: turn on "Allow access to file URLs" in Linear ` + `Tabs' extension settings (${failure.msg})`;
  return `${op.type}${url ? ` ${url}` : ""}: ${failure.msg}`;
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
function isApproved(approval, hash, closing) {
  return approval?.hash === hash && closing.tabs.every((tab) => approval.closingTabIDs.includes(tab.id));
}
function needsRecheck(result, snap) {
  return result.type === "Failed" || readClosing(snap, result).tabs.length > 0;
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
function isIgnoredWin(win) {
  return win.type !== "normal" || win.incognito;
}

// src/worker/index.ts
var resumeDelayMillis = 500;
var store = Store.open();
var sync = new Sync(store, new ChromeStrip, { showStatus, openPrompt, showPrompt }, openFile);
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
browser.tabs.onRemoved.addListener((_tabID, info) => fire(async () => await winWatch.onWinEvent(info.windowId, "Change"))());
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
    if (reask === "Focus")
      await browser.windows.update(winID, { focused: true });
    else
      await browser.windows.get(winID);
  } catch {
    return false;
  }
  await refreshPages();
  return true;
}

//# debugId=51457DD36D1D290664756E2164756E21
//# sourceMappingURL=index.js.map
