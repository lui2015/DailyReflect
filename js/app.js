import {
  BUILTIN_SECTIONS,
  TABS,
  bodyLines,
  clampText,
  defaultState,
  frameBox,
  graphemes,
  resizeFrame,
  rotationFrom,
  moveItem,
  MY_TOOLS_VIEW,
  normalizeCategory,
  normalizeNavChildren,
  normalizeNavColor,
  normalizeNavItem,
  normalizeNavItems,
  normalizeTool,
  normalizeUrl,
  parseStored,
  tabForTime,
  validatePeriods,
} from "./logic.js";
import { createStore } from "./store.js";
import { api } from "./api.js";

let store = createStore(window.localStorage);
const TITLE_MAX = 40;
const BODY_MAX = 5000;
const TODO_MAX = 200;
const EMBED_WAIT = 12000;
const ALL_TOOLS_TAB = "all-tools";
const EXTERNAL_TOOLS_TAB = "external-tools";

const session = {
  view: "cover",
  section: "reflect",
  subSection: null,
  categoryFilter: "all",
  tab: "morning",
  editor: null,
  dialog: null,
  notice: "",
  unreadable: false,
  periodDraft: null,
  periodBaseline: "",
  focusTabId: "",
  focusSelector: "",
  lastViewKey: "",
  hintHidden: false,
  user: null,
  loginError: "",
  users: null,
};

let state = defaultState();
let embedTimers = [];
let saveTimer = null;
let pendingRemoteSave = false;
let stateVersion = null;

function navItems() {
  return Array.isArray(state.navItems) && state.navItems.length ? state.navItems : defaultState().navItems;
}

function visibleNavItems() {
  const shown = navItems().filter((item) => !item.hidden);
  if (shown.length) return shown;
  const fallback = navItems().find((item) => item.id === "reflect") || navItems()[0];
  return fallback ? [fallback] : [];
}

function findNavItem(id) {
  return navItems().find((item) => item.id === id) || null;
}

function isVisibleNav(id) {
  return visibleNavItems().some((item) => item.id === id);
}

function isBuiltinNav(id) {
  return BUILTIN_SECTIONS.some((item) => item.id === id);
}

function savedSection() {
  if (isVisibleNav(state.lastSection)) return state.lastSection;
  return visibleNavItems()[0]?.id || "reflect";
}

function navChildren(item) {
  return Array.isArray(item?.children) ? item.children : [];
}

function findSubNav(section, id) {
  return navChildren(findNavItem(section)).find((child) => child.id === id) || null;
}

function activeSubNav() {
  if (!session.subSection || !isVisibleNav(session.section)) return null;
  const child = findSubNav(session.section, session.subSection);
  return child && !child.hidden ? child : null;
}

function restoreSubSection() {
  const child = findSubNav(session.section, state.lastSubSection);
  session.subSection = child && !child.hidden ? child.id : null;
}

function h(tag, props, ...kids) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value == null || value === false) continue;
    if (key === "class") node.className = value;
    else if (key === "dataset") Object.assign(node.dataset, value);
    else if (key.startsWith("on") && typeof value === "function") node.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key === "value") node.value = value == null ? "" : String(value);
    else if (key === "checked" || key === "disabled" || key === "readOnly" || key === "inert") node[key] = Boolean(value);
    else if (key === "htmlFor") node.htmlFor = value;
    else node.setAttribute(key, value === true ? "" : String(value));
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    node.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return node;
}

function svg(tag, props, ...kids) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value == null || value === false) continue;
    node.setAttribute(key, value === true ? "" : String(value));
  }
  for (const kid of kids.flat()) if (kid) node.append(kid);
  return node;
}

function icon(kind) {
  const common = { fill: "none", stroke: "#3D3A45", "stroke-width": "2", "stroke-linecap": "round", "stroke-linejoin": "round" };
  if (kind === "sun") {
    return svg("svg", { viewBox: "0 0 48 48", "aria-hidden": "true" },
      svg("circle", { cx: "24", cy: "24", r: "7", ...common }),
      svg("path", { d: "M24 6v5M24 37v5M6 24h5M37 24h5M12 12l3.5 3.5M32.5 32.5 36 36M36 12l-3.5 3.5M15.5 32.5 12 36", ...common }));
  }
  if (kind === "cloud") {
    return svg("svg", { viewBox: "0 0 48 48", "aria-hidden": "true" },
      svg("path", { d: "M16 34h16a8 8 0 0 0 1-15.9A10 10 0 0 0 18 16a7 7 0 0 0-2 18z", ...common }));
  }
  return svg("svg", { viewBox: "0 0 48 48", "aria-hidden": "true" },
    svg("path", { d: "M24 8l3.2 9.2H37l-7.8 5.6 3 9.2L24 27.8 15.8 32l3-9.2L11 17.2h9.8z", ...common }));
}

function tabMeta(id) {
  return TABS.find((tab) => tab.id === id) || TABS[0];
}

function visibleBlocks(id = session.tab) {
  return (state.tabs[id]?.blocks || []).filter((block) => !block.hidden);
}

function isSingleFit() {
  const blocks = visibleBlocks();
  return blocks.length === 1 && blocks[0].type === "embed" && blocks[0].embed.height === "fit";
}

function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function summaryOf(block) {
  if (block.title) return block.title;
  if (block.type === "text") {
    const line = bodyLines(block.text.body)[0];
    return line ? clampText(line, 42) : "一段文字";
  }
  return hostOf(block.embed.url);
}

function messageFor(error) {
  if (error?.code === "protected") return "这份本机记录认不出来，原来的内容还留着。可以在设置里清除后重新开始。";
  return "这一格没能留下，请检查浏览器是否禁止了本站存储";
}

function scheduleRemoteSave() {
  if (!session.user) return;
  clearTimeout(saveTimer);
  pendingRemoteSave = true;
  saveTimer = setTimeout(async () => {
    try {
      const saved = await api.saveState(state, stateVersion);
      stateVersion = saved.version ?? stateVersion;
      pendingRemoteSave = false;
      return;
    } catch (error) {
      if (error.status === 409) {
        try {
          const remote = await api.getState();
          stateVersion = remote.version ?? null;
          if (remote.state) {
            const parsed = parseStored(JSON.stringify(remote.state));
            if (parsed.ok) {
              state = parsed.state;
              store.save(state, { force: true });
              session.notice = "服务器上有更新的设置，已加载最新版本。";
              pendingRemoteSave = false;
              if (session.view !== "edit") render();
              return;
            }
          }
        } catch { /* 按普通同步失败处理 */ }
      }
      session.notice = "设置没能同步到服务器，请检查网络后重试。";
      if (session.view !== "edit") render();
    }
  }, 500);
}

function persist(next) {
  try {
    store.save(next);
    state = next;
    if (!session.unreadable) session.notice = "";
    scheduleRemoteSave();
    return true;
  } catch (error) {
    session.notice = messageFor(error);
    return false;
  }
}

function editorSnapshot(editor) {
  if (!editor) return "";
  if (editor.kind === "text") {
    return JSON.stringify({
      title: editor.title,
      body: editor.body,
      todos: editor.todos.map((todo) => ({ id: todo.id, label: todo.label, done: todo.done })),
    });
  }
  return JSON.stringify({ title: editor.title, url: editor.url, height: editor.height });
}

function isDirty() {
  if (session.view === "edit" && session.editor) return editorSnapshot(session.editor) !== session.editor.baseline;
  if (session.view === "settings" && session.periodDraft) {
    return JSON.stringify(session.periodDraft) !== session.periodBaseline;
  }
  return false;
}

function openDialog(options) {
  session.focusReturn = document.activeElement;
  session.dialog = options;
  render();
}

function openFormDialog({ title, form, confirmLabel = "保存" }) {
  session.focusReturn = document.activeElement;
  session.dialog = { title, form, confirmLabel, cancelLabel: "取消", formDialog: true };
  render();
}

function closeDialog() {
  if (session.dialog?.formDialog && ["tool", "category"].includes(session.editor?.kind)) {
    session.editor = null;
  }
  session.dialog = null;
  render();
}

function confirmLeave(action) {
  if (!isDirty()) {
    action();
    return;
  }
  openDialog({
    message: "这一格还没保存。",
    confirmLabel: "放弃",
    cancelLabel: "留下",
    tone: "danger",
    onConfirm: () => {
      session.editor = null;
      session.periodDraft = null;
      action();
    },
  });
}

function goBrowse() {
  session.view = "browse";
  session.editor = null;
  session.periodDraft = null;
  render();
}

function goOrganize() {
  session.view = "organize";
  render();
}

function saveAndGoBrowse() {
  if (!persist(structuredClone(state))) return;
  goBrowse();
}

function switchTab(id) {
  if (!TABS.some((tab) => !tab.special && tab.id === id)) return;
  const fromTab = Boolean(document.activeElement?.getAttribute?.("data-tab"));
  confirmLeave(() => {
    session.section = "reflect";
    session.tab = id;
    if (session.view !== "organize") session.view = "browse";
    const next = structuredClone(state);
    next.lastTab = id;
    next.lastSection = "reflect";
    persist(next);
    if (fromTab) session.focusTabId = id;
    render();
  });
}

function openTextEditor(block) {
  const todos = block ? block.text.todos.map((todo) => ({ ...todo })) : [];
  session.editor = {
    kind: "text",
    id: block?.id || null,
    title: block?.title || "",
    body: block?.text.body || "",
    todos,
    preview: false,
    error: "",
  };
  session.editor.baseline = editorSnapshot(session.editor);
  session.view = "edit";
  render();
}

function openEmbedEditor(block) {
  const height = block?.embed.height || (visibleBlocks().length === 0 ? "fit" : "half");
  session.editor = {
    kind: "embed",
    id: block?.id || null,
    title: block?.title || "",
    url: block?.embed.url || "",
    height,
    error: "",
  };
  session.editor.baseline = editorSnapshot(session.editor);
  session.view = "edit";
  render();
}

function openSettings() {
  confirmLeave(async () => {
    session.periodDraft = {
      morning: state.periods.morning.start,
      noon: state.periods.noon.start,
      evening: state.periods.evening.start,
    };
    session.periodBaseline = JSON.stringify(session.periodDraft);
    session.view = "settings";
    session.users = null;
    if (session.user?.isAdmin) {
      try { session.users = (await api.users()).users; } catch { session.users = []; }
    }
    render();
  });
}

async function applySession(user) {
  session.user = user;
  session.loginError = "";
  clearTimeout(saveTimer);
  pendingRemoteSave = false;
  stateVersion = null;
  const scopedKey = `daily-reflect-state:${user.username}`;
  store = createStore(window.localStorage, scopedKey);
  let loaded = store.load();
  try {
    if (user.username === "luli" && !window.localStorage.getItem(scopedKey)) {
      const legacy = window.localStorage.getItem("daily-reflect-state");
      if (legacy) {
        const parsed = parseStored(legacy);
        if (parsed.ok) {
          loaded = { state: parsed.state, unreadable: false, storageBlocked: loaded.storageBlocked };
          store.save(loaded.state);
        }
      }
    }
  } catch { /* 本地存储不可用时不迁移，继续用服务端记录 */ }
  state = loaded.state;
  session.unreadable = loaded.unreadable;
  try {
    const remote = await api.getState();
    stateVersion = remote.version ?? null;
    if (remote.state) {
      const parsed = parseStored(JSON.stringify(remote.state));
      if (parsed.ok) state = parsed.state;
      store.save(state, { force: true });
    } else {
      const saved = await api.saveState(state, stateVersion);
      stateVersion = saved.version ?? stateVersion;
    }
  } catch (error) {
    session.notice = error?.status === 409
      ? "服务器上有更新的设置，请刷新后再修改。"
      : "没能连上服务器，暂时使用本机记录。";
  }
  session.section = savedSection();
  restoreSubSection();
  session.tab = state.openByTime ? tabForTime(state.periods, new Date()) : state.lastTab;
  if (loaded.unreadable) {
    session.notice = "这份本机记录认不出来，原来的内容还留着。可以在设置里清除后重新开始。";
    session.view = "browse";
  } else if (loaded.storageBlocked) {
    session.notice = "浏览器禁止了本站存储，写下的内容留不住。";
    session.view = "browse";
  } else {
    session.view = state.seenCover ? "browse" : "cover";
  }
}

async function handleLogout() {
  clearTimeout(saveTimer);
  pendingRemoteSave = false;
  if (session.user) {
    try { await api.saveState(state, stateVersion); } catch { /* 离线时保留本机记录 */ }
    await api.logout().catch(() => {});
  }
  session.user = null;
  session.users = null;
  session.notice = "";
  session.view = "login";
  render();
}

function saveTextEditor() {
  const editor = session.editor;
  if (!editor.body.trim()) {
    editor.error = "先写一点正文。";
    render();
    return;
  }
  const existing = editor.id ? state.tabs[session.tab].blocks.find((block) => block.id === editor.id) : null;
  const block = {
    id: editor.id || crypto.randomUUID(),
    type: "text",
    title: clampText(editor.title.trim(), TITLE_MAX),
    hidden: existing?.hidden === true,
    text: {
      body: clampText(editor.body, BODY_MAX),
      todos: editor.todos
        .map((todo) => ({ id: todo.id, label: clampText(todo.label.trim(), TODO_MAX), done: todo.done === true }))
        .filter((todo) => todo.label)
        .slice(0, 50),
    },
  };
  const next = structuredClone(state);
  const blocks = next.tabs[session.tab].blocks;
  const index = blocks.findIndex((item) => item.id === block.id);
  if (index >= 0) blocks[index] = block;
  else blocks.push(block);
  if (!persist(next)) {
    editor.error = session.notice;
    render();
    return;
  }
  goBrowse();
}

function embedFields(existing, url, height) {
  const embed = {
    url,
    height,
    share: existing?.embed?.share || 1,
  };
  if (existing?.embed?.flow === "below") embed.flow = "below";
  if (existing?.embed?.panelHeight) embed.panelHeight = existing.embed.panelHeight;
  const box = frameBox(existing?.embed);
  if (box) Object.assign(embed, box);
  return embed;
}

function saveEmbedEditor() {
  const editor = session.editor;
  const normalized = normalizeUrl(editor.url);
  if (!normalized.ok) {
    editor.error = normalized.message;
    render();
    return;
  }
  const existing = editor.id ? state.tabs[session.tab].blocks.find((block) => block.id === editor.id) : null;
  const block = {
    id: editor.id || crypto.randomUUID(),
    type: "embed",
    title: clampText(editor.title.trim(), TITLE_MAX),
    hidden: existing?.hidden === true,
    embed: embedFields(existing, normalized.url, editor.height),
  };
  const next = structuredClone(state);
  const blocks = next.tabs[session.tab].blocks;
  const index = blocks.findIndex((item) => item.id === block.id);
  if (index >= 0) blocks[index] = block;
  else blocks.push(block);
  if (!persist(next)) {
    editor.error = session.notice;
    render();
    return;
  }
  goBrowse();
}

