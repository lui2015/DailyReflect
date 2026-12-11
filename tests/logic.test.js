import assert from "node:assert/strict";
import test from "node:test";
import {
  bodyLines,
  clampText,
  defaultState,
  frameBox,
  groupBlocks,
  minutesOf,
  moveItem,
  MY_TOOLS_VIEW,
  normalizeNavChildren,
  normalizeUrl,
  parseStored,
  resizeFrame,
  rotationFrom,
  tabForTime,
  validatePeriods,
} from "../js/logic.js";
import { createStore } from "../js/store.js";

function at(hhmm) {
  const [hours, minutes] = hhmm.split(":").map(Number);
  return new Date(2026, 10, 5, hours, minutes, 30);
}

test("default periods land on the specified boundaries", () => {
  assert.equal(defaultState().theme, "cyber");
  const periods = defaultState().periods;
  assert.equal(tabForTime(periods, at("04:59")), "evening");
  assert.equal(tabForTime(periods, at("05:00")), "morning");
  assert.equal(tabForTime(periods, at("10:59")), "morning");
  assert.equal(tabForTime(periods, at("11:00")), "noon");
  assert.equal(tabForTime(periods, at("16:59")), "noon");
  assert.equal(tabForTime(periods, at("17:00")), "evening");
  assert.equal(minutesOf("17:00:00"), 17 * 60);
});

test("stored state defaults to cyber while keeping an explicit light choice", () => {
  const base = defaultState();
  const missing = parseStored(JSON.stringify({ ...base, theme: undefined }));
  assert.equal(missing.ok, true);
  assert.equal(missing.state.theme, "cyber");
  const light = parseStored(JSON.stringify({ ...base, theme: "light" }));
  assert.equal(light.state.theme, "light");
  const experience = parseStored(JSON.stringify({ ...base, lastSection: "experience" }));
  assert.equal(experience.state.lastSection, "experience");
  const blog = parseStored(JSON.stringify({ ...base, lastSection: "blog" }));
  assert.equal(blog.state.lastSection, "blog");
  const goals = parseStored(JSON.stringify({ ...base, lastSection: "goals" }));
  assert.equal(goals.state.lastSection, "goals");
});

test("navigation items keep custom entries, hidden flags and order", () => {
  const base = defaultState();
  const parsed = parseStored(JSON.stringify({
    ...base,
    lastSection: "custom-box",
    navItems: [
      { id: "goals", label: "目标", hidden: false },
      { id: "custom-box", label: "工具箱", url: "example.com", hidden: false },
      { id: "tools", label: "工具", hidden: true },
    ],
  }));
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.state.navItems.slice(0, 3).map((item) => item.id), ["goals", "custom-box", "tools"]);
  assert.equal(parsed.state.navItems[0].label, "目标");
  assert.equal(parsed.state.navItems[1].url, "https://example.com");
  assert.equal(parsed.state.navItems[2].hidden, true);
  assert.equal(parsed.state.lastSection, "custom-box");
  const hidden = parseStored(JSON.stringify({ ...base, lastSection: "tools", navItems: [{ id: "tools", label: "工具", hidden: true }] }));
  assert.equal(hidden.state.lastSection, "reflect");
});

test("card wall nav items keep ordered cards and reject invalid ones", () => {
  const base = defaultState();
  const parsed = parseStored(JSON.stringify({
    ...base,
    lastSection: "daily-cards",
    navItems: [
      { id: "tools", label: "工具", hidden: false },
      {
        id: "daily-cards",
        label: "每日卡片",
        hidden: false,
        type: "cards",
        cards: [
          { id: "english", title: "每日英语", url: "english.example.com" },
          { id: "invalid", title: "", url: "https://example.com" },
          { id: "poem", title: "每日诗词", url: "https://poem.example.com" },
        ],
      },
    ],
  }));
  assert.equal(parsed.ok, true);
  const item = parsed.state.navItems.find((entry) => entry.id === "daily-cards");
  assert.equal(item.type, "cards");
  assert.equal(item.url, undefined);
  assert.deepEqual(item.cards.map((card) => card.id), ["english", "poem"]);
  assert.equal(item.cards[0].url, "https://english.example.com");
  assert.equal(parsed.state.lastSection, "daily-cards");
});

