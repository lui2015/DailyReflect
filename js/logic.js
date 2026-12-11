export const TABS = [
  { id: "morning", label: "早", name: "早晨", empty: "早晨这一格还空着。" },
  { id: "noon", label: "中", name: "午间", empty: "午间这一格还空着。" },
  { id: "evening", label: "晚", name: "夜晚", empty: "夜晚这一格还空着。" },
  { id: "tools", label: "工具", name: "我的工具", special: true, empty: "这里还没有工具。" },
];

const TAB_IDS = TABS.filter((tab) => !tab.special).map((tab) => tab.id);
const HEIGHTS = ["fit", "half", "tall"];
const NAV_CARD_MAX = 12;
const NAV_CHILD_MAX = 12;
const NAV_COLORS = ["cyan", "purple", "pink", "green"];
export const MY_TOOLS_VIEW = "my-tools";
const NAV_CHILD_VIEWS = ["all-tools", "external-tools", MY_TOOLS_VIEW];
const REFLECT_LABEL = "每日三看";
const LEGACY_REFLECT_LABELS = ["\u6bcf\u65e5\u4e09\u770b", "每日三省"];
const DEFAULT_TOOL_CHILDREN = [
  { id: "all-tools", label: "所有工具", view: "all-tools", hidden: false, color: "cyan" },
  { id: "external-tools", label: "外部工具", view: "external-tools", hidden: false, color: "purple" },
];

export const BUILTIN_SECTIONS = [
  { id: "tools", label: "我的工具" },
  { id: "reflect", label: REFLECT_LABEL },
  { id: "experience", label: "经验沉淀" },
  { id: "blog", label: "我的博客" },
  { id: "goals", label: "目标管理" },
];

export function defaultState() {
  return {
    version: 1,
    openByTime: true,
    theme: "cyber",
    lastSection: "reflect",
    lastSubSection: null,
    lastTab: "morning",
    navItems: BUILTIN_SECTIONS.map((item) => ({
      ...item,
      hidden: false,
      color: "cyan",
      children: item.id === "tools" ? DEFAULT_TOOL_CHILDREN.map((child) => ({ ...child })) : [],
    })),
    seenCover: false,
    periods: {
      morning: { start: "05:00" },
      noon: { start: "11:00" },
      evening: { start: "17:00" },
    },
    tabs: {
      morning: { blocks: [] },
      noon: { blocks: [] },
      evening: { blocks: [] },
    },
    categories: [{ id: "default", name: "默认", parentId: "" }],
    tools: [],
  };
}

export function normalizeCategory(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const id = typeof value.id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value.id) ? value.id : "";
  const name = typeof value.name === "string" ? value.name.trim().slice(0, 20) : "";
  if (!id || !name) return null;
  const parentId = typeof value.parentId === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value.parentId) ? value.parentId : "";
  return { id, name, parentId };
}

export function normalizeTool(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const id = typeof value.id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value.id) ? value.id : "";
  const name = typeof value.name === "string" ? value.name.trim().slice(0, 40) : "";
  if (!id || !name) return null;
  const categoryId = typeof value.categoryId === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value.categoryId) ? value.categoryId : "";
  const iconId = typeof value.iconId === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value.iconId) ? value.iconId : "";
  if (value.type === "link") {
    const url = typeof value.url === "string" ? value.url.trim() : "";
    if (!url || url.length > 2000) return null;
    return { id, name, type: "link", url, categoryId, iconId };
  }
  if (value.type === "html") {
    const fileId = typeof value.fileId === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value.fileId) ? value.fileId : "";
    if (!fileId) return null;
    return { id, name, type: "html", fileId, categoryId, iconId };
  }
  return null;
}

function normalizeToolCategories(value) {
  if (!Array.isArray(value)) return [];
  const categories = value
    .map(normalizeCategory)
    .filter((category, index, list) => category && list.findIndex((item) => item?.id === category.id) === index);
  if (!categories.length) return [];
  const topIds = new Set(categories.filter((category) => !category.parentId).map((category) => category.id));
  if (!topIds.size) {
    categories[0].parentId = "";
    topIds.add(categories[0].id);
  }
  categories.forEach((category) => {
    if (category.parentId && (!topIds.has(category.parentId) || category.parentId === category.id)) {
      category.parentId = "";
    }
  });
  return categories;
}