function toggleHidden(id) {
  const next = structuredClone(state);
  const block = next.tabs[session.tab].blocks.find((item) => item.id === id);
  if (!block) return;
  block.hidden = !block.hidden;
  persist(next);
  render();
}

function deleteBlock(id) {
  openDialog({
    message: "删掉这一格？删了就找不回来了。",
    confirmLabel: "删掉",
    cancelLabel: "取消",
    tone: "danger",
    onConfirm: () => {
      const next = structuredClone(state);
      next.tabs[session.tab].blocks = next.tabs[session.tab].blocks.filter((block) => block.id !== id);
      persist(next);
      render();
    },
  });
}

function reorder(fromId, toId) {
  const next = structuredClone(state);
  next.tabs[session.tab].blocks = moveItem(next.tabs[session.tab].blocks, fromId, toId);
  persist(next);
  render();
}

function moveBy(id, delta) {
  const blocks = state.tabs[session.tab].blocks;
  const index = blocks.findIndex((block) => block.id === id);
  const target = blocks[index + delta];
  if (!target) return;
  reorder(id, target.id);
}

function toggleTodo(blockId, todoId, done) {
  const next = structuredClone(state);
  const block = next.tabs[session.tab].blocks.find((item) => item.id === blockId);
  const todo = block?.text.todos.find((item) => item.id === todoId);
  if (!todo) return;
  todo.done = done;
  if (!persist(next)) render();
}

function clearEmbedTimers() {
  embedTimers.forEach((timer) => clearTimeout(timer));
  embedTimers = [];
}

function frameLooksBlocked(iframe) {
  try {
    const href = iframe.contentWindow?.location?.href || "";
    return !href || href === "about:blank" || href === window.location.href;
  } catch {
    return false;
  }
}

function openLink(url) {
  return h("a", { class: "btn btn-small", href: url, target: "_blank", rel: "noopener noreferrer" }, "新标签打开");
}

function isTencentDocsUrl(url) {
  try {
    return new URL(url, window.location.href).hostname === "docs.qq.com";
  } catch {
    return false;
  }
}

function embedLoginHint(url) {
  if (!isTencentDocsUrl(url)) return null;
  return h("div", { class: "embed-login-hint" },
    h("p", {}, "腾讯文档扫码登录在嵌入页里容易失败，请在新标签登录查看。"),
    openLink(url));
}

function fallback(url, message) {
  return h("div", { class: "embed-fallback" }, h("p", {}, message), openLink(url));
}

function mountFrame(frame, url, title) {
  if (!navigator.onLine) {
    frame.append(fallback(url, "现在没有网络"));
    return;
  }
  const status = h("div", { class: "embed-status" }, h("p", {}, "正在打开这个网页…"));
  const iframe = document.createElement("iframe");
  iframe.title = title || "嵌入的网页";
  iframe.setAttribute(
    "sandbox",
    "allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-same-origin allow-downloads",
  );
  iframe.referrerPolicy = "no-referrer";
  iframe.src = url;
  frame.append(status, iframe);
  let settled = false;
  const finish = (mode) => {
    if (settled) return;
    settled = true;
    window.clearTimeout(timer);
    if (mode === "ok") {
      status.remove();
      return;
    }
    iframe.remove();
    status.replaceWith(fallback(url, "这个网页不愿意被嵌在这里。"));
  };
  const timer = window.setTimeout(() => finish("fail"), EMBED_WAIT);
  embedTimers.push(timer);
  iframe.addEventListener("load", () => finish(frameLooksBlocked(iframe) ? "fail" : "ok"));
  iframe.addEventListener("error", () => finish("fail"));
}

function appendLines(node, text) {
  const lines = bodyLines(text);
  lines.forEach((line, index) => {
    if (index > 0) node.append(h("br"));
    if (line === "") node.append(h("br"));
    else node.append(document.createTextNode(line));
  });
}

function textBody(block, { interactive }) {
  const wrap = h("div");
  if (block.title) wrap.append(h("h2", { class: "panel-title" }, block.title));
  const prose = h("div", { class: "prose" });
  appendLines(prose, block.text.body);
  wrap.append(prose);
  if (block.text.todos.length) {
    wrap.append(h("ul", { class: "todos" }, block.text.todos.map((todo) => {
      const box = h("input", {
        type: "checkbox",
        id: `todo-${block.id}-${todo.id}`,
        checked: todo.done,
        disabled: !interactive,
      });
      if (interactive) box.addEventListener("change", () => toggleTodo(block.id, todo.id, box.checked));
      return h("li", { class: todo.done ? "is-done" : "" }, h("label", {}, box, h("span", {}, todo.label)));
    })));
  }
  return wrap;
}

function textPanel(block) {
  return h("article", { class: "panel" }, textBody(block, { interactive: true }));
}

function embedPanel(block) {
  const frame = h("div", { class: "embed-frame", "data-height": block.embed.height });
  const panel = h("article", { class: "panel embed-panel free-frame", "data-id": block.id },
    h("button", { type: "button", class: "rotate-knob", "aria-label": "拖动旋转", title: "拖动旋转" }),
    h("div", { class: "panel-head frame-move" },
      h("span", { class: "grip", "aria-hidden": "true" }, Array.from({ length: 6 }, () => h("span"))),
      h("h2", { class: "panel-title" }, block.title || hostOf(block.embed.url)),
      openLink(block.embed.url)),
    frame,
    ...["nw", "n", "ne", "e", "se", "s", "sw", "w"].map((dir) => h("span", {
      class: "resize-handle",
      "data-dir": dir,
      role: "separator",
      "aria-label": "拖动改大小",
      title: "拖动改大小",
    })));
  mountFrame(frame, block.embed.url, block.title || hostOf(block.embed.url));
  bindMove(panel.querySelector(".frame-move"), block.id);
  bindRotate(panel.querySelector(".rotate-knob"), block.id);
  panel.querySelectorAll(".resize-handle").forEach((handle) => bindResize(handle, block.id, handle.dataset.dir));
  return panel;
}

function freeCanvas(blocks) {
  return h("div", { class: "free-canvas" }, blocks.map((block) => embedPanel(block)));
}

function bindMove(head, blockId) {
  head.addEventListener("pointerdown", (event) => {
    if (!desktopLayout() || event.button !== 0) return;
    if (event.target.closest("a, button")) return;
    event.preventDefault();
    raiseFrame(blockId);
    const start = { ...currentFrames()[blockId] };
    const startX = event.clientX;
    const startY = event.clientY;
    document.body.classList.add("is-moving");
    trackPointer(head, event, {
      onMove: (ev) => {
        liveLayout.frames[blockId] = {
          ...start,
          x: Math.round((start.x + ev.clientX - startX) * 10) / 10,
          y: Math.round((start.y + ev.clientY - startY) * 10) / 10,
        };
        syncLayoutSheet();
      },
      onEnd: () => {
        document.body.classList.remove("is-moving");
        commitFrames();
      },
    });
  });
}