test("reflect nav label defaults and migrates to 每日三看", () => {
  assert.equal(defaultState().navItems.find(item => item.id === "reflect").label, "每日三看");

  for (const label of ["\u6bcf\u65e5\u4e09\u770b", "每日三省"]) {
    const parsed = parseStored(JSON.stringify({
      ...defaultState(),
      navItems: [{ id: "reflect", label, hidden: false }],
    }));
    assert.equal(parsed.ok, true);
    assert.equal(parsed.state.navItems[0].label, "每日三看");
  }
});

test("builtin nav items can link to a URL and deleted entries stay deleted", () => {
  const parsed = parseStored(JSON.stringify({
    ...defaultState(),
    lastSection: "blog",
    navItems: [
      { id: "blog", label: "我的博客", url: "docs.qq.com/sheet/demo", hidden: false },
      { id: "reflect", label: "每日三省", hidden: false },
    ],
  }));
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.state.navItems.map((item) => item.id), ["blog", "reflect"]);
  assert.equal(parsed.state.navItems[0].type, "embed");
  assert.equal(parsed.state.navItems[0].url, "https://docs.qq.com/sheet/demo");
  assert.equal(parsed.state.navItems[1].url, undefined);

  const deleted = parseStored(JSON.stringify({
    ...defaultState(),
    navItems: [{ id: "tools", label: "我的工具", hidden: false }],
  }));
  assert.deepEqual(deleted.state.navItems.map((item) => item.id), ["tools"]);
});

test("nav children migrate, keep edits and allow deletions", () => {
  const defaults = defaultState();
  const defaultTools = defaults.navItems.find((item) => item.id === "tools");
  assert.deepEqual(defaultTools.children.map((child) => child.id), ["all-tools", "external-tools"]);
  assert.equal(defaultTools.children[1].color, "purple");

  const legacy = parseStored(JSON.stringify({
    ...defaults,
    navItems: [{ id: "tools", label: "我的工具", hidden: false }],
  }));
  assert.deepEqual(legacy.state.navItems[0].children.map((child) => child.id), ["all-tools", "external-tools"]);

  const edited = parseStored(JSON.stringify({
    ...defaults,
    lastSection: "tools",
    lastSubSection: "external-tools",
    navItems: [{
      id: "tools",
      label: "我的工具",
      hidden: false,
      children: [
        { id: "all-tools", label: "工具总览", view: "all-tools", hidden: false, color: "green" },
        { id: "help", label: "帮助中心", url: "example.com", hidden: false, color: "purple" },
      ],
    }],
  }));
  const tools = edited.state.navItems[0];
  assert.deepEqual(tools.children.map((child) => child.id), ["all-tools", "help"]);
  assert.equal(tools.children[0].label, "工具总览");
  assert.equal(tools.children[0].color, "green");
  assert.equal(tools.children[1].url, "https://example.com");
  assert.equal(edited.state.lastSubSection, null);

  const cleared = parseStored(JSON.stringify({
    ...defaults,
    navItems: [{ id: "tools", label: "我的工具", hidden: false, children: [] }],
  }));
  assert.deepEqual(cleared.state.navItems[0].children, []);
});

test("nav child view starts with isolated empty my tools content", () => {
  const children = normalizeNavChildren([
    { id: "native", label: "我的工具页", view: MY_TOOLS_VIEW, color: "pink" },
    { id: "bad", label: "无效视图", view: "unknown" },
  ]);
  assert.equal(children.length, 1);
  assert.equal(children[0].view, MY_TOOLS_VIEW);
  assert.equal(children[0].color, "pink");
  assert.deepEqual(children[0].categories, defaultState().categories);
  assert.deepEqual(children[0].tools, []);

  children[0].categories[0].name = "改过的分类";
  children[0].tools.push({ id: "new" });
  assert.equal(defaultState().categories[0].name, "默认");
  assert.deepEqual(normalizeNavChildren([
    { id: "native", label: "我的工具页", view: MY_TOOLS_VIEW, color: "pink" },
  ])[0].tools, []);
});