function normalizeMyToolsData(categoriesValue, toolsValue) {
  const categories = normalizeToolCategories(categoriesValue);
  if (!categories.length) return { categories: defaultState().categories, tools: [] };
  const categoryIds = categories.map((category) => category.id);
  const tools = Array.isArray(toolsValue)
    ? toolsValue
      .map(normalizeTool)
      .filter(Boolean)
      .map((tool) => ({
        ...tool,
        categoryId: categoryIds.includes(tool.categoryId) ? tool.categoryId : categoryIds[0],
      }))
    : [];
  return { categories, tools };
}

export function normalizeNavCard(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const id = typeof value.id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value.id) ? value.id : "";
  const title = typeof value.title === "string" ? value.title.trim().slice(0, 20) : "";
  if (!id || !title) return null;
  const url = normalizeUrl(typeof value.url === "string" ? value.url : "");
  if (!url.ok) return null;
  return { id, title, url: url.url };
}

export function normalizeNavColor(value) {
  return NAV_COLORS.includes(value) ? value : "cyan";
}

export function normalizeNavChildren(value) {
  if (!Array.isArray(value)) return [];
  const result = [];
  const seen = new Set();
  for (const entry of value.slice(0, NAV_CHILD_MAX)) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const id = typeof entry.id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(entry.id) ? entry.id : "";
    const label = typeof entry.label === "string" ? entry.label.trim().slice(0, 16) : "";
    if (!id || !label || seen.has(id)) continue;
    const hidden = entry.hidden === true;
    const color = normalizeNavColor(entry.color);
    const view = NAV_CHILD_VIEWS.includes(entry.view) ? entry.view : "";
    if (view) {
      seen.add(id);
      result.push({
        id,
        label,
        hidden,
        view,
        color,
        ...(view === MY_TOOLS_VIEW ? normalizeMyToolsData(entry.categories, entry.tools) : {}),
      });
      continue;
    }
    if (entry.type === "cards") {
      const cards = Array.isArray(entry.cards)
        ? entry.cards.slice(0, NAV_CARD_MAX).map(normalizeNavCard).filter(Boolean)
        : [];
      if (!cards.length) continue;
      seen.add(id);
      result.push({ id, label, hidden, type: "cards", cards, color });
      continue;
    }
    const url = normalizeUrl(typeof entry.url === "string" ? entry.url : "");
    if (!url.ok) continue;
    seen.add(id);
    result.push({ id, label, hidden, type: "embed", url: url.url, color });
  }
  return result;
}

export function normalizeNavItem(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const id = typeof value.id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value.id) ? value.id : "";
  const label = typeof value.label === "string" ? value.label.trim().slice(0, 16) : "";
  if (!id || !label) return null;
  const hidden = value.hidden === true;
  const color = normalizeNavColor(value.color);
  const rawUrl = typeof value.url === "string" ? value.url.trim() : "";
  const urlResult = rawUrl ? normalizeUrl(rawUrl) : null;
  const builtin = BUILTIN_SECTIONS.some((item) => item.id === id);
  const childrenSource = Array.isArray(value.children)
    ? value.children
    : builtin && id === "tools" ? DEFAULT_TOOL_CHILDREN : [];
  const children = normalizeNavChildren(childrenSource);
  if (builtin) {
    const migrated = id === "reflect" && LEGACY_REFLECT_LABELS.includes(label) ? REFLECT_LABEL : label;
    if (urlResult?.ok) return { id, label: migrated, hidden, color, type: "embed", url: urlResult.url, children };
    return { id, label: migrated, hidden, color, children };
  }
  if (value.type === "cards") {
    const cards = Array.isArray(value.cards)
      ? value.cards.slice(0, NAV_CARD_MAX).map(normalizeNavCard).filter(Boolean)
      : [];
    if (!cards.length) return null;
    return { id, label, hidden, color, type: "cards", cards, children };
  }
  if (value.view === MY_TOOLS_VIEW) {
    return {
      id,
      label,
      hidden,
      color,
      view: MY_TOOLS_VIEW,
      children,
      ...normalizeMyToolsData(value.categories, value.tools),
    };
  }
  const url = normalizeUrl(typeof value.url === "string" ? value.url : "");
  if (!url.ok) return null;
  return { id, label, url: url.url, hidden, color, type: "embed", children };
}