function bindResize(handle, blockId, dir) {
  handle.addEventListener("pointerdown", (event) => {
    if (!desktopLayout() || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    raiseFrame(blockId);
    const start = { ...currentFrames()[blockId] };
    const startX = event.clientX;
    const startY = event.clientY;
    document.body.classList.add("is-resizing");
    trackPointer(handle, event, {
      onMove: (ev) => {
        liveLayout.frames[blockId] = resizeFrame(start, dir, ev.clientX - startX, ev.clientY - startY);
        syncLayoutSheet();
      },
      onEnd: () => {
        document.body.classList.remove("is-resizing");
        commitFrames();
      },
    });
  });
}

function bindRotate(knob, blockId) {
  knob.addEventListener("pointerdown", (event) => {
    if (!desktopLayout() || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    raiseFrame(blockId);
    document.body.classList.add("is-rotating");
    trackPointer(knob, event, {
      onMove: (ev) => {
        const frame = currentFrames()[blockId];
        const origin = canvasOrigin();
        liveLayout.frames[blockId] = {
          ...frame,
          rotate: rotationFrom(origin.left + frame.x, origin.top + frame.y, ev.clientX, ev.clientY),
        };
        syncLayoutSheet();
      },
      onEnd: () => {
        document.body.classList.remove("is-rotating");
        commitFrames();
      },
    });
  });
  knob.addEventListener("dblclick", (event) => {
    event.preventDefault();
    event.stopPropagation();
    const frame = currentFrames()[blockId];
    if (!frame) return;
    liveLayout.frames[blockId] = { ...frame, rotate: 0 };
    commitFrames();
  });
}

function raiseFrame(blockId) {
  const frames = currentFrames();
  const top = Math.max(1, ...Object.values(frames).map((frame) => frame.z || 1)) + 1;
  liveLayout.frames[blockId] = { ...frames[blockId], z: top };
}

function canvasOrigin() {
  const canvas = document.querySelector(".free-canvas");
  const rect = canvas?.getBoundingClientRect();
  return { left: rect?.left || 0, top: rect?.top || 0 };
}

function desktopLayout() {
  return session.view === "organize" && window.innerWidth >= 1024;
}

function trackPointer(target, event, { onMove, onEnd }) {
  target.setPointerCapture(event.pointerId);
  const end = (ev) => {
    target.removeEventListener("pointermove", onMove);
    target.removeEventListener("pointerup", end);
    target.removeEventListener("pointercancel", end);
    onEnd(ev);
  };
  target.addEventListener("pointermove", onMove);
  target.addEventListener("pointerup", end);
  target.addEventListener("pointercancel", end);
}

function commitFrames() {
  const next = structuredClone(state);
  const frames = currentFrames();
  for (const block of next.tabs[session.tab].blocks) {
    const frame = frames[block.id];
    if (!block.embed || !frame) continue;
    block.embed.x = frame.x;
    block.embed.y = frame.y;
    block.embed.w = frame.w;
    block.embed.h = frame.h;
    block.embed.rotate = frame.rotate;
    block.embed.z = frame.z || 1;
  }
  liveLayout.frames = {};
  persist(next);
  syncLayoutSheet();
}

const liveLayout = { frames: {} };
let boardSheet = null;

function stageInnerWidth() {
  const outer = Math.min(1600, window.innerWidth);
  const pad = window.innerWidth >= 768 ? 48 : 32;
  return Math.max(280, outer - pad);
}

function currentFrames() {
  const embeds = visibleBlocks().filter((block) => block.type === "embed");
  const gap = 20;
  const open = embeds.filter((block) => !liveLayout.frames[block.id] && !frameBox(block.embed));
  const cols = Math.max(1, Math.min(open.length || 1, Math.floor((stageInnerWidth() + gap) / 300) || 1));
  const width = Math.round(Math.max(220, Math.min(680, (stageInnerWidth() - gap * (cols + 1)) / Math.max(cols, 1))));
  const height = Math.round(Math.max(280, Math.min(560, window.innerHeight - 320)));
  const placed = embeds.map((block) => liveLayout.frames[block.id] || frameBox(block.embed)).filter(Boolean);
  let top = 36 + height / 2;
  if (placed.length && open.length) {
    top = Math.max(...placed.map((frame) => frame.y + frame.h / 2)) + gap + height / 2;
  }
  const defaults = {};
  open.forEach((block, index) => {
    const col = index % cols;
    const row = Math.floor(index / cols);
    defaults[block.id] = {
      x: Math.round((gap + width / 2 + col * (width + gap)) * 10) / 10,
      y: Math.round((top + row * (height + gap)) * 10) / 10,
      w: width,
      h: height,
      rotate: 0,
      z: index + 1,
    };
  });
  const frames = {};
  for (const block of embeds) {
    frames[block.id] = liveLayout.frames[block.id] || frameBox(block.embed) || defaults[block.id];
  }
  return frames;
}

function rotatedBounds(frame) {
  const rad = (frame.rotate || 0) * Math.PI / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const corners = [[frame.w / 2, frame.h / 2], [frame.w / 2, -frame.h / 2], [-frame.w / 2, frame.h / 2], [-frame.w / 2, -frame.h / 2]];
  let right = 0;
  let bottom = 0;
  for (const [localX, localY] of corners) {
    right = Math.max(right, frame.x + localX * cos - localY * sin);
    bottom = Math.max(bottom, frame.y + localX * sin + localY * cos);
  }
  return { right, bottom };
}

function syncLayoutSheet() {
  if (!boardSheet) {
    boardSheet = new CSSStyleSheet();
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, boardSheet];
  }
  const frames = session.view === "browse" || session.view === "organize" ? currentFrames() : {};
  const lines = [];
  let right = 0;
  let bottom = 0;
  for (const [id, frame] of Object.entries(frames)) {
    lines.push(`[data-id="${CSS.escape(id)}"]{--x:${frame.x}px;--y:${frame.y}px;--w:${frame.w}px;--h:${frame.h}px;--rot:${frame.rotate || 0}deg;z-index:${frame.z || 1}}`);
    const bounds = rotatedBounds(frame);
    right = Math.max(right, bounds.right);
    bottom = Math.max(bottom, bounds.bottom);
  }
  if (lines.length) lines.push(`.free-canvas{min-height:${Math.ceil(bottom + 36)}px;min-width:${Math.ceil(Math.max(right + 24, stageInnerWidth()))}px}`);
  boardSheet.replaceSync(lines.join("\n"));
}

function browseWide() {
  return visibleBlocks().some((block) => block.type === "embed");
}

function emptyPanel() {
  const meta = tabMeta(session.tab);
  return h("article", { class: "panel" },
    h("p", { class: "empty-copy" }, meta.empty),
    h("div", { class: "choice-row" },
      h("button", { type: "button", class: "btn btn-primary", onclick: () => openTextEditor(null) }, "写一段文字"),
      h("button", { type: "button", class: "btn", onclick: () => openEmbedEditor(null) }, "贴一个网页")));
}

function hintWasDismissed() {
  if (session.hintHidden) return true;
  try {
    return sessionStorage.getItem("daily-reflect-hint-hidden") === "1";
  } catch {
    return false;
  }
}

function emptyHint() {
  if (hintWasDismissed()) return null;
  if (!visibleBlocks().length) return null;
  const empty = TABS.filter((tab) => !tab.special && tab.id !== session.tab && visibleBlocks(tab.id).length === 0);
  if (!empty.length) return null;
  const names = empty.map((tab) => tab.name).join("和");
  return h("div", { class: "hint" },
    h("p", {}, `${names}还空着，可以稍后再填。`),
    h("button", {
      type: "button",
      class: "btn btn-small",
      onclick: () => {
        session.hintHidden = true;
        try { sessionStorage.setItem("daily-reflect-hint-hidden", "1"); } catch { /* 提示可以下次再出现 */ }
        render();
      },
    }, "知道了"));
}

function tabButton(tab) {
  const selected = session.tab === tab.id;
  return h("button", {
    type: "button",
    class: "tab",
    role: "tab",
    "aria-selected": selected ? "true" : "false",
    "aria-label": tab.name,
    "aria-controls": "content",
    "data-tab": tab.id,
    tabindex: selected ? "0" : "-1",
    onclick: () => switchTab(tab.id),
  }, tab.label);
}

function tabList(className) {
  const tabs = TABS.filter((tab) => !tab.special);
  return h("nav", { class: className, role: "tablist", "aria-label": "一天三段" }, tabs.map(tabButton));
}

function bottomTabs() {
  return isVisibleNav("reflect") && session.section === "reflect" ? tabList("tabs tabs-bottom") : null;
}

function sectionLabel() {
  const child = activeSubNav();
  if (child) return child.label;
  const item = findNavItem(session.section);
  if (item) return item.label;
  const builtin = BUILTIN_SECTIONS.find((entry) => entry.id === session.section);
  return builtin ? builtin.label : "每日三省";
}

function sectionButton(item) {
  const selected = session.section === item.id;
  return h("button", {
    type: "button",
    class: `section-btn color-${item.color || "cyan"}`,
    "aria-current": selected ? "page" : "false",
    "data-section": item.id,
    onclick: () => switchSection(item.id),
  }, item.label);
}

function subNavButton(child, parentId) {
  const selected = session.section === parentId && session.subSection === child.id;
  const classes = ["section-btn", "section-sub-btn", "section-child-btn", `color-${child.color || "cyan"}`];
  if (child.view === EXTERNAL_TOOLS_TAB) classes.push("section-external-tools-btn");
  return h("button", {
    type: "button",
    class: classes.join(" "),
    "aria-current": selected ? "page" : "false",
    "data-subview": child.id,
    onclick: () => switchSubNav(parentId, child.id),
  }, child.label);
}

function sectionNav(className = "sections sections-side") {
  const side = className.includes("sections-side");
  const entries = visibleNavItems().map((item) => {
    if (side) {
      const active = session.section === item.id;
      const children = active ? navChildren(item).filter((child) => !child.hidden) : [];
      const periods = item.id === "reflect" && active && ["browse", "organize"].includes(session.view);
      if (children.length || periods) {
        const groupClass = item.id === "tools"
          ? "section-group-tools"
          : item.id === "reflect" ? "section-group-reflect" : "section-group-children";
        return h("div", { class: `section-group ${groupClass}` },
          sectionButton(item),
          children.map((child) => subNavButton(child, item.id)),
          periods ? h("div", { class: "section-subtabs side-periods" }, tabList("tabs tabs-side side-tabs")) : null);
      }
    }
    return sectionButton(item);
  });
  return h("nav", { class: className, "aria-label": "主导航" }, entries);
}

function switchSection(section, filter = "all") {
  if (!isVisibleNav(section)) return;
  const nextFilter = section === "tools" ? filter : "all";
  if (section === session.section && !session.subSection && nextFilter === session.categoryFilter && session.view === "browse") return;
  confirmLeave(() => {
    session.section = section;
    session.subSection = null;
    session.categoryFilter = nextFilter;
    session.view = "browse";
    session.editor = null;
    session.periodDraft = null;
    const next = structuredClone(state);
    next.lastSection = section;
    next.lastSubSection = null;
    persist(next);
    render();
  });
}

function switchSubNav(section, childId) {
  if (!isVisibleNav(section)) return;
  const child = findSubNav(section, childId);
  if (!child || child.hidden) return;
  if (section === session.section && childId === session.subSection && session.view === "browse") return;
  confirmLeave(() => {
    session.section = section;
    session.subSection = childId;
    session.categoryFilter = "all";
    session.view = "browse";
    session.editor = null;
    session.periodDraft = null;
    const next = structuredClone(state);
    next.lastSection = section;
    next.lastSubSection = childId;
    persist(next);
    render();
  });
}

function embedActions() {
  return [h("button", { type: "button", class: "btn btn-small", onclick: openSettings }, "设置")];
}

function sidebar({ title, actions }) {
  return h("aside", { class: "sidebar" },
    h("div", { class: "side-brand" },
      h("span", { class: "side-brand-mark", "aria-hidden": "true" }, "◈"),
      h("span", { class: "side-brand-copy" },
        h("strong", {}, "每日三省"),
        h("small", {}, "DAILY REFLECT"))),
    sectionNav(),
    title ? h("p", { class: "side-title" }, title) : null,
    h("div", { class: "side-actions" }, actions));
}

function browseActions() {
  return [h("button", { type: "button", class: "btn btn-small", onclick: openSettings }, "设置")];
}

function organizeActions() {
  return [h("button", { type: "button", class: "btn btn-primary btn-small", onclick: goBrowse }, "完成")];
}

function editorActions() {
  return [
    h("button", { type: "button", class: "btn btn-small", onclick: () => confirmLeave(goBrowse) }, "取消"),
    h("button", { type: "submit", class: "btn btn-primary btn-small", form: "editor-form", "data-save": "true" }, "保存"),
  ];
}

function settingsActions() {
  return [h("button", { type: "button", class: "btn btn-primary btn-small", onclick: () => confirmLeave(goBrowse) }, "完成")];
}

function chrome({ title, actions, wide }) {
  return h("div", { class: wide ? "chrome chrome-wide" : "chrome" },
    h("div", { class: "bar-inner" },
      sectionNav("sections sections-top"),
      title || h("p", { class: "brand" }, sectionLabel()),
      h("div", { class: "bar-actions" }, actions)));
}

function notice() {
  if (!session.notice) return null;
  return h("div", { class: "banner", role: "alert" }, h("p", {}, session.notice));
}

function decoration() {
  const kind = session.tab === "noon" ? "cloud" : session.tab === "evening" ? "star" : "sun";
  return [h("div", { class: "decor decor-left", "aria-hidden": "true" }, icon(kind)), h("div", { class: "decor decor-right", "aria-hidden": "true" }, icon(kind))];
}

function renderLogin() {
  const username = h("input", {
    type: "text", id: "login-user", autocomplete: "username", autofocus: true, required: "required",
  });
  const password = h("input", {
    type: "password", id: "login-pass", autocomplete: "current-password", required: "required",
  });
  const error = h("p", { class: "login-error", role: "alert" }, session.loginError);
  const submit = h("button", { type: "submit", class: "btn btn-primary login-submit" }, "登录");
  return h("main", { class: "login-screen", id: "content" },
    h("form", {
      class: "login-card",
      onsubmit: async (event) => {
        event.preventDefault();
        error.textContent = "";
        submit.disabled = true;
        try {
          const data = await api.login(username.value.trim(), password.value);
          await applySession(data.user);
          render();
        } catch (err) {
          session.loginError = err.message;
          error.textContent = err.message;
          password.value = "";
          password.focus();
        } finally {
          submit.disabled = false;
        }
      },
    },
      h("p", { class: "login-brand" }, "每日三省"),
      h("p", { class: "login-lede" }, "一天三次，只看你为自己留下的那一页。"),
      h("label", { class: "field", htmlFor: "login-user" }, h("span", {}, "账号"), username),
      h("label", { class: "field", htmlFor: "login-pass" }, h("span", {}, "密码"), password),
      error,
      submit));
}

function renderCover() {
  return h("main", { class: "cover", id: "content" },
    h("section", { class: "cover-card" },
      notice(),
      h("h1", {}, "每日三省"),
      h("p", { class: "lede" }, "一天三次，只看你为自己留下的那一页。"),
      h("div", { class: "samples", "aria-hidden": "true" },
        h("div", { class: "sample sample-morning" }, "早"),
        h("div", { class: "sample sample-noon" }, "中"),
        h("div", { class: "sample sample-evening" }, "晚")),
      h("button", {
        type: "button",
        class: "btn btn-primary cover-start",
        onclick: () => {
          const next = structuredClone(state);
          next.seenCover = true;
          next.lastTab = tabForTime(next.periods, new Date());
          next.lastSection = "reflect";
          session.section = "reflect";
          session.tab = next.lastTab;
          if (!persist(next)) {
            render();
            return;
          }
          session.view = "browse";
          render();
        },
      }, "从现在开始")));
}

function toolContext() {
  const child = activeSubNav();
  if (child?.view === MY_TOOLS_VIEW) {
    return {
      child,
      navItem: null,
      label: child.label,
      color: child.color || "cyan",
      tools: Array.isArray(child.tools) ? child.tools : [],
      categories: Array.isArray(child.categories) && child.categories.length
        ? child.categories
        : defaultState().categories,
    };
  }
  const navItem = findNavItem(session.section);
  if (navItem?.view === MY_TOOLS_VIEW) {
    return {
      child: null,
      navItem,
      label: navItem.label,
      color: navItem.color || "cyan",
      tools: Array.isArray(navItem.tools) ? navItem.tools : [],
      categories: Array.isArray(navItem.categories) && navItem.categories.length
        ? navItem.categories
        : defaultState().categories,
    };
  }
  return {
    child: null,
    navItem: null,
    label: "我的工具",
    color: "cyan",
    tools: state.tools || [],
    categories: state.categories?.length ? state.categories : defaultState().categories,
  };
}

function isMyToolsChildView() {
  return activeSubNav()?.view === MY_TOOLS_VIEW;
}

function isMyToolsNavView() {
  return findNavItem(session.section)?.view === MY_TOOLS_VIEW;
}

function myToolsBrowseActions() {
  return [
    h("button", { type: "button", class: "btn btn-small", onclick: goOrganize }, "管理工具"),
    h("button", { type: "button", class: "btn btn-small", onclick: openSettings }, "设置"),
  ];
}

function saveToolContext(tools, categories) {
  const context = toolContext();
  const next = structuredClone(state);
  if (context.child) {
    const parent = next.navItems.find((item) => item.id === session.section);
    const target = parent?.children?.find((child) => child.id === context.child.id);
    if (!parent || !target) {
      session.notice = "这一页已经不存在了，保存失败。";
      return false;
    }
    target.tools = tools;
    target.categories = categories;
    parent.children = normalizeNavChildren(parent.children);
    return persist(next);
  }
  if (context.navItem) {
    const index = next.navItems.findIndex((item) => item.id === context.navItem.id);
    if (index < 0) {
      session.notice = "这一页已经不存在了，保存失败。";
      return false;
    }
    const normalized = normalizeNavItem({ ...next.navItems[index], tools, categories });
    if (!normalized) {
      session.notice = "这一页已经不存在了，保存失败。";
      return false;
    }
    next.navItems[index] = normalized;
    return persist(next);
  }
  next.tools = tools;
  next.categories = categories;
  return persist(next);
}

function toolList() {
  return toolContext().tools;
}

function categoryList() {
  const list = toolContext().categories;
  return list.length ? list : defaultState().categories;
}

function toolsInCategory(id) {
  return toolList().filter((tool) => tool.categoryId === id);
}

function categoryById(id) {
  return categoryList().find((category) => category.id === id) || null;
}

function categoryName(id) {
  const category = categoryById(id);
  if (!category) return "未分类";
  return category.parentId ? `${categoryName(category.parentId)} / ${category.name}` : category.name;
}

function topCategories() {
  return categoryList().filter((category) => !category.parentId);
}

function childCategories(parentId) {
  return categoryList().filter((category) => category.parentId === parentId);
}

function categoryTotal(id) {
  return toolsInCategory(id).length + childCategories(id).reduce((sum, category) => sum + toolsInCategory(category.id).length, 0);
}

function categoryDescendantIds(id) {
  return childCategories(id).map((category) => category.id);
}

function categoryOptions() {
  return topCategories().map((top) => h("optgroup", { label: top.name },
    h("option", { value: top.id }, top.name),
    ...childCategories(top.id).map((child) => h("option", { value: child.id }, `　↳ ${child.name}`))));
}

function visibleCategories() {
  const ordered = topCategories().flatMap((category) => [category, ...childCategories(category.id)]);
  if (session.categoryFilter === "all") return ordered;
  const selected = ordered.find((category) => category.id === session.categoryFilter);
  if (!selected) return ordered;
  if (selected.parentId) return [selected];
  return [selected, ...childCategories(selected.id)];
}

function setCategoryFilter(id) {
  session.categoryFilter = id;
  render();
}

function categoryTabs(tools, filterCategories, extra = null) {
  return h("nav", { class: "category-tabs", "aria-label": "工具分类" },
    h("button", {
      type: "button",
      class: "category-tab",
      "aria-selected": session.categoryFilter === "all" ? "true" : "false",
      onclick: () => setCategoryFilter("all"),
    }, `全部（${tools.length}）`),
    filterCategories.map((category) => h("button", {
      type: "button",
      class: "category-tab",
      "aria-selected": session.categoryFilter === category.id ? "true" : "false",
      onclick: () => setCategoryFilter(category.id),
    }, `${category.name}（${categoryTotal(category.id)}）`)),
    extra);
}

function renderEmbedPage(url, title, makeActions = embedActions, variant = "") {
  const loginHint = embedLoginHint(url);
  const stageClass = `stage stage-all-tools${variant ? ` stage-${variant}` : ""}`;
  const frameClass = `all-tools-frame${variant ? ` ${variant}-frame` : ""}${loginHint ? " has-login-hint" : ""}`;
  return h("div", { class: "app" },
    sidebar({ actions: makeActions(), tabs: false }),
    chrome({ actions: makeActions() }),
    h("main", { class: stageClass, id: "content", tabindex: "-1" },
      h("div", { class: frameClass },
        loginHint,
        h("iframe", {
          src: url,
          title,
          loading: "lazy",
          allow: "fullscreen",
          referrerpolicy: "no-referrer",
        }))),
    bottomTabs());
}

function renderCardsPage(item) {
  const actions = () => embedActions();
  const cards = (item.cards || []).map((card) => {
    const frame = h("div", { class: "url-card-frame" });
    const panel = h("article", { class: "url-card", "data-id": card.id },
      h("div", { class: "url-card-head" },
        h("h2", { class: "url-card-title" }, card.title),
        openLink(card.url)),
      frame);
    mountFrame(frame, card.url, card.title);
    return panel;
  });
  return h("div", { class: "app" },
    sidebar({ actions: actions(), tabs: false }),
    chrome({ wide: true, actions: actions() }),
    h("main", { class: "stage stage-wide cards-page", id: "content", tabindex: "-1" },
      notice(),
      h("h1", { class: "kicker" }, item.label),
      h("div", { class: "cards-grid" }, cards)),
    bottomTabs());
}

function renderAllToolsTab() {
  return renderEmbedPage("https://www.luliming.xyz/tools/", "所有工具");
}

function renderExternalToolsTab() {
  return renderEmbedPage("https://www.luliming.xyz/tools/", "外部工具", embedActions, "external-tools");
}

function renderNavChild(child) {
  if (child.view === ALL_TOOLS_TAB) return renderEmbedPage("https://www.luliming.xyz/tools/", child.label);
  if (child.view === EXTERNAL_TOOLS_TAB) {
    return renderEmbedPage("https://www.luliming.xyz/tools/", child.label, embedActions, "external-tools");
  }
  if (child.view === MY_TOOLS_VIEW) return renderTools(toolContext());
  if (child.type === "cards" && child.cards?.length) return renderCardsPage(child);
  if (child.url) return renderEmbedPage(child.url, child.label, embedActions, `child-${child.color || "cyan"}`);
  return null;
}

function renderExperience() {
  return renderEmbedPage("https://www.luliming.xyz/experience/latest", "经验沉淀");
}

function renderBlog() {
  return renderEmbedPage("https://www.luliming.xyz/", "我的博客");
}

function renderGoals() {
  return renderEmbedPage("https://www.luliming.xyz/TargetSystem/today", "目标管理");
}

function renderTools(context = toolContext()) {
  if (!context.child && session.categoryFilter === ALL_TOOLS_TAB) return renderAllToolsTab();
  if (!context.child && session.categoryFilter === EXTERNAL_TOOLS_TAB) return renderExternalToolsTab();
  const tools = context.tools;
  const filterCategories = topCategories();
  if (session.categoryFilter !== "all" && !filterCategories.some((category) => category.id === session.categoryFilter)) {
    session.categoryFilter = "all";
  }
  const shown = visibleCategories();
  const topShown = shown.filter((category) => !category.parentId);
  const standalone = shown.filter((category) => category.parentId && !topShown.some((top) => top.id === category.parentId));
  const custom = Boolean(context.child || context.navItem);
  const manageLabel = "管理工具";
  const sections = tools.length
    ? [
        ...topShown.map((top) => renderToolSection(top, shown.filter((category) => category.parentId === top.id))),
        ...standalone.map((child) => h("section", { class: "tool-section tool-section-single" }, renderToolGroup(child, true))),
      ]
    : [h("article", { class: "tool-empty-panel" },
        h("p", { class: "empty-copy" }, "这里还没有工具。"),
        h("p", { class: "fine-print" },
          "到",
          h("button", { type: "button", class: "inline-action", onclick: goOrganize }, manageLabel),
          "里可以新增分类、添加网址或上传 HTML。"))];
  const actions = custom ? myToolsBrowseActions() : browseActions();
  return h("div", { class: "app" },
    sidebar({ actions, tabs: false }),
    chrome({ actions }),
    h("main", {
      class: custom
        ? `stage stage-tools tool-themed color-${context.color || "cyan"}`
        : "stage stage-tools",
      id: "content",
      tabindex: "-1",
    },
      notice(),
      categoryTabs(tools, filterCategories,
        h("button", { type: "button", class: "btn btn-small tools-manage-btn", onclick: goOrganize }, manageLabel)),
      h("div", { class: "tool-library" }, sections)),
    bottomTabs());
}

function renderToolGroup(category, nested = false) {
  const items = toolsInCategory(category.id);
  const children = nested ? [] : childCategories(category.id);
  const count = nested ? items.length : categoryTotal(category.id);
  return h("section", { class: nested ? "tool-group tool-subgroup" : "tool-group" },
    h("div", { class: "tool-group-head" },
      h("h2", {}, category.name),
      h("span", { class: "tool-count" }, `${count} 个工具`)),
    items.length
      ? h("div", { class: "tool-grid" }, items.map(toolCard))
      : children.length
        ? null
        : h("p", { class: "tool-empty" }, "这一组还没有工具。"));
}

function renderToolSection(category, children) {
  return h("section", { class: "tool-section" },
    renderToolGroup(category),
    children.length
      ? h("div", { class: "tool-subgroups" }, children.map((child) => renderToolGroup(child, true)))
      : null);
}

function iconUrl(id) {
  return `/DailyReflect/api/tools/icon/${id}`;
}

function toolIcon(tool, className = "tool-icon") {
  if (!tool.iconId) {
    return h("span", { class: className, "aria-hidden": "true" }, tool.type === "link" ? "↗" : "▤");
  }
  return h("span", { class: className, "aria-hidden": "true" },
    h("img", { src: iconUrl(tool.iconId), alt: "" }));
}

function toolCard(tool) {
  const url = tool.type === "link" ? tool.url : `/DailyReflect/api/tools/file/${tool.fileId}`;
  return h("button", {
    type: "button", class: "tool-card", title: url,
    onclick: () => window.open(url, "_blank", "noopener,noreferrer"),
  },
    toolIcon(tool),
    h("span", { class: "tool-name" }, tool.name),
    h("span", { class: "tool-card-foot" },
      h("span", { class: "tool-type" }, tool.type === "link" ? "网页" : "HTML"),
      h("span", { class: "tool-open", "aria-hidden": "true" }, "↗")));
}

function renderBrowse() {
  const child = activeSubNav();
  if (child) return renderNavChild(child);
  const custom = findNavItem(session.section);
  if (custom?.type === "cards" && custom.cards?.length) return renderCardsPage(custom);
  if (custom?.view === MY_TOOLS_VIEW) return renderTools(toolContext());
  if (custom?.url) return renderEmbedPage(custom.url, custom.label);
  if (session.section === "tools") return renderTools();
  if (session.section === "experience") return renderExperience();
  if (session.section === "blog") return renderBlog();
  if (session.section === "goals") return renderGoals();
  const meta = tabMeta(session.tab);
  const blocks = visibleBlocks();
  const wide = browseWide();
  const texts = blocks.filter((block) => block.type === "text");
  const embeds = blocks.filter((block) => block.type === "embed");
  return h("div", { class: "app" },
    sidebar({ actions: browseActions(), tabs: true }),
    chrome({ wide, actions: browseActions() }),
    h("main", { class: wide ? "stage stage-wide" : "stage", id: "content", tabindex: "-1" },
      notice(),
      h("h1", { class: "kicker" }, meta.name),
      emptyHint(),
      texts.map((block) => textPanel(block)),
      embeds.length ? freeCanvas(embeds) : null,
      blocks.length ? null : emptyPanel()),
    bottomTabs());
}

function renderToolsManage(context = toolContext()) {
  const tools = context.tools;
  const custom = Boolean(context.child || context.navItem);
  const categoryRow = (category, child = false) => h("li", { class: child ? "manage-row is-child" : "manage-row" },
    h("span", { class: "manage-row-mark", "aria-hidden": "true" }, child ? "↳" : "◆"),
    h("div", { class: "manage-row-main" },
      h("span", { class: "manage-row-name" }, category.name),
      h("span", { class: "manage-row-meta" }, `${child ? "二级分类" : "一级分类"} · ${child ? toolsInCategory(category.id).length : categoryTotal(category.id)} 个工具`)),
    h("div", { class: "row-actions" },
      h("button", { type: "button", class: "btn btn-small", onclick: () => openCategoryEditor(category) }, "编辑"),
      child ? null : h("button", { type: "button", class: "btn btn-small", onclick: () => openCategoryEditor(null, category.id) }, "添加二级"),
      h("button", { type: "button", class: "btn btn-small btn-danger", onclick: () => confirmDeleteCategory(category) }, "删除")));
  const categoryRows = [];
  topCategories().forEach((category) => {
    categoryRows.push(categoryRow(category));
    childCategories(category.id).forEach((child) => categoryRows.push(categoryRow(child, true)));
  });
  const toolRows = tools.map((tool) => h("li", { class: "manage-row" },
    toolIcon(tool, "manage-row-mark tool"),
    h("div", { class: "manage-row-main" },
      h("span", { class: "manage-row-name" }, tool.name),
      h("span", { class: "manage-row-meta" }, `${categoryName(tool.categoryId)} · ${tool.type === "link" ? "网页" : "HTML"}`)),
    h("div", { class: "row-actions" },
      h("button", { type: "button", class: "btn btn-small", onclick: () => openToolEditor(tool) }, "编辑"),
      h("button", { type: "button", class: "btn btn-small btn-danger", onclick: () => confirmDeleteTool(tool) }, "删除"))));
  const title = custom ? `整理 · ${context.label}` : "整理 · 我的工具";
  const actions = organizeActions();
  return h("div", { class: "app" },
    sidebar({ title, actions, tabs: false }),
    chrome({ title: h("h1", { class: "brand" }, title), actions }),
    h("main", { class: "stage", id: "content" },
      notice(),
      h("div", { class: "tool-manage-intro" },
        h("h1", { class: "kicker" }, "管理工具"),
        h("p", { class: "fine-print" }, custom
          ? "这里只管理这一页的分类和工具，和全局「我的工具」互不影响。"
          : "分类和工具都在这里集中管理，新增与编辑会直接弹出表单。")),
      h("div", { class: "add-row" },
        h("button", { type: "button", class: "btn btn-primary", onclick: () => openToolEditor(null) }, "添加工具"),
        h("button", { type: "button", class: "btn", onclick: () => openCategoryEditor(null) }, "新增分类"),
        h("button", { type: "button", class: "btn save-row-btn", onclick: saveAndGoBrowse }, "保存")),
      h("section", { class: "panel manage-list" },
        h("div", { class: "manage-list-head" },
          h("h2", {}, "分类"),
          h("span", { class: "manage-count" }, `${topCategories().length} 个一级 · ${categoryList().length - topCategories().length} 个二级`)),
        h("ul", { class: "rows manage-rows" }, categoryRows)),
      h("section", { class: "panel manage-list" },
        h("div", { class: "manage-list-head" },
          h("h2", {}, "工具"),
          h("span", { class: "manage-count" }, `${tools.length} 个`)),
        tools.length
          ? h("ul", { class: "rows manage-rows" }, toolRows)
          : h("p", { class: "empty-copy" }, "这里还没有工具。"))),
    bottomTabs());
}

function renderOrganize() {
  if (isMyToolsChildView() || isMyToolsNavView()) return renderToolsManage();
  if (session.section === "tools") return renderToolsManage();
  const meta = tabMeta(session.tab);
  const blocks = state.tabs[session.tab].blocks;
  const embeds = visibleBlocks().filter((block) => block.type === "embed");
  const wide = browseWide();
  return h("div", { class: "app" },
    sidebar({ title: `整理 · ${meta.label}`, actions: organizeActions(), tabs: true }),
    chrome({ wide, title: h("h1", { class: "brand" }, `整理 · ${meta.label}`), actions: organizeActions() }),
    h("main", { class: wide ? "stage stage-wide" : "stage", id: "content" },
      notice(),
      h("div", { class: "add-row" },
        h("button", { type: "button", class: "btn btn-primary", onclick: () => openTextEditor(null) }, "写一段文字"),
        h("button", { type: "button", class: "btn", onclick: () => openEmbedEditor(null) }, "贴一个网页")),
      embeds.length && window.innerWidth >= 1024 ? h("p", { class: "layout-hint" }, "拖标题移动，拖四角改大小，拖上方圆点旋转。排好后点「完成」。") : null,
      embeds.length && window.innerWidth >= 1024 ? freeCanvas(embeds) : null,
      blocks.length > 8 ? h("p", { class: "fine-print" }, "这一页开始变长了。") : null,
      blocks.length
        ? h("section", { class: "panel manage-list" }, h("ul", { class: "rows" }, blocks.map((block, index) => organizeRow(block, index, blocks.length))))
        : h("article", { class: "panel" }, h("p", { class: "empty-copy" }, meta.empty))),
    bottomTabs());
}

function organizeRow(block, index, total) {
  const row = h("li", { class: "block-row" });
  const handle = h("span", { class: "handle", draggable: "true", "aria-hidden": "true" }, Array.from({ length: 6 }, () => h("span")));
  handle.addEventListener("dragstart", (event) => {
    event.dataTransfer.setData("text/plain", block.id);
    event.dataTransfer.effectAllowed = "move";
    row.classList.add("is-dragging");
  });
  handle.addEventListener("dragend", () => row.classList.remove("is-dragging"));
  row.addEventListener("dragover", (event) => {
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
  });
  row.addEventListener("drop", (event) => {
    event.preventDefault();
    reorder(event.dataTransfer.getData("text/plain"), block.id);
  });
  row.append(
    handle,
    h("div", { class: "summary-line" },
      h("span", { class: "pill" }, block.type === "text" ? "文字" : "网页"),
      h("span", { class: "summary" }, summaryOf(block)),
      block.hidden ? h("span", { class: "badge" }, "已收起") : null),
    h("div", { class: "row-actions" },
      h("button", { type: "button", class: "btn btn-small", disabled: index === 0, onclick: () => moveBy(block.id, -1) }, "上移"),
      h("button", { type: "button", class: "btn btn-small", disabled: index === total - 1, onclick: () => moveBy(block.id, 1) }, "下移"),
      h("button", { type: "button", class: "btn btn-small", onclick: () => (block.type === "text" ? openTextEditor(block) : openEmbedEditor(block)) }, "编辑"),
      h("button", { type: "button", class: "btn btn-small", onclick: () => toggleHidden(block.id) }, block.hidden ? "打开" : "收起"),
      h("button", { type: "button", class: "btn btn-small btn-danger", onclick: () => deleteBlock(block.id) }, "删除")),
  );
  return row;
}

function bindLimited(input, max, assign, count) {
  let composing = false;
  const apply = () => {
    const next = clampText(input.value, max);
    if (next !== input.value) {
      const pos = input.selectionStart;
      input.value = next;
      if (pos != null) input.setSelectionRange(Math.min(pos, next.length), Math.min(pos, next.length));
    }
    assign(input.value);
    if (count) count.textContent = `${graphemes(input.value).length}/${max}`;
  };
  input.addEventListener("compositionstart", () => { composing = true; });
  input.addEventListener("compositionend", () => { composing = false; apply(); });
  input.addEventListener("input", () => { if (!composing) apply(); else assign(input.value); });
}

function openToolEditor(tool) {
  const categories = categoryList();
  const preferred = session.categoryFilter !== "all" && categories.some((category) => category.id === session.categoryFilter)
    ? session.categoryFilter
    : categories[0]?.id || "default";
  const editor = {
    kind: "tool",
    id: tool?.id || null,
    name: tool?.name || "",
    type: tool?.type || "link",
    url: tool?.url || "",
    fileId: tool?.fileId || "",
    fileData: "",
    fileName: "",
    iconId: tool?.iconId || "",
    iconData: "",
    iconName: "",
    categoryId: tool?.categoryId || preferred,
  };
  session.editor = editor;
  openFormDialog({ title: editor.id ? "编辑工具" : "添加工具", form: toolForm(editor) });
}

function confirmDeleteTool(tool) {
  openDialog({
    message: `删除工具「${tool.name}」？`,
    confirmLabel: "删除", cancelLabel: "取消", tone: "danger",
    onConfirm: async () => {
      const tools = toolList().filter((item) => item.id !== tool.id);
      if (!saveToolContext(tools, categoryList())) return;
      if (tool.type === "html" && tool.fileId) api.deleteToolFile(tool.fileId).catch(() => {});
      if (tool.iconId) api.deleteIcon(tool.iconId).catch(() => {});
      render();
    },
  });
}

function toolForm(editor) {
  const name = h("input", { type: "text", id: "tool-name", value: editor.name, maxlength: "40", placeholder: "工具名称" });
  const url = h("input", { type: "text", id: "tool-url", value: editor.url, placeholder: "https://example.com" });
  const file = h("input", { type: "file", id: "tool-file", accept: ".html,.htm,text/html" });
  const iconInput = h("input", {
    type: "file", id: "tool-icon",
    accept: "image/png,image/jpeg,image/webp,image/gif,.png,.jpg,.jpeg,.webp,.gif",
  });
  const categorySelect = h("select", {
    id: "tool-category",
    onchange: (event) => { editor.categoryId = event.target.value; },
  }, categoryOptions());
  categorySelect.value = editor.categoryId;
  const error = h("p", { class: "form-error", role: "alert" }, "");
  const picked = h("p", { class: "field-hint" },
    editor.fileId ? "已上传过一个 HTML，可重新选择或拖入文件替换。" : "可选择文件，也可以直接把 HTML 文件拖到弹窗里。");
  const iconPreview = h("span", { class: "icon-preview", "aria-hidden": "true" });
  const iconHint = h("p", { class: "field-hint" },
    editor.iconId ? "已设置自定义图标，可选择新图片替换。" : "支持 PNG、JPG、WEBP、GIF，不超过 1MB。");
  let previewSrc = editor.iconId ? iconUrl(editor.iconId) : "";
  const setIconPreview = (src) => {
    previewSrc = src;
    iconPreview.replaceChildren(src ? h("img", { src, alt: "" }) : (editor.type === "link" ? "↗" : "▤"));
  };
  setIconPreview(previewSrc);
  const linkFields = h("div", { class: "tool-fields" },
    h("label", { class: "field", htmlFor: "tool-url" }, h("span", {}, "网页地址"), url));
  const htmlFields = h("div", { class: "tool-fields" },
    h("label", { class: "field", htmlFor: "tool-file" }, h("span", {}, "选择 HTML 文件（不超过 2MB）"), file),
    picked);
  const iconFields = h("div", { class: "icon-fields" },
    h("label", { class: "field", htmlFor: "tool-icon" }, h("span", {}, "自定义图标（可选）"),
      h("div", { class: "icon-picker" }, iconPreview, iconInput)),
    iconHint);
  const typeSelect = h("select", { id: "tool-type", onchange: (event) => {
    editor.type = event.target.value;
    linkFields.hidden = editor.type !== "link";
    htmlFields.hidden = editor.type !== "html";
    if (!previewSrc) setIconPreview("");
  } },
    h("option", { value: "link" }, "跳转链接"),
    h("option", { value: "html" }, "上传的 HTML"));
  typeSelect.value = editor.type;
  linkFields.hidden = editor.type !== "link";
  htmlFields.hidden = editor.type !== "html";
  const setType = (type) => {
    editor.type = type;
    typeSelect.value = type;
    linkFields.hidden = type !== "link";
    htmlFields.hidden = type !== "html";
    if (!previewSrc) setIconPreview("");
  };
  const readFile = (chosen) => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("读取文件失败"));
    reader.readAsDataURL(chosen);
  });
  const isIconFile = (item) => ["image/png", "image/jpeg", "image/webp", "image/gif"].includes(item.type)
    || /\.(png|jpe?g|webp|gif)$/i.test(item.name);
  const syncInput = (input, chosen) => {
    try {
      const transfer = new DataTransfer();
      transfer.items.add(chosen);
      input.files = transfer.files;
    } catch { /* 忽略 */ }
  };
  const loadHtmlFile = async (chosen, drag = false) => {
    if (!chosen) return;
    error.textContent = "";
    if (!/\.html?$/i.test(chosen.name)) {
      error.textContent = "请选择或拖入 HTML 文件。";
      return;
    }
    if (chosen.size > 2 * 1024 * 1024) {
      error.textContent = "文件不能超过 2MB。";
      return;
    }
    setType("html");
    if (drag) syncInput(file, chosen);
    picked.textContent = `正在读取：${chosen.name}`;
    try {
      editor.fileName = chosen.name;
      editor.fileData = await readFile(chosen);
      picked.textContent = `已选择：${chosen.name}`;
    } catch (err) {
      error.textContent = err.message;
      picked.textContent = editor.fileId ? "已上传过一个 HTML，可重新选择或拖入文件替换。" : "可重新选择或拖入文件。";
    }
  };
  const loadIconFile = async (chosen, drag = false) => {
    if (!chosen) return;
    error.textContent = "";
    if (!isIconFile(chosen)) {
      error.textContent = "请选择 PNG、JPG、WEBP 或 GIF 图片。";
      return;
    }
    if (chosen.size > 1024 * 1024) {
      error.textContent = "图标不能超过 1MB。";
      return;
    }
    if (drag) syncInput(iconInput, chosen);
    iconHint.textContent = `正在读取：${chosen.name}`;
    try {
      editor.iconData = await readFile(chosen);
      editor.iconName = chosen.name;
      setIconPreview(editor.iconData);
      iconHint.textContent = `已选择：${chosen.name}`;
    } catch (err) {
      error.textContent = err.message;
      iconHint.textContent = editor.iconId ? "已设置自定义图标，可重新选择新图片替换。" : "支持 PNG、JPG、WEBP、GIF，不超过 1MB。";
    }
  };
  file.addEventListener("change", () => loadHtmlFile(file.files?.[0]));
  iconInput.addEventListener("change", () => loadIconFile(iconInput.files?.[0]));
  const dropHint = h("p", { class: "drop-hint" }, "也可以把 HTML 文件或图片图标直接拖到这里上传（HTML 2MB / 图标 1MB）");
  const form = h("form", {
    id: "tool-form", class: "tool-form",
    onsubmit: async (event) => {
      event.preventDefault();
      error.textContent = "";
      const submitButton = document.querySelector('button[type="submit"][form="tool-form"]');
      const setBusy = (busy) => {
        if (!submitButton) return;
        submitButton.disabled = busy;
        submitButton.textContent = busy ? "保存中…" : "保存";
      };
      const fail = (message) => {
        error.textContent = message;
        setBusy(false);
      };
      setBusy(true);
      const label = name.value.trim();
      if (!label) { fail("给工具起个名字。"); return; }
      let newIconId = "";
      let iconId = editor.iconId;
      if (editor.iconData) {
        try {
          iconId = (await api.uploadIcon(editor.iconData, editor.iconName)).id;
          newIconId = iconId;
        } catch (err) { fail(err.message); return; }
      }
      const discardIcon = () => { if (newIconId) api.deleteIcon(newIconId).catch(() => {}); };
      let nextTool;
      if (editor.type === "link") {
        const result = normalizeUrl(url.value);
        if (!result.ok) { discardIcon(); fail(result.message); return; }
        nextTool = { id: editor.id || crypto.randomUUID(), name: label, type: "link", url: result.url, categoryId: editor.categoryId, iconId };
      } else {
        let fileId = editor.fileId;
        if (editor.fileData) {
          try {
            fileId = (await api.uploadHtml(editor.fileData, editor.fileName)).id;
          } catch (err) { discardIcon(); fail(err.message); return; }
        }
        if (!fileId) { discardIcon(); fail("请选择或拖入 HTML 文件。"); return; }
        nextTool = { id: editor.id || crypto.randomUUID(), name: label, type: "html", fileId, categoryId: editor.categoryId, iconId };
      }
      const tools = [...toolList()];
      const index = tools.findIndex((item) => item.id === editor.id);
      const previous = index >= 0 ? tools[index] : null;
      if (index >= 0) tools[index] = nextTool; else tools.push(nextTool);
      if (!saveToolContext(tools, categoryList())) { discardIcon(); fail(session.notice || "保存失败。"); return; }
      if (previous?.type === "html" && previous.fileId !== nextTool.fileId) {
        api.deleteToolFile(previous.fileId).catch(() => {});
      }
      if (previous?.iconId && previous.iconId !== iconId) api.deleteIcon(previous.iconId).catch(() => {});
      session.dialog = null;
      session.editor = null;
      render();
    },
  },
    h("label", { class: "field", htmlFor: "tool-name" }, h("span", {}, "名称"), name),
    h("label", { class: "field", htmlFor: "tool-category" }, h("span", {}, "分类"), categorySelect),
    iconFields,
    h("label", { class: "field", htmlFor: "tool-type" }, h("span", {}, "类型"), typeSelect),
    linkFields,
    htmlFields,
    dropHint,
    error);
  const hasFiles = (event) => Array.from(event.dataTransfer?.types || []).includes("Files");
  form.addEventListener("dragenter", (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    form.classList.add("is-dragover");
  });
  form.addEventListener("dragover", (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    form.classList.add("is-dragover");
  });
  form.addEventListener("dragleave", (event) => {
    if (event.relatedTarget && form.contains(event.relatedTarget)) return;
    form.classList.remove("is-dragover");
  });
  form.addEventListener("drop", async (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    form.classList.remove("is-dragover");
    const files = Array.from(event.dataTransfer?.files || []);
    const iconFile = files.find(isIconFile);
    const htmlFile = files.find((item) => /\.html?$/i.test(item.name));
    if (iconFile) await loadIconFile(iconFile, true);
    else if (htmlFile) await loadHtmlFile(htmlFile, true);
    else error.textContent = "请选择 HTML 文件或图片图标。";
  });
  return form;
}