test("my tools child keeps its own categories and tools without touching global tools", () => {
  const globalCategories = [{ id: "global", name: "全局分类", parentId: "" }];
  const globalTools = [{
    id: "global-tool",
    name: "全局工具",
    type: "link",
    url: "https://global.example.com",
    categoryId: "global",
    iconId: "",
  }];
  const childCategories = [{ id: "child", name: "子项分类", parentId: "" }];
  const childTools = [{
    id: "child-tool",
    name: "子项工具",
    type: "link",
    url: "https://child.example.com",
    categoryId: "child",
    iconId: "",
  }];
  const stored = parseStored(JSON.stringify({
    ...defaultState(),
    categories: globalCategories,
    tools: globalTools,
    lastSection: "reflect",
    lastSubSection: "native",
    navItems: [{
      id: "reflect",
      label: "每日三省",
      hidden: false,
      children: [{
        id: "native",
        label: "我的工具页",
        view: MY_TOOLS_VIEW,
        color: "green",
        categories: childCategories,
        tools: childTools,
      }],
    }],
  }));
  assert.equal(stored.ok, true);
  const child = stored.state.navItems[0].children[0];
  assert.deepEqual(child.categories, childCategories);
  assert.deepEqual(child.tools, childTools);
  assert.deepEqual(stored.state.categories, globalCategories);
  assert.deepEqual(stored.state.tools, globalTools);
  assert.equal(stored.state.lastSubSection, "native");
});

test("custom top-level my tools nav keeps isolated content", () => {
  const categories = [{ id: "study", name: "学习工具", parentId: "" }];
  const tools = [{
    id: "study-tool",
    name: "学习工具",
    type: "link",
    url: "https://study.example.com",
    categoryId: "study",
    iconId: "",
  }];
  const stored = parseStored(JSON.stringify({
    ...defaultState(),
    tools: [{ id: "global", name: "全局工具", type: "link", url: "https://global.example.com", categoryId: "default", iconId: "" }],
    navItems: [{
      id: "study-tools",
      label: "学习工具页",
      hidden: false,
      color: "purple",
      view: MY_TOOLS_VIEW,
      categories,
      tools,
    }],
  }));
  assert.equal(stored.ok, true);
  const item = stored.state.navItems[0];
  assert.equal(item.view, MY_TOOLS_VIEW);
  assert.equal(item.color, "purple");
  assert.deepEqual(item.categories, categories);
  assert.deepEqual(item.tools, tools);
  assert.equal(stored.state.tools.length, 1);
  assert.equal(stored.state.tools[0].id, "global");
});

test("custom periods stay in morning, noon, evening order around midnight", () => {
  const periods = {
    morning: { start: "22:00" },
    noon: { start: "01:00" },
    evening: { start: "10:00" },
  };
  assert.equal(validatePeriods(periods).ok, true);
  assert.equal(tabForTime(periods, at("21:30")), "evening");
  assert.equal(tabForTime(periods, at("22:00")), "morning");
  assert.equal(tabForTime(periods, at("00:30")), "morning");
  assert.equal(tabForTime(periods, at("01:00")), "noon");
  assert.equal(tabForTime(periods, at("09:59")), "noon");
  assert.equal(tabForTime(periods, at("10:00")), "evening");
});

test("overlapping period starts are rejected", () => {
  const same = validatePeriods({
    morning: { start: "08:00" },
    noon: { start: "08:00" },
    evening: { start: "18:00" },
  });
  assert.equal(same.ok, false);
  assert.match(same.message, /早/);
  const backwards = validatePeriods({
    morning: { start: "10:00" },
    noon: { start: "08:00" },
    evening: { start: "18:00" },
  });
  assert.equal(backwards.ok, false);
  assert.match(backwards.message, /中/);
});