export function normalizeNavItems(value) {
  if (!Array.isArray(value)) return defaultState().navItems;
  const result = [];
  const seen = new Set();
  for (const entry of value.slice(0, 30)) {
    const item = normalizeNavItem(entry);
    if (!item || seen.has(item.id)) continue;
    seen.add(item.id);
    result.push(item);
  }
  return result;
}

export function minutesOf(value) {
  const match = /^(\d{2}):(\d{2})(?::\d{2})?$/.exec(value || "");
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return hours * 60 + minutes;
}

export function tabForTime(periods, date) {
  const now = date.getHours() * 60 + date.getMinutes();
  const entries = TAB_IDS.map((id) => ({
    id,
    start: minutesOf(periods?.[id]?.start),
  }));
  if (entries.some((entry) => entry.start == null)) {
    return tabForTime(defaultState().periods, date);
  }
  let best = null;
  for (const entry of entries) {
    if (entry.start <= now && (!best || entry.start >= best.start)) best = entry;
  }
  if (best) return best.id;
  return entries.reduce((left, right) => (left.start > right.start ? left : right)).id;
}

export function validatePeriods(periods) {
  const labels = { morning: "早", noon: "中", evening: "晚" };
  const minutes = {};
  for (const id of TAB_IDS) {
    const value = minutesOf(periods?.[id]?.start);
    if (value == null) {
      return { ok: false, message: `「${labels[id]}」的开始时间还没填好。` };
    }
    minutes[id] = value;
  }
  for (let i = 0; i < TAB_IDS.length; i += 1) {
    for (let j = i + 1; j < TAB_IDS.length; j += 1) {
      if (minutes[TAB_IDS[i]] === minutes[TAB_IDS[j]]) {
        return {
          ok: false,
          message: `「${labels[TAB_IDS[i]]}」和「${labels[TAB_IDS[j]]}」的开始时间叠在一起了。请改其中一段。`,
        };
      }
    }
  }
  const forward = (from, to) => (to - from + 1440) % 1440;
  if (forward(minutes.morning, minutes.noon) < forward(minutes.morning, minutes.evening)) {
    return { ok: true };
  }
  return {
    ok: false,
    message: "三段要顺着一天往下排：先早，再中，再晚。请改「中」或「晚」的开始时间。",
  };
}