function openCategoryEditor(category, parentId = "") {
  const editor = {
    kind: "category",
    id: category?.id || null,
    name: category?.name || "",
    parentId: category?.parentId || parentId,
  };
  const heading = editor.id
    ? (editor.parentId ? "编辑二级分类" : "编辑一级分类")
    : (editor.parentId ? "新增二级分类" : "新增一级分类");
  session.editor = editor;
  openFormDialog({ title: heading, form: categoryForm(editor) });
}

function confirmDeleteCategory(category) {
  const categories = categoryList();
  const children = childCategories(category.id);
  if (!category.parentId && topCategories().length <= 1) {
    session.notice = "至少保留一个一级分类。";
    render();
    return;
  }
  const remaining = categories.filter((item) => item.id !== category.id);
  const fallback = category.parentId
    ? categoryById(category.parentId)
    : (children[0] || remaining.find((item) => !item.parentId) || remaining[0]);
  const message = category.parentId
    ? `删除二级分类「${category.name}」？其中的工具会移到「${fallback.name}」。`
    : children.length
      ? `删除一级分类「${category.name}」？二级分类会提升为一级，直接放在它下面的工具会移到「${fallback.name}」。`
      : `删除一级分类「${category.name}」？其中的工具会移到「${fallback.name}」。`
  openDialog({
    message,
    confirmLabel: "删除", cancelLabel: "取消", tone: "danger",
    onConfirm: () => {
      const nextCategories = remaining.map((item) => (!category.parentId && item.parentId === category.id
        ? { ...item, parentId: "" }
        : { ...item }));
      const nextTools = toolList().map((tool) => tool.categoryId === category.id
        ? { ...tool, categoryId: fallback.id }
        : { ...tool });
      if (!saveToolContext(nextTools, nextCategories)) return;
      if (session.categoryFilter === category.id) session.categoryFilter = "all";
      render();
    },
  });
}