test("urls keep their path and only accept http(s)", () => {
  assert.deepEqual(normalizeUrl(" example.com/a?b=1#c "), {
    ok: true,
    url: "https://example.com/a?b=1#c",
  });
  assert.deepEqual(normalizeUrl("https://example.com/a?b=1#c"), {
    ok: true,
    url: "https://example.com/a?b=1#c",
  });
  assert.equal(normalizeUrl("http://localhost:3000/x").ok, true);
  assert.equal(normalizeUrl("javascript:alert(1)").ok, false);
  assert.equal(normalizeUrl("not a url").ok, false);
  assert.equal(normalizeUrl("").message, "请贴网页地址");
});

test("long text clamps on grapheme boundaries", () => {
  assert.equal(clampText("你好世界", 2), "你好");
  assert.equal(clampText("a😀b", 2), "a😀");
  assert.equal(clampText("👨‍👩‍👧‍👦", 1), "👨‍👩‍👧‍👦");
});

test("consecutive blank lines collapse", () => {
  assert.deepEqual(bodyLines("早\n\n\n\n看这一页\n"), ["早", "", "看这一页"]);
  assert.deepEqual(bodyLines("第一行\n第二行"), ["第一行", "第二行"]);
});

test("reorder keeps the moved block identity", () => {
  const list = [{ id: "a" }, { id: "b" }, { id: "c" }];
  assert.deepEqual(moveItem(list, "a", "c").map((item) => item.id), ["b", "c", "a"]);
  assert.deepEqual(moveItem(list, "c", "a").map((item) => item.id), ["c", "a", "b"]);
});

test("web pages sit side by side until one is placed on the next row", () => {
  const side = groupBlocks([
    { id: "a", type: "embed", embed: {} },
    { id: "b", type: "embed", embed: {} },
    { id: "c", type: "embed", embed: { flow: "below" } },
    { id: "d", type: "text" },
    { id: "e", type: "embed", embed: {} },
  ]);
  assert.deepEqual(side.map((group) => group.blocks.map((block) => block.id)), [["a", "b"], ["c"], ["d"], ["e"]]);
});

test("a webpage frame keeps its place, size, and angle", () => {
  const state = defaultState();
  state.seenCover = true;
  state.tabs.morning.blocks.push({
    id: "e2",
    type: "embed",
    title: "每日诗词",
    hidden: false,
    embed: { url: "https://example.com/poem", height: "half", x: 320, y: 240, w: 500, h: 420, rotate: 12, z: 3 },
  });
  const parsed = parseStored(JSON.stringify(state));
  assert.deepEqual(frameBox(parsed.state.tabs.morning.blocks[0].embed), {
    x: 320,
    y: 240,
    w: 500,
    h: 420,
    rotate: 12,
    z: 3,
  });
  const grown = resizeFrame({ x: 100, y: 100, w: 200, h: 200, rotate: 0, z: 1 }, "e", 40, 0);
  assert.equal(grown.w, 240);
  assert.equal(grown.x, 120);
  assert.equal(grown.y, 100);
  const turned = resizeFrame({ x: 100, y: 100, w: 200, h: 200, rotate: 90, z: 1 }, "e", 0, 40);
  assert.equal(turned.w, 240);
  assert.equal(turned.y, 120);
  assert.equal(rotationFrom(100, 100, 100, 40), 0);
  assert.equal(rotationFrom(100, 100, 160, 100), 90);
  assert.equal(rotationFrom(100, 100, 102, 50), 0);
});

test("embed width and row height survive a reload", () => {
  const state = defaultState();
  state.seenCover = true;
  state.tabs.morning.blocks.push({
    id: "e1",
    type: "embed",
    title: "每日英语",
    hidden: false,
    embed: { url: "https://example.com", height: "half", share: 1.8, flow: "below", panelHeight: 720 },
  });
  const kept = parseStored(JSON.stringify(state));
  assert.equal(kept.ok, true);
  assert.deepEqual(kept.state.tabs.morning.blocks[0].embed, {
    url: "https://example.com",
    height: "half",
    share: 1.8,
    flow: "below",
    panelHeight: 720,
  });
  state.tabs.morning.blocks[0].embed.share = 99;
  state.tabs.morning.blocks[0].embed.panelHeight = 20;
  const clamped = parseStored(JSON.stringify(state));
  assert.equal(clamped.state.tabs.morning.blocks[0].embed.share, 8);
  assert.equal(clamped.state.tabs.morning.blocks[0].embed.panelHeight, undefined);
});