export function normalizeUrl(input) {
  if (typeof input !== "string") return { ok: false, message: "请贴网页地址" };
  const trimmed = input.trim();
  if (!trimmed || /\s/.test(trimmed)) return { ok: false, message: "请贴网页地址" };
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let url;
  try {
    url = new URL(withScheme);
  } catch {
    return { ok: false, message: "请贴网页地址" };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { ok: false, message: "请贴网页地址" };
  }
  const host = url.hostname;
  const dotted = host.includes(".");
  const localhost = host === "localhost";
  const ipv4 = /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
  if (!host || (!dotted && !localhost && !ipv4)) return { ok: false, message: "请贴网页地址" };
  if (/^https?:\/\//i.test(trimmed)) return { ok: true, url: trimmed };
  return { ok: true, url: `https://${trimmed}` };
}

export function graphemes(value) {
  const text = String(value ?? "");
  if (typeof Intl !== "undefined" && Intl.Segmenter) {
    return [...new Intl.Segmenter("zh", { granularity: "grapheme" }).segment(text)].map((part) => part.segment);
  }
  return Array.from(text);
}

export function clampText(value, max) {
  const parts = graphemes(value);
  if (parts.length <= max) return parts.join("");
  return parts.slice(0, max).join("");
}

export function bodyLines(text) {
  const raw = String(text ?? "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const lines = [];
  let blank = false;
  for (const line of raw) {
    if (line.trim() === "") {
      if (!blank && lines.length > 0) lines.push("");
      blank = true;
    } else {
      blank = false;
      lines.push(line);
    }
  }
  while (lines[0] === "") lines.shift();
  while (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

export function embedShare(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 1;
  return Math.min(8, Math.max(0.2, Math.round(number * 100) / 100));
}

export function embedPanelHeight(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  const rounded = Math.round(number);
  if (rounded < 280 || rounded > 1400) return null;
  return rounded;
}

function clampNumber(number, min, max) {
  return Math.min(max, Math.max(min, number));
}

function normalizeAngle(value) {
  let deg = Math.round(Number(value)) % 360;
  if (deg > 180) deg -= 360;
  if (deg <= -180) deg += 360;
  return deg;
}

export function frameBox(embed) {
  if (!embed || typeof embed !== "object") return null;
  const x = Number(embed.x);
  const y = Number(embed.y);
  const w = Number(embed.w);
  const h = Number(embed.h);
  if (![x, y, w, h].every(Number.isFinite)) return null;
  const z = Number(embed.z);
  return {
    x: clampNumber(Math.round(x * 10) / 10, -2000, 6000),
    y: clampNumber(Math.round(y * 10) / 10, -2000, 6000),
    w: clampNumber(Math.round(w), 180, 1600),
    h: clampNumber(Math.round(h), 160, 1400),
    rotate: normalizeAngle(Number.isFinite(Number(embed.rotate)) ? embed.rotate : 0),
    z: Number.isFinite(z) ? clampNumber(Math.round(z), 1, 999) : 1,
  };
}

export function resizeFrame(frame, dir, dx, dy) {
  const rad = (frame.rotate || 0) * Math.PI / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const localX = dx * cos + dy * sin;
  const localY = -dx * sin + dy * cos;
  const growX = dir.includes("e") ? 1 : dir.includes("w") ? -1 : 0;
  const growY = dir.includes("s") ? 1 : dir.includes("n") ? -1 : 0;
  let width = frame.w;
  let height = frame.h;
  let deltaW = 0;
  let deltaH = 0;
  if (growX) {
    const next = clampNumber(Math.round(width + growX * localX), 180, 1600);
    deltaW = next - width;
    width = next;
  }
  if (growY) {
    const next = clampNumber(Math.round(height + growY * localY), 160, 1400);
    deltaH = next - height;
    height = next;
  }
  const shiftX = (growX * deltaW) / 2;
  const shiftY = (growY * deltaH) / 2;
  return {
    ...frame,
    x: Math.round((frame.x + shiftX * cos - shiftY * sin) * 10) / 10,
    y: Math.round((frame.y + shiftX * sin + shiftY * cos) * 10) / 10,
    w: width,
    h: height,
  };
}

export function rotationFrom(x, y, px, py) {
  const deg = Math.round((Math.atan2(px - x, -(py - y)) * 180) / Math.PI);
  for (const mark of [0, 90, -90, 180, -180]) {
    const delta = Math.abs(deg - mark);
    if (delta <= 4 || Math.abs(delta - 360) <= 4) return mark === -180 ? 180 : mark;
  }
  return normalizeAngle(deg);
}

export function groupBlocks(blocks) {
  const groups = [];
  let embeds = null;
  for (const block of blocks) {
    if (block?.type !== "embed") {
      embeds = null;
      groups.push({ kind: "text", blocks: [block] });
      continue;
    }
    if (!embeds || block.embed?.flow === "below") {
      embeds = { kind: "embeds", blocks: [block] };
      groups.push(embeds);
    } else {
      embeds.blocks.push(block);
    }
  }
  return groups;
}

export function moveItem(list, fromId, toId) {
  const next = list.slice();
  const from = next.findIndex((item) => item.id === fromId);
  const to = next.findIndex((item) => item.id === toId);
  if (from < 0 || to < 0 || from === to) return next;
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

function normalizeTodo(todo) {
  if (!todo || typeof todo !== "object") return null;
  const label = typeof todo.label === "string" ? clampText(todo.label.trim(), 200) : "";
  if (!label) return null;
  return {
    id: typeof todo.id === "string" && todo.id ? todo.id : crypto.randomUUID(),
    label,
    done: todo.done === true,
  };
}

function normalizeBlock(block) {
  if (!block || (block.type !== "text" && block.type !== "embed")) return null;
  const id = typeof block.id === "string" && block.id ? block.id : crypto.randomUUID();
  const title = clampText(typeof block.title === "string" ? block.title : "", 40);
  const hidden = block.hidden === true;
  if (block.type === "text") {
    const body = clampText(typeof block.text?.body === "string" ? block.text.body : "", 5000);
    if (!body.trim()) return null;
    const todos = Array.isArray(block.text?.todos)
      ? block.text.todos.slice(0, 50).map(normalizeTodo).filter(Boolean)
      : [];
    return { id, type: "text", title, hidden, text: { body, todos } };
  }
  const normalized = normalizeUrl(typeof block.embed?.url === "string" ? block.embed.url : "");
  if (!normalized.ok) return null;
  const height = HEIGHTS.includes(block.embed?.height) ? block.embed.height : "half";
  const embed = {
    url: normalized.url,
    height,
    share: embedShare(block.embed?.share),
  };
  if (block.embed?.flow === "below") embed.flow = "below";
  const panelHeight = embedPanelHeight(block.embed?.panelHeight);
  if (panelHeight) embed.panelHeight = panelHeight;
  const box = frameBox(block.embed);
  if (box) Object.assign(embed, box);
  return { id, type: "embed", title, hidden, embed };
}

export function parseStored(text) {
  if (text == null || text === "") return { ok: true, state: defaultState() };
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, unreadable: true };
  }
  if (!data || data.version !== 1 || !data.tabs || typeof data.tabs !== "object") {
    return { ok: false, unreadable: true };
  }
  const state = defaultState();
  state.openByTime = data.openByTime !== false;
  state.theme = data.theme === "light" ? "light" : "cyber";
  state.navItems = normalizeNavItems(data.navItems);
  const visibleNavIds = state.navItems.filter((item) => !item.hidden).map((item) => item.id);
  state.lastSection = visibleNavIds.includes(data.lastSection) ? data.lastSection : (visibleNavIds[0] || "reflect");
  const activeParent = state.navItems.find((item) => item.id === state.lastSection);
  const visibleChildIds = (activeParent?.children || []).filter((item) => !item.hidden).map((item) => item.id);
  state.lastSubSection = visibleChildIds.includes(data.lastSubSection) ? data.lastSubSection : null;
  state.lastTab = TAB_IDS.includes(data.lastTab) ? data.lastTab : "morning";
  const blocks = [];
  for (const id of TAB_IDS) {
    const start = data.periods?.[id]?.start;
    if (typeof start === "string" && minutesOf(start) != null) state.periods[id].start = start;
    if (!Array.isArray(data.tabs[id]?.blocks)) return { ok: false, unreadable: true };
    state.tabs[id].blocks = data.tabs[id].blocks.map(normalizeBlock).filter(Boolean);
    blocks.push(...state.tabs[id].blocks);
  }
  if (!validatePeriods(state.periods).ok) state.periods = defaultState().periods;
  if (Array.isArray(data.categories)) {
    const parsed = data.categories
      .map(normalizeCategory)
      .filter((category, index, list) => category && list.findIndex((item) => item?.id === category.id) === index);
    if (parsed.length) state.categories = parsed;
  }
  const topIds = new Set(state.categories.filter((category) => !category.parentId).map((category) => category.id));
  if (!topIds.size) {
    state.categories[0].parentId = "";
    topIds.add(state.categories[0].id);
  }
  state.categories.forEach((category) => {
    if (category.parentId && (!topIds.has(category.parentId) || category.parentId === category.id)) category.parentId = "";
  });
  const categoryIds = state.categories.map((category) => category.id);
  if (Array.isArray(data.tools)) {
    state.tools = data.tools
      .map(normalizeTool)
      .filter(Boolean)
      .map((tool) => ({ ...tool, categoryId: categoryIds.includes(tool.categoryId) ? tool.categoryId : categoryIds[0] }));
  }
  state.seenCover = typeof data.seenCover === "boolean" ? data.seenCover : blocks.length > 0 || state.tools.length > 0;
  return { ok: true, state };
}