function categoryForm(editor) {
  const name = h("input", { type: "text", id: "category-name", value: editor.name, maxlength: "20", placeholder: "分类名称" });
  const excluded = new Set([editor.id, ...(editor.id ? categoryDescendantIds(editor.id) : [])].filter(Boolean));
  const parent = h("select", { id: "category-parent" },
    h("option", { value: "" }, "一级分类"),
    topCategories().filter((category) => !excluded.has(category.id))
      .map((category) => h("option", { value: category.id }, category.name)));
  parent.value = editor.parentId && topCategories().some((category) => category.id === editor.parentId) ? editor.parentId : "";
  const error = h("p", { class: "form-error", role: "alert" }, "");
  return h("form", {
    id: "category-form", class: "tool-form",
    onsubmit: (event) => {
      event.preventDefault();
      error.textContent = "";
      const label = name.value.trim();
      if (!label) { error.textContent = "给分类起个名字。"; return; }
      const parentId = parent.value;
      if (parentId && !topCategories().some((category) => category.id === parentId)) {
        error.textContent = "上级分类不存在，请重新选择。";
        return;
      }
      if (excluded.has(parentId)) { error.textContent = "不能把自己或子分类设为上级。"; return; }
      if (editor.id && !editor.parentId && childCategories(editor.id).length && parentId) {
        error.textContent = "已有二级分类的分类不能再放到其他分类下。";
        return;
      }
      const categories = [...categoryList()];
      if (editor.id) {
        const index = categories.findIndex((category) => category.id === editor.id);
        if (index >= 0) categories[index] = { ...categories[index], name: label, parentId };
        else categories.push({ id: editor.id, name: label, parentId });
      } else {
        const id = crypto.randomUUID();
        categories.push({ id, name: label, parentId });
        session.categoryFilter = parentId || id;
      }
      if (!saveToolContext([...toolList()], categories)) { error.textContent = session.notice || "保存失败。"; return; }
      session.dialog = null;
      session.editor = null;
      render();
    },
  },
    h("label", { class: "field", htmlFor: "category-name" }, h("span", {}, "分类名称"), name),
    h("label", { class: "field", htmlFor: "category-parent" }, h("span", {}, "层级"), parent),
    h("p", { class: "field-hint" }, "一级分类可以直接放工具；二级分类挂在已有的一级分类下。"),
    error);
}