test("stored state round-trips and unknown versions stay untouched", () => {
  const state = defaultState();
  state.seenCover = true;
  state.theme = "cyber";
  state.tabs.morning.blocks.push({
    id: "t1",
    type: "text",
    title: "今日",
    hidden: false,
    text: { body: "先写下来", todos: [{ id: "d1", label: "喝水", done: true }] },
  });
  const parsed = parseStored(JSON.stringify(state));
  assert.equal(parsed.ok, true);
  assert.equal(parsed.state.theme, "cyber");
  assert.equal(parsed.state.tabs.morning.blocks[0].text.todos[0].done, true);
  assert.equal(parseStored('{"version":2}').ok, false);

  const memory = new Map();
  const storage = {
    getItem: (key) => (memory.has(key) ? memory.get(key) : null),
    setItem: (key, value) => memory.set(key, String(value)),
    removeItem: (key) => memory.delete(key),
  };
  storage.setItem("daily-reflect-state", '{"version":2,"secret":true}');
  const store = createStore(storage);
  const loaded = store.load();
  assert.equal(loaded.unreadable, true);
  assert.throws(() => store.save(defaultState()), /protected/);
  assert.match(storage.getItem("daily-reflect-state"), /secret/);
  store.clear();
  store.save(defaultState(), { force: true });
  assert.equal(JSON.parse(storage.getItem("daily-reflect-state")).version, 1);
});

test("tools keep valid categories and old tools fall back to default", () => {
  const state = defaultState();
  state.seenCover = true;
  state.categories.push({ id: "work", name: "工作", parentId: "" });
  state.tools.push({ id: "t1", name: "Stock", type: "link", url: "https://example.com", categoryId: "work", iconId: "icon_1" });
  state.tools.push({ id: "t2", name: "Legacy", type: "link", url: "https://example.org", iconId: "bad icon!" });
  const parsed = parseStored(JSON.stringify(state));
  assert.deepEqual(parsed.state.categories, [
    { id: "default", name: "默认", parentId: "" },
    { id: "work", name: "工作", parentId: "" },
  ]);
  assert.equal(parsed.state.tools[0].categoryId, "work");
  assert.equal(parsed.state.tools[0].iconId, "icon_1");
  assert.equal(parsed.state.tools[1].categoryId, "default");
  assert.equal(parsed.state.tools[1].iconId, "");

  const legacy = {
    ...JSON.parse(JSON.stringify(state)),
    categories: undefined,
    tools: [{ id: "old", name: "Old", type: "link", url: "https://old.example" }],
  };
  const migrated = parseStored(JSON.stringify(legacy));
  assert.equal(migrated.state.tools[0].categoryId, "default");
});

test("categories keep two levels and repair invalid parents", () => {
  const state = defaultState();
  state.categories.push(
    { id: "work", name: "工作", parentId: "" },
    { id: "reading", name: "阅读", parentId: "work" },
    { id: "lost", name: "丢失父级", parentId: "missing" },
  );
  const parsed = parseStored(JSON.stringify(state));
  assert.equal(parsed.state.categories.find((category) => category.id === "reading").parentId, "work");
  assert.equal(parsed.state.categories.find((category) => category.id === "lost").parentId, "");

  const noTop = {
    ...JSON.parse(JSON.stringify(state)),
    categories: [{ id: "only", name: "只有二级", parentId: "ghost" }],
  };
  const repaired = parseStored(JSON.stringify(noTop));
  assert.equal(repaired.state.categories[0].parentId, "");
});