function renderEditor() {
  const editor = session.editor;
  const creating = !editor.id;
  const heading = editor.kind === "text"
    ? (creating ? "写一段文字" : "改这段文字")
    : (creating ? "贴一个网页" : "改这个网页");
  return h("div", { class: "app" },
    sidebar({ title: heading, actions: editorActions() }),
    chrome({ title: h("h1", { class: "brand" }, heading), actions: editorActions() }),
    h("main", { class: "stage", id: "content" },
      notice(),
      editor.error ? h("div", { class: "banner", role: "alert" }, h("p", {}, editor.error)) : null,
      editor.kind === "text" ? textForm(editor) : embedForm(editor)));
}

function textForm(editor) {
  const title = h("input", { type: "text", id: "text-title", value: editor.title, autocomplete: "off" });
  const body = h("textarea", { id: "text-body" });
  body.value = editor.body;
  const count = h("span", { class: "count fine-print" }, `${graphemes(editor.body).length}/${BODY_MAX}`);
  bindLimited(title, TITLE_MAX, (value) => { editor.title = value; }, null);
  bindLimited(body, BODY_MAX, (value) => { editor.body = value; }, count);
  const form = h("form", {
    id: "editor-form",
    novalidate: true,
    onsubmit: (event) => { event.preventDefault(); saveTextEditor(); },
    onkeydown: (event) => {
      if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
        event.preventDefault();
        saveTextEditor();
      }
    },
  });
  if (editor.preview) {
    form.append(
      h("article", { class: "panel" }, textBody({
        id: "preview",
        title: editor.title.trim(),
        text: {
          body: editor.body,
          todos: editor.todos.filter((todo) => todo.label.trim()),
        },
      }, { interactive: false })),
      h("button", { type: "button", class: "btn", onclick: () => { editor.preview = false; render(); } }, "返回编辑"),
    );
    return form;
  }
  const todoList = h("div", {}, editor.todos.map((todo) => {
    const field = h("input", { type: "text", value: todo.label, "aria-label": "待办", "data-todo": todo.id });
    bindLimited(field, TODO_MAX, (value) => { todo.label = value; }, null);
    return h("div", { class: "todo-edit" },
      field,
      h("button", {
        type: "button",
        class: "btn btn-small",
        onclick: () => {
          editor.todos = editor.todos.filter((item) => item.id !== todo.id);
          render();
        },
      }, "删除"));
  }));
  form.append(
    h("label", { class: "field", htmlFor: "text-title" }, h("span", {}, "标题，可以空着"), title),
    h("label", { class: "field" }, h("span", {}, "正文"), body, count),
    h("div", { class: "field" },
      h("span", {}, "待办"),
      todoList,
      h("button", {
        type: "button",
        class: "btn btn-small",
        onclick: () => {
          const id = crypto.randomUUID();
          editor.todos.push({ id, label: "", done: false });
          session.focusSelector = `[data-todo="${id}"]`;
          render();
        },
      }, "加一条待办")),
    h("button", { type: "button", class: "btn", onclick: () => { editor.preview = true; render(); } }, "看预览"),
  );
  return form;
}

function embedForm(editor) {
  const title = h("input", { type: "text", id: "embed-title", value: editor.title, autocomplete: "off" });
  const url = h("input", {
    type: "text",
    id: "embed-url",
    value: editor.url,
    inputmode: "url",
    autocapitalize: "off",
    spellcheck: "false",
    placeholder: "example.com",
    "aria-invalid": editor.error ? "true" : "false",
  });
  bindLimited(title, TITLE_MAX, (value) => { editor.title = value; }, null);
  url.addEventListener("input", () => {
    editor.url = url.value;
    editor.error = "";
    window.clearTimeout(embedPreviewTimer);
    embedPreviewTimer = window.setTimeout(updateEmbedPreview, 400);
  });
  const preview = h("div", { "data-embed-preview": "true" });
  const form = h("form", {
    id: "editor-form",
    novalidate: true,
    onsubmit: (event) => { event.preventDefault(); saveEmbedEditor(); },
  },
  h("label", { class: "field", htmlFor: "embed-title" }, h("span", {}, "标题，可以空着"), title),
  h("label", { class: "field", htmlFor: "embed-url" }, h("span", {}, "网址"), url),
  h("fieldset", { class: "field" },
    h("legend", {}, "高度"),
    ...["fit", "half", "tall"].map((height) => {
      const label = height === "fit" ? "贴合首屏" : height === "half" ? "一半" : "加长";
      return h("label", { class: "choice" },
        h("input", {
          type: "radio",
          name: "height",
          value: height,
          checked: editor.height === height,
          onchange: () => { editor.height = height; },
        }),
        label);
    })),
  preview,
  h("p", { class: "fine-print" }, "可以留下。有些网站不允许被嵌进来，嵌不进时，用新标签打开就好。"));
  return form;
}

let embedPreviewTimer = 0;

function updateEmbedPreview() {
  const box = document.querySelector("[data-embed-preview]");
  const editor = session.editor;
  if (!box || editor?.kind !== "embed") return;
  const normalized = normalizeUrl(editor.url);
  if (!editor.url.trim()) {
    box.replaceChildren(h("p", { class: "fine-print" }, "贴上网址后，这里会试着嵌一次。"));
    return;
  }
  if (!normalized.ok) {
    box.replaceChildren(h("p", { class: "fine-print" }, "请贴网页地址"));
    return;
  }
  if (box.dataset.url === normalized.url && box.querySelector("iframe, .embed-fallback")) return;
  box.dataset.url = normalized.url;
  const frame = h("div", { class: "embed-frame", "data-height": "half" });
  box.replaceChildren(frame);
  mountFrame(frame, normalized.url, editor.title);
}

function periodHint(draft) {
  const result = validatePeriods({
    morning: { start: draft.morning },
    noon: { start: draft.noon },
    evening: { start: draft.evening },
  });
  if (!result.ok) return result.message;
  const tab = tabForTime({
    morning: { start: draft.morning },
    noon: { start: draft.noon },
    evening: { start: draft.evening },
  }, new Date());
  return `按这个分法，现在会打开「${tabMeta(tab).label}」。`;
}

function updateNavItems(mutator) {
  const next = structuredClone(state);
  next.navItems = normalizeNavItems(mutator(next.navItems));
  const visible = new Set(next.navItems.filter((item) => !item.hidden).map((item) => item.id));
  if (!visible.size) {
    const fallback = next.navItems.find((item) => item.id === "reflect");
    if (fallback) {
      fallback.hidden = false;
      visible.add(fallback.id);
    }
  }
  if (!visible.has(session.section)) {
    const fallbackId = visible.values().next().value || "reflect";
    session.section = fallbackId;
    next.lastSection = fallbackId;
    session.view = "browse";
    session.editor = null;
    session.periodDraft = null;
  }
  if (!persist(next)) return false;
  render();
  return true;
}

function moveNavItem(id, delta) {
  const items = navItems().slice();
  const from = items.findIndex((item) => item.id === id);
  const to = from + delta;
  if (from < 0 || to < 0 || to >= items.length) return;
  [items[from], items[to]] = [items[to], items[from]];
  updateNavItems(() => items);
}

function toggleNavItem(id) {
  const item = findNavItem(id);
  if (item && !item.hidden && visibleNavItems().length === 1) {
    session.notice = "至少保留一个导航。";
    render();
    return;
  }
  updateNavItems((items) => items.map((entry) => entry.id === id ? { ...entry, hidden: !entry.hidden } : entry));
}

function confirmDeleteNav(item) {
  if (!item) return;
  if (!item.hidden && visibleNavItems().length === 1) {
    session.notice = "至少保留一个导航。";
    render();
    return;
  }
  const message = isBuiltinNav(item.id)
    ? `删除导航「${item.label}」？内置页面内容不会删除，只是不再显示这个入口；可以用“恢复默认”找回。`
    : `删除导航「${item.label}」？页面内容不会删除，只是不再显示这个入口。`;
  openDialog({
    message,
    confirmLabel: "删除",
    cancelLabel: "取消",
    tone: "danger",
    onConfirm: () => updateNavItems((items) => items.filter((entry) => entry.id !== item.id)),
  });
}

function updateNavChildren(parentId, mutator) {
  const next = structuredClone(state);
  const parent = next.navItems.find((entry) => entry.id === parentId);
  if (!parent) return;
  parent.children = normalizeNavChildren(mutator(navChildren(parent)));
  if (session.section === parentId && session.subSection
    && !parent.children.some((child) => child.id === session.subSection && !child.hidden)) {
    session.subSection = null;
    next.lastSubSection = null;
  }
  if (!persist(next)) return;
  render();
}

function toggleNavChild(parentId, childId) {
  updateNavChildren(parentId, (children) => children.map((child) =>
    child.id === childId ? { ...child, hidden: !child.hidden } : child));
}

function moveNavChild(parentId, childId, delta) {
  updateNavChildren(parentId, (children) => {
    const items = [...children];
    const from = items.findIndex((child) => child.id === childId);
    const to = from + delta;
    if (from < 0 || to < 0 || to >= items.length) return items;
    [items[from], items[to]] = [items[to], items[from]];
    return items;
  });
}

function confirmDeleteNavChild(parentId, child) {
  if (!child) return;
  openDialog({
    message: `删除子导航「${child.label}」？可以随时用“恢复默认”找回内置子项。`,
    confirmLabel: "删除",
    cancelLabel: "取消",
    tone: "danger",
    onConfirm: () => updateNavChildren(parentId, (children) => children.filter((entry) => entry.id !== child.id)),
  });
}

function openNavEditor(item = null) {
  const builtin = !!item && isBuiltinNav(item.id);
  const custom = !builtin;
  const labelInput = h("input", { type: "text", maxlength: "16", required: "required", value: item?.label || "" });
  const hint = h("p", { class: "fine-print" }, "");

  const colorSelect = h("select", {},
    h("option", { value: "cyan" }, "青色"),
    h("option", { value: "purple" }, "紫色"),
    h("option", { value: "pink" }, "粉色"),
    h("option", { value: "green" }, "绿色"));
  colorSelect.value = normalizeNavColor(item?.color);

  const typeSelect = h("select", {},
    h("option", { value: "embed" }, "内嵌网页"),
    h("option", { value: "cards" }, "网页卡片墙"),
    h("option", { value: MY_TOOLS_VIEW }, "我的工具页"));
  typeSelect.value = item?.view || (item?.type === "cards" ? "cards" : "embed");

  const urlInput = h("input", { type: "url", value: item?.url || "", placeholder: "https://example.com" });
  const embedFields = h("div", { class: "nav-type-fields" },
    h("label", { class: "field" }, h("span", {}, "网页地址"), urlInput),
    builtin
      ? h("p", { class: "fine-print" }, "留空则继续使用原来的内置页面。")
      : h("p", { class: "fine-print" }, "填写要整页嵌入的网址。"));

  const cardList = h("div", { class: "nav-card-list" });
  const addCardRow = (card = {}) => {
    const titleInput = h("input", { type: "text", maxlength: "20", value: card.title || "", placeholder: "每日英语" });
    const cardUrlInput = h("input", { type: "url", value: card.url || "", placeholder: "https://example.com" });
    const row = h("div", { class: "nav-card-row", dataset: { id: card.id || `card-${crypto.randomUUID()}` } },
      h("label", { class: "field" }, h("span", {}, "卡片名称"), titleInput),
      h("label", { class: "field" }, h("span", {}, "网页地址"), cardUrlInput),
      h("button", {
        type: "button",
        class: "btn btn-small btn-danger",
        onclick: () => {
          if (cardList.children.length > 1) row.remove();
          else {
            titleInput.value = "";
            cardUrlInput.value = "";
          }
        },
      }, "删除"));
    cardList.append(row);
  };
  const seedCards = Array.isArray(item?.cards) && item.cards.length ? item.cards : [{}];
  seedCards.forEach(addCardRow);
  const cardsFields = h("div", { class: "nav-type-fields" },
    cardList,
    h("button", {
      type: "button",
      class: "btn btn-small",
      onclick: () => {
        if (cardList.children.length >= 12) {
          hint.textContent = "最多添加 12 张卡片。";
          return;
        }
        hint.textContent = "";
        addCardRow();
      },
    }, "添加卡片"),
    h("p", { class: "fine-print" }, "每张卡片填一个标题和网址，最多 12 张。"));

  const syncFields = () => {
    embedFields.hidden = typeSelect.value !== "embed";
    cardsFields.hidden = typeSelect.value !== "cards";
  };
  typeSelect.addEventListener("change", syncFields);
  syncFields();

  const form = h("form", {
    id: "nav-editor-form",
    class: "nav-form",
    onsubmit: (event) => {
      event.preventDefault();
      hint.textContent = "";
      const label = labelInput.value.trim();
      if (!label) {
        hint.textContent = "请填导航名称。";
        return;
      }
      const data = {
        id: item?.id || `custom-${crypto.randomUUID()}`,
        label,
        hidden: item?.hidden || false,
        color: colorSelect.value,
        children: navChildren(item),
      };
      if (custom) {
        if (typeSelect.value === MY_TOOLS_VIEW) {
          data.view = MY_TOOLS_VIEW;
          data.categories = item?.categories || defaultState().categories;
          data.tools = item?.tools || [];
        } else if (typeSelect.value === "cards") {
          const cards = [];
          for (const row of cardList.children) {
            const inputs = row.querySelectorAll("input");
            const title = inputs[0].value.trim();
            if (!title) {
              hint.textContent = "请填每张卡片的名称。";
              return;
            }
            const result = normalizeUrl(inputs[1].value);
            if (!result.ok) {
              hint.textContent = `卡片「${title}」：${result.message}`;
              return;
            }
            cards.push({ id: row.dataset.id, title, url: result.url });
          }
          if (!cards.length) {
            hint.textContent = "至少添加一张卡片。";
            return;
          }
          data.type = "cards";
          data.cards = cards;
        } else {
          const result = normalizeUrl(urlInput.value);
          if (!result.ok) {
            hint.textContent = result.message;
            return;
          }
          data.type = "embed";
          data.url = result.url;
        }
      } else if (builtin && urlInput.value.trim()) {
        const result = normalizeUrl(urlInput.value);
        if (!result.ok) {
          hint.textContent = result.message;
          return;
        }
        data.type = "embed";
        data.url = result.url;
      }
      const normalized = normalizeNavItem(data);
      if (!normalized) {
        hint.textContent = "这份导航还不能保存。";
        return;
      }
      const next = structuredClone(state);
      const index = next.navItems.findIndex((entry) => entry.id === normalized.id);
      if (index >= 0) next.navItems[index] = normalized;
      else next.navItems.push(normalized);
      if (!persist(next)) {
        hint.textContent = session.notice;
        return;
      }
      closeDialog();
    },
  },
    h("label", { class: "field" }, h("span", {}, "导航名称"), labelInput),
    h("label", { class: "field" }, h("span", {}, "颜色"), colorSelect),
    custom ? h("label", { class: "field" }, h("span", {}, "类型"), typeSelect) : null,
    embedFields,
    custom ? cardsFields : null,
    hint);
  openFormDialog({ title: item ? "编辑导航" : "添加导航", form, confirmLabel: "保存" });
}

function openNavChildEditor(parent, item = null) {
  if (!parent) return;
  const labelInput = h("input", { type: "text", maxlength: "16", required: "required", value: item?.label || "" });
  const hint = h("p", { class: "fine-print" }, "");

  const colorSelect = h("select", {},
    h("option", { value: "cyan" }, "青色"),
    h("option", { value: "purple" }, "紫色"),
    h("option", { value: "pink" }, "粉色"),
    h("option", { value: "green" }, "绿色"));
  colorSelect.value = normalizeNavColor(item?.color);

  const typeSelect = h("select", {},
    h("option", { value: "embed" }, "内嵌网页"),
    h("option", { value: "cards" }, "网页卡片墙"),
    h("option", { value: ALL_TOOLS_TAB, hidden: true }, "所有工具页"),
    h("option", { value: EXTERNAL_TOOLS_TAB, hidden: true }, "外部工具页"),
    h("option", { value: MY_TOOLS_VIEW }, "我的工具页"));
  typeSelect.value = item?.view || (item?.type === "cards" ? "cards" : "embed");

  const urlInput = h("input", { type: "url", value: item?.url || "", placeholder: "https://example.com" });
  const embedFields = h("div", { class: "nav-type-fields" },
    h("label", { class: "field" }, h("span", {}, "网页地址"), urlInput));

  const cardList = h("div", { class: "nav-card-list" });
  const addCardRow = (card = {}) => {
    const titleInput = h("input", { type: "text", maxlength: "20", value: card.title || "", placeholder: "每日英语" });
    const cardUrlInput = h("input", { type: "url", value: card.url || "", placeholder: "https://example.com" });
    const row = h("div", { class: "nav-card-row", dataset: { id: card.id || `card-${crypto.randomUUID()}` } },
      h("label", { class: "field" }, h("span", {}, "卡片名称"), titleInput),
      h("label", { class: "field" }, h("span", {}, "网页地址"), cardUrlInput),
      h("button", {
        type: "button",
        class: "btn btn-small btn-danger",
        onclick: () => {
          if (cardList.children.length > 1) row.remove();
          else {
            titleInput.value = "";
            cardUrlInput.value = "";
          }
        },
      }, "删除"));
    cardList.append(row);
  };
  const seedCards = Array.isArray(item?.cards) && item.cards.length ? item.cards : [{}];
  seedCards.forEach(addCardRow);
  const cardsFields = h("div", { class: "nav-type-fields" },
    cardList,
    h("button", {
      type: "button",
      class: "btn btn-small",
      onclick: () => {
        if (cardList.children.length >= 12) {
          hint.textContent = "最多添加 12 张卡片。";
          return;
        }
        hint.textContent = "";
        addCardRow();
      },
    }, "添加卡片"),
    h("p", { class: "fine-print" }, "每张卡片填一个标题和网址，最多 12 张。"));

  const syncFields = () => {
    embedFields.hidden = typeSelect.value !== "embed";
    cardsFields.hidden = typeSelect.value !== "cards";
  };
  typeSelect.addEventListener("change", syncFields);
  syncFields();

  const form = h("form", {
    id: "nav-editor-form",
    class: "nav-form",
    onsubmit: (event) => {
      event.preventDefault();
      hint.textContent = "";
      const label = labelInput.value.trim();
      if (!label) {
        hint.textContent = "请填子导航名称。";
        return;
      }
      const data = {
        id: item?.id || `child-${crypto.randomUUID()}`,
        label,
        hidden: item?.hidden || false,
        color: colorSelect.value,
      };
      if ([ALL_TOOLS_TAB, EXTERNAL_TOOLS_TAB, MY_TOOLS_VIEW].includes(typeSelect.value)) {
        data.view = typeSelect.value;
        if (typeSelect.value === MY_TOOLS_VIEW) {
          data.categories = item?.categories || defaultState().categories;
          data.tools = item?.tools || [];
        }
      } else if (typeSelect.value === "cards") {
        const cards = [];
        for (const row of cardList.children) {
          const inputs = row.querySelectorAll("input");
          const title = inputs[0].value.trim();
          if (!title) {
            hint.textContent = "请填每张卡片的名称。";
            return;
          }
          const result = normalizeUrl(inputs[1].value);
          if (!result.ok) {
            hint.textContent = `卡片「${title}」：${result.message}`;
            return;
          }
          cards.push({ id: row.dataset.id, title, url: result.url });
        }
        if (!cards.length) {
          hint.textContent = "至少添加一张卡片。";
          return;
        }
        data.type = "cards";
        data.cards = cards;
      } else {
        const result = normalizeUrl(urlInput.value);
        if (!result.ok) {
          hint.textContent = result.message;
          return;
        }
        data.type = "embed";
        data.url = result.url;
      }
      const normalized = normalizeNavChildren([data])[0];
      if (!normalized) {
        hint.textContent = "这份子导航还不能保存。";
        return;
      }
      updateNavChildren(parent.id, (children) => {
        const next = [...children];
        const index = next.findIndex((child) => child.id === normalized.id);
        if (index >= 0) next[index] = normalized;
        else next.push(normalized);
        return next;
      });
      closeDialog();
    },
  },
    h("label", { class: "field" }, h("span", {}, "子导航名称"), labelInput),
    h("label", { class: "field" }, h("span", {}, "颜色"), colorSelect),
    h("label", { class: "field" }, h("span", {}, "页面类型"), typeSelect),
    embedFields,
    cardsFields,
    hint);
  openFormDialog({ title: item ? "编辑子导航" : `添加子导航 · ${parent.label}`, form, confirmLabel: "保存" });
}

function resetNavItems() {
  openDialog({
    message: "恢复默认导航？自定义入口、网址修改和顺序都会回到初始状态。",
    confirmLabel: "恢复",
    cancelLabel: "取消",
    tone: "danger",
    onConfirm: () => {
      const next = structuredClone(state);
      next.navItems = defaultState().navItems;
      session.section = "reflect";
      session.subSection = null;
      next.lastSection = "reflect";
      next.lastSubSection = null;
      session.view = "browse";
      session.editor = null;
      session.periodDraft = null;
      if (!persist(next)) {
        render();
        return;
      }
      render();
    },
  });
}

function navChildMeta(child) {
  if (child.view === ALL_TOOLS_TAB) return "所有工具页";
  if (child.view === EXTERNAL_TOOLS_TAB) return "外部工具页";
  if (child.view === MY_TOOLS_VIEW) {
    return `我的工具页 · ${Array.isArray(child.tools) ? child.tools.length : 0} 个工具`;
  }
  if (child.type === "cards") return `${child.cards?.length || 0} 张网页卡片`;
  return clampText(child.url || "", 42);
}

function navPanel() {
  const items = navItems();
  const rows = h("ul", { class: "rows nav-rows" }, items.map((item, index) => {
    const builtin = isBuiltinNav(item.id);
    const meta = item.view === MY_TOOLS_VIEW
      ? `我的工具页 · ${Array.isArray(item.tools) ? item.tools.length : 0} 个工具`
      : item.type === "cards"
        ? `${item.cards?.length || 0} 张网页卡片`
        : item.url ? clampText(item.url, 42) : builtin ? "内置分区" : "";
    const children = navChildren(item);
    const childRows = h("ul", { class: "rows nav-subrows" }, children.map((child, childIndex) =>
      h("li", { class: `manage-row nav-row nav-subrow${child.hidden ? " is-hidden" : ""}` },
        h("span", { class: `nav-color-dot color-${child.color || "cyan"}`, "aria-hidden": "true" }),
        h("div", { class: "manage-row-main" },
          h("span", { class: "manage-row-name" }, child.label),
          h("span", { class: "manage-row-meta" }, navChildMeta(child))),
        h("div", { class: "row-actions nav-actions" },
          h("button", { type: "button", class: "btn btn-small", disabled: childIndex === 0, onclick: () => moveNavChild(item.id, child.id, -1) }, "↑"),
          h("button", { type: "button", class: "btn btn-small", disabled: childIndex === children.length - 1, onclick: () => moveNavChild(item.id, child.id, 1) }, "↓"),
          h("button", { type: "button", class: "btn btn-small", onclick: () => openNavChildEditor(item, child) }, "编辑"),
          h("button", { type: "button", class: "btn btn-small", onclick: () => toggleNavChild(item.id, child.id) }, child.hidden ? "显示" : "隐藏"),
          h("button", { type: "button", class: "btn btn-small btn-danger", onclick: () => confirmDeleteNavChild(item.id, child) }, "删除")))));
    return h("li", { class: `nav-item${item.hidden ? " is-hidden" : ""}` },
      h("div", { class: "manage-row nav-row" },
        h("span", { class: `manage-row-mark color-${item.color || "cyan"}`, "aria-hidden": "true" }, builtin ? "◆" : "↗"),
        h("div", { class: "manage-row-main" },
          h("span", { class: "manage-row-name" }, item.label),
          h("span", { class: "manage-row-meta" }, meta)),
        h("div", { class: "row-actions nav-actions" },
          h("button", { type: "button", class: "btn btn-small", disabled: index === 0, onclick: () => moveNavItem(item.id, -1) }, "↑"),
          h("button", { type: "button", class: "btn btn-small", disabled: index === items.length - 1, onclick: () => moveNavItem(item.id, 1) }, "↓"),
          h("button", { type: "button", class: "btn btn-small", onclick: () => openNavEditor(item) }, "编辑"),
          h("button", { type: "button", class: "btn btn-small", onclick: () => toggleNavItem(item.id) }, item.hidden ? "显示" : "隐藏"),
          h("button", { type: "button", class: "btn btn-small btn-danger", onclick: () => confirmDeleteNav(item) }, "删除"))),
      childRows,
      h("div", { class: "nav-sub-actions" },
        h("button", { type: "button", class: "btn btn-small", onclick: () => openNavChildEditor(item) }, "添加子导航")));
  }));
  return h("section", { class: "panel" },
    h("h2", { class: "panel-title" }, "左侧导航"),
    h("p", { class: "fine-print" }, "一级导航和子导航都可以改名、设置网址、调整顺序、隐藏或删除。子导航支持内嵌网页、网页卡片墙和内置工具页，并用颜色区分。"),
    rows,
    h("div", { class: "choice-row" },
      h("button", { type: "button", class: "btn", onclick: () => openNavEditor() }, "添加导航"),
      h("button", { type: "button", class: "btn", onclick: resetNavItems }, "恢复默认")));
}

function renderSettings() {
  const draft = session.periodDraft;
  const customTools = isMyToolsChildView() || isMyToolsNavView();
  const canOrganize = customTools || session.section === "tools" || session.section === "reflect";
  const hint = h("p", { class: "fine-print", id: "period-hint" }, periodHint(draft));
  const error = h("p", { class: "fine-print", id: "period-error" });
  const themeOption = (id, name, desc) => h("button", {
    type: "button",
    class: "theme-option",
    "aria-pressed": state.theme === id ? "true" : "false",
    onclick: () => {
      if (state.theme === id) return;
      const next = structuredClone(state);
      next.theme = id;
      if (!persist(next)) return;
      render();
    },
  },
    h("span", { class: `theme-swatch ${id}`, "aria-hidden": "true" }),
    h("span", { class: "theme-copy" },
      h("span", { class: "theme-name" }, name),
      h("span", { class: "theme-desc" }, desc)));
  const inputs = {};
  for (const tab of TABS.filter((item) => !item.special)) {
    inputs[tab.id] = h("input", { type: "time", id: `start-${tab.id}`, value: draft[tab.id], required: "required" });
    inputs[tab.id].addEventListener("input", () => {
      draft[tab.id] = clockValue(inputs[tab.id].value);
      hint.textContent = periodHint(draft);
      error.textContent = "";
    });
  }
  const openByTime = h("input", { type: "checkbox", checked: state.openByTime });
  openByTime.addEventListener("change", () => {
    const next = structuredClone(state);
    next.openByTime = openByTime.checked;
    if (!persist(next)) render();
  });
  return h("div", { class: "app" },
    sidebar({ title: "设置", actions: settingsActions() }),
    chrome({ title: h("h1", { class: "brand" }, "设置"), actions: settingsActions() }),
    h("main", { class: "stage settings-page", id: "content" },
      notice(),
      h("div", { class: "settings-intro" },
        h("h1", { class: "kicker" }, "设置"),
        h("p", { class: "fine-print" }, "把常用习惯放在这里，慢慢调整就好。")),
      h("section", { class: "panel" },
        h("h2", { class: "panel-title" }, "打开时"),
        h("label", { class: "switch" }, openByTime, "按时间打开"),
        h("p", { class: "fine-print" }, "打开时进入当前时段。关掉后，停在上次看的那一页。")),
      canOrganize
        ? h("section", { class: "panel" },
          h("h2", { class: "panel-title" }, "整理"),
          h("p", { class: "fine-print" }, customTools
            ? "只管理这一页的分类和工具，和全局「我的工具」互不影响。"
            : session.section === "tools"
              ? "分类和工具都在这里集中管理。"
              : "把这一页的文字和网页卡片排成你喜欢的样子。"),
          h("button", {
            type: "button",
            class: "btn",
            onclick: () => confirmLeave(goOrganize),
          }, customTools || session.section === "tools" ? "管理工具" : "整理这一页"))
        : null,
      navPanel(),
      h("section", { class: "panel" },
        h("h2", { class: "panel-title" }, "主题"),
        h("div", { class: "theme-options", role: "group", "aria-label": "页面主题" },
          themeOption("light", "纸张", "柔和暖色，安安静静。"),
          themeOption("cyber", "赛博朋克", "霓虹暗色，今晚更亮。"))),
      h("section", { class: "panel" },
        h("h2", { class: "panel-title" }, "时段"),
        h("form", {
          id: "period-form",
          onsubmit: (event) => {
            event.preventDefault();
            const periods = {
              morning: { start: clockValue(draft.morning) },
              noon: { start: clockValue(draft.noon) },
              evening: { start: clockValue(draft.evening) },
            };
            const result = validatePeriods(periods);
            if (!result.ok) {
              hint.textContent = result.message;
              error.textContent = "";
              return;
            }
            const next = structuredClone(state);
            next.periods = periods;
            if (!persist(next)) {
              error.textContent = session.notice;
              return;
            }
            draft.morning = periods.morning.start;
            draft.noon = periods.noon.start;
            draft.evening = periods.evening.start;
            session.periodBaseline = JSON.stringify(draft);
            error.textContent = "";
            hint.textContent = "时段已留下。下次打开会按新的分法进入。";
          },
        },
        ...TABS.filter((item) => !item.special).map((tab) => h("label", { class: "field", htmlFor: `start-${tab.id}` }, h("span", {}, `${tab.label}的开始`), inputs[tab.id])),
        h("p", { class: "fine-print" }, "每一段从自己的开始时间，接到下一段。"),
        hint,
        error,
        h("button", { type: "submit", class: "btn btn-primary" }, "保存时段"))),
      h("section", { class: "panel" },
        h("h2", { class: "panel-title" }, "备份"),
        h("div", { class: "choice-row" },
          h("button", { type: "button", class: "btn", onclick: exportBackup }, "导出备份"),
          h("label", { class: "btn" }, "导入备份", h("input", {
            type: "file",
            accept: "application/json",
            class: "sr-only",
            onchange: (event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              importBackup(file);
            },
          })))),
      h("section", { class: "panel" },
        h("h2", { class: "panel-title" }, "关于"),
        h("p", {}, "一天三次，只看你为自己留下的那一页。"),
        h("p", { class: "fine-print" }, "有些网站不允许被嵌进来。嵌不进时，用新标签打开就好。内容只留在这台设备的浏览器里。")),
      h("section", { class: "panel" },
        h("h2", { class: "panel-title" }, "清除"),
        h("button", {
          type: "button",
          class: "btn btn-danger",
          onclick: () => openDialog({
            message: session.unreadable
              ? "这会清掉浏览器里留着的那份记录，包括现在认不出来的内容。"
              : "会清掉三页内容、时段设置和勾选。清掉就找不回来了。",
            confirmLabel: "清掉",
            cancelLabel: "取消",
            tone: "danger",
            onConfirm: clearAll,
          }),
        }, "清除本机数据")),
      ...accountPanel()));
}

function accountPanel() {
  const name = session.user?.username || "";
  const oldPass = h("input", { type: "password", id: "pw-old", autocomplete: "current-password", required: "required" });
  const newPass = h("input", { type: "password", id: "pw-new", autocomplete: "new-password", required: "required" });
  const pwHint = h("p", { class: "fine-print" }, "");
  const panels = [
    h("section", { class: "panel" },
      h("h2", { class: "panel-title" }, "账号"),
      h("p", { class: "fine-print" }, `当前登录：${name}`),
      h("form", {
        class: "account-form",
        onsubmit: async (event) => {
          event.preventDefault();
          pwHint.textContent = "";
          try {
            await api.changePassword(oldPass.value, newPass.value);
            oldPass.value = "";
            newPass.value = "";
            pwHint.textContent = "密码已更新。";
          } catch (error) { pwHint.textContent = error.message; }
        },
      },
        h("label", { class: "field", htmlFor: "pw-old" }, h("span", {}, "原密码"), oldPass),
        h("label", { class: "field", htmlFor: "pw-new" }, h("span", {}, "新密码（至少 6 位）"), newPass),
        h("button", { type: "submit", class: "btn" }, "修改密码")),
      pwHint,
      h("button", { type: "button", class: "btn btn-danger", onclick: handleLogout }, "退出登录")),
  ];
  if (session.user?.isAdmin) {
    const newName = h("input", { type: "text", id: "new-user-name", autocomplete: "off", required: "required" });
    const newPassword = h("input", { type: "password", id: "new-user-pass", autocomplete: "new-password", required: "required" });
    const addHint = h("p", { class: "fine-print" }, "");
    const rows = session.users === null
      ? h("p", { class: "fine-print" }, "正在读取账号…")
      : h("ul", { class: "rows account-rows" }, session.users.map((user) => h("li", { class: "account-row" },
          h("div", { class: "account-row-main" },
            h("span", { class: "account-name" }, user.username),
            user.isAdmin ? h("span", { class: "badge" }, "管理员") : null),
          h("div", { class: "row-actions" },
            h("button", {
              type: "button", class: "btn btn-small",
              onclick: async () => {
                const password = window.prompt(`给 ${user.username} 设置新密码（至少 6 位）`);
                if (!password) return;
                try {
                  await api.resetPassword(user.id, password);
                  session.users = (await api.users()).users;
                  render();
                } catch (error) { session.notice = error.message; render(); }
              },
            }, "重置密码"),
            user.username === name ? null : h("button", {
              type: "button", class: "btn btn-small btn-danger",
              onclick: () => openDialog({
                message: `确定删除账号 ${user.username}？这个账号的设置也会一起删除。`,
                confirmLabel: "删除", cancelLabel: "取消", tone: "danger",
                onConfirm: async () => {
                  try {
                    await api.deleteUser(user.id);
                    session.users = (await api.users()).users;
                  } catch (error) { session.notice = error.message; }
                  render();
                },
              }),
            }, "删除")))));
    panels.push(h("section", { class: "panel" },
      h("h2", { class: "panel-title" }, "账号管理"),
      rows,
      h("form", {
        class: "account-form",
        onsubmit: async (event) => {
          event.preventDefault();
          addHint.textContent = "";
          try {
            await api.addUser(newName.value.trim(), newPassword.value, false);
            newName.value = "";
            newPassword.value = "";
            session.users = (await api.users()).users;
            render();
          } catch (error) { addHint.textContent = error.message; }
        },
      },
        h("label", { class: "field", htmlFor: "new-user-name" }, h("span", {}, "新账号"), newName),
        h("label", { class: "field", htmlFor: "new-user-pass" }, h("span", {}, "密码（至少 6 位）"), newPassword),
        h("button", { type: "submit", class: "btn btn-primary" }, "添加账号")),
      addHint));
  }
  return panels;
}

function clockValue(value) {
  const match = /^(\d{2}):(\d{2})/.exec(value || "");
  return match ? `${match[1]}:${match[2]}` : value || "";
}

function exportBackup() {
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = h("a", { href: url, download: "每日三省-备份.json" });
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function importBackup(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    const parsed = parseStored(String(reader.result || ""));
    if (!parsed.ok) {
      session.notice = "这份备份认不出来，原来的内容还在。";
      render();
      return;
    }
    openDialog({
      message: "用这份备份替换现在的内容？",
      confirmLabel: "替换",
      cancelLabel: "取消",
      tone: "danger",
      onConfirm: () => {
        if (!persist(parsed.state)) {
          render();
          return;
        }
        session.unreadable = false;
        session.section = savedSection();
        restoreSubSection();
        session.tab = state.openByTime ? tabForTime(state.periods, new Date()) : state.lastTab;
        session.view = state.seenCover ? "browse" : "cover";
        session.editor = null;
        render();
      },
    });
  };
  reader.readAsText(file);
}

function clearAll() {
  try {
    store.clear();
    const fresh = defaultState();
    store.save(fresh, { force: true });
    state = fresh;
    session.unreadable = false;
    session.notice = "";
    session.editor = null;
    session.periodDraft = null;
    session.tab = tabForTime(fresh.periods, new Date());
    session.view = "cover";
    try { sessionStorage.removeItem("daily-reflect-hint-hidden"); } catch { /* 忽略 */ }
  } catch (error) {
    session.notice = messageFor(error);
  }
  render();
}

function renderDialog() {
  const dialog = session.dialog;
  if (!dialog) return null;
  if (dialog.formDialog) {
    return h("div", {
      class: "dialog-back",
      onclick: (event) => { if (event.target === event.currentTarget) closeDialog(); },
    },
      h("div", { role: "dialog", class: "dialog dialog-form", "aria-modal": "true", "aria-labelledby": "dialog-title" },
        h("div", { class: "dialog-head" },
          h("h2", { id: "dialog-title" }, dialog.title),
          h("button", { type: "button", class: "dialog-close", "aria-label": "关闭", onclick: closeDialog }, "×")),
        dialog.form,
        h("div", { class: "dialog-actions" },
          h("button", { type: "button", class: "btn", "data-dialog-cancel": "true", onclick: closeDialog }, dialog.cancelLabel),
          h("button", { type: "submit", class: "btn btn-primary", form: dialog.form.id }, dialog.confirmLabel))));
  }
  return h("div", { class: "dialog-back" },
    h("div", { role: "dialog", class: "dialog", "aria-modal": "true", "aria-labelledby": "dialog-text" },
      h("p", { id: "dialog-text" }, dialog.message),
      h("div", { class: "dialog-actions" },
        h("button", {
          type: "button",
          class: dialog.tone === "danger" ? "btn btn-danger" : "btn btn-primary",
          onclick: () => {
            const action = dialog.onConfirm;
            session.dialog = null;
            action();
          },
        }, dialog.confirmLabel),
        h("button", { type: "button", class: "btn", "data-dialog-cancel": "true", onclick: closeDialog }, dialog.cancelLabel))));
}

function focusSelectedTab() {
  const nodes = [...document.querySelectorAll(`[data-tab="${session.focusTabId}"]`)];
  const visible = nodes.find((node) => node.getClientRects().length > 0);
  visible?.focus();
  session.focusTabId = "";
}

function render() {
  clearEmbedTimers();
  document.body.dataset.theme = state.theme === "cyber" ? "cyber" : "light";
  document.body.dataset.period = session.tab;
  document.body.dataset.section = session.section;
  const single = session.view === "browse" && isSingleFit() && window.innerWidth < 1024;
  document.body.classList.toggle("single-fit", single);
  document.body.classList.toggle("has-tabs", isVisibleNav("reflect") && session.section === "reflect" && (session.view === "browse" || session.view === "organize"));
  document.body.classList.toggle("has-canvas", (session.view === "browse" || session.view === "organize") && browseWide() && window.innerWidth >= 1024);
  document.body.classList.toggle("is-layout", session.view === "organize" && browseWide() && window.innerWidth >= 1024);
  liveLayout.frames = {};
  const view = session.view === "login"
    ? renderLogin()
    : session.view === "cover"
      ? renderCover()
      : session.view === "organize"
        ? renderOrganize()
        : session.view === "edit"
          ? renderEditor()
          : session.view === "settings"
            ? renderSettings()
            : renderBrowse();
  const activeChild = activeSubNav();
  const embedActive = Boolean(activeChild && activeChild.view !== MY_TOOLS_VIEW)
    || (session.section === "tools" && [ALL_TOOLS_TAB, EXTERNAL_TOOLS_TAB].includes(session.categoryFilter))
    || session.section === "experience"
    || session.section === "blog"
    || session.section === "goals";
  const showDecor = session.view === "cover" || (session.view === "browse" && !embedActive);
  const shell = h("div", {}, view, ...(showDecor ? decoration() : []));
  if (session.dialog) shell.inert = true;
  const root = document.getElementById("app");
  const dialog = renderDialog();
  root.replaceChildren(...(dialog ? [shell, dialog] : [shell]));
  syncLayoutSheet();
  if (session.view === "edit" && session.editor?.kind === "embed") updateEmbedPreview();
  const viewKey = `${session.view}:${session.section}:${session.subSection || ""}:${session.tab}:${session.editor?.kind || ""}:${session.editor?.id || ""}:${session.editor?.preview ? 1 : 0}`;
  if (viewKey !== session.lastViewKey) {
    session.lastViewKey = viewKey;
    window.scrollTo(0, 0);
  }
  if (session.dialog) {
    const dialogRoot = document.querySelector("[role=dialog]");
    const target = session.dialog.formDialog
      ? dialogRoot?.querySelector("input:not([type=file]), select, textarea")
      : dialogRoot?.querySelector("[data-dialog-cancel]");
    target?.focus();
  } else if (session.focusTabId) focusSelectedTab();
  else if (session.focusSelector) {
    document.querySelector(session.focusSelector)?.focus();
    session.focusSelector = "";
  }
}

function trapTab(event) {
  if (event.key !== "Tab") return;
  const dialog = document.querySelector("[role=dialog]");
  if (!dialog) return;
  const items = [...dialog.querySelectorAll("button, a, input, select, textarea")].filter((item) => !item.disabled);
  if (!items.length) return;
  const first = items[0];
  const last = items[items.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

function bindGlobalEvents() {
  document.addEventListener("keydown", (event) => {
    if (session.dialog) {
      if (event.key === "Escape") {
        event.preventDefault();
        closeDialog();
      } else trapTab(event);
      return;
    }
    const inTabs = event.target?.closest?.("[role=tablist]");
    if (inTabs && (event.key === "ArrowRight" || event.key === "ArrowLeft")) {
      event.preventDefault();
      const ids = TABS.filter((tab) => !tab.special).map((tab) => tab.id);
      const index = ids.indexOf(session.tab);
      const next = event.key === "ArrowRight" ? (index + 1) % ids.length : (index + ids.length - 1) % ids.length;
      switchTab(ids[next]);
    }
  });
  window.addEventListener("beforeunload", (event) => {
    if (session.user && pendingRemoteSave) {
      clearTimeout(saveTimer);
      fetch("/DailyReflect/api/state", {
        method: "PUT",
        keepalive: true,
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ state, baseVersion: stateVersion }),
      }).catch(() => {});
    }
    if (!isDirty()) return;
    event.preventDefault();
    event.returnValue = "";
  });
  const refreshEmbeds = () => {
    if (session.view === "browse" || (session.view === "edit" && session.editor?.kind === "embed")) render();
  };
  window.addEventListener("online", refreshEmbeds);
  window.addEventListener("offline", refreshEmbeds);
}

async function boot() {
  bindGlobalEvents();
  let me = null;
  try { me = await api.me(); } catch { /* 网络异常按未登录处理 */ }
  if (me) {
    await applySession(me.user);
  } else {
    session.user = null;
    session.view = "login";
  }
  render();
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("./sw.js").catch(() => {});
}

boot();
