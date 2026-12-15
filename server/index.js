"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");
const express = require("express");
const Database = require("better-sqlite3");
const bcrypt = require("bcryptjs");

const PORT = Number(process.env.PORT || 3310);
const HOST = process.env.HOST || "127.0.0.1";
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, "data"));
const STATIC_DIR = process.env.STATIC_DIR || "";
const COOKIE_NAME = "dr_session";
const SESSION_TTL = 30 * 24 * 60 * 60;
const USERNAME_RE = /^[A-Za-z0-9_-]{1,32}$/;
const ADMIN_USERNAME = process.env.ADMIN_USERNAME || "luli";
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "luli116574";

fs.mkdirSync(DATA_DIR, { recursive: true });
const TOOLS_DIR = path.join(DATA_DIR, "tools");
const ICONS_DIR = path.join(DATA_DIR, "icons");
const ICON_TYPES = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};
const COS_PYTHON = process.env.COS_PYTHON || "/opt/experience/backend/.venv/bin/python";
const COS_HELPER = process.env.COS_UPLOAD_HELPER || path.join(__dirname, "scripts", "cos_upload.py");

function runCosHelper(args, input) {
  if (process.env.COS_ENABLED === "false") return null;
  try {
    const out = execFileSync(COS_PYTHON, [COS_HELPER, ...args], {
      input: input || Buffer.alloc(0),
      encoding: "utf8",
      maxBuffer: 1024 * 1024,
    });
    const result = JSON.parse(out);
    if (!result.ok) throw new Error(result.error || "COS helper failed");
    return result;
  } catch (e) {
    console.error("COS helper failed:", e.message);
    return null;
  }
}

function readCosObject(key) {
  try {
    return execFileSync(COS_PYTHON, [COS_HELPER, "--get", key], {
      timeout: 30000,
      maxBuffer: 4 * 1024 * 1024,
    });
  } catch {
    return null;
  }
}
fs.mkdirSync(TOOLS_DIR, { recursive: true });
fs.mkdirSync(ICONS_DIR, { recursive: true });
const db = new Database(path.join(DATA_DIR, "dailyreflect.db"));
db.pragma("journal_mode = WAL");
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    is_admin INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS user_state (
    user_id INTEGER PRIMARY KEY,
    state_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
`);

if (!db.prepare("SELECT id FROM users WHERE username = ?").get(ADMIN_USERNAME)) {
  db.prepare("INSERT INTO users (username, password_hash, is_admin, created_at) VALUES (?, ?, 1, ?)")
    .run(ADMIN_USERNAME, bcrypt.hashSync(ADMIN_PASSWORD, 10), new Date().toISOString());
}
db.prepare("DELETE FROM sessions WHERE expires_at < ?").run(Date.now());

const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "4mb" }));
app.use((req, res, next) => {
  if (req.url.startsWith("/DailyReflect/api/")) req.url = req.url.replace("/DailyReflect/api/", "/api/");
  next();
});

function fail(res, status, message) {
  return res.status(status).json({ ok: false, error: message });
}

function readCookie(req, name) {
  for (const part of (req.headers.cookie || "").split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    if (part.slice(0, index).trim() === name) {
      try { return decodeURIComponent(part.slice(index + 1).trim()); } catch { return ""; }
    }
  }
  return "";
}

function sessionCookie(res, token, maxAge) {
  res.setHeader("Set-Cookie", `${COOKIE_NAME}=${token}; Path=/DailyReflect; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`);
}

function currentUser(req) {
  const token = readCookie(req, COOKIE_NAME);
  if (!token) return null;
  const row = db.prepare(`
    SELECT u.id, u.username, u.is_admin, s.expires_at
    FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?
  `).get(token);
  if (!row || row.expires_at < Date.now()) {
    if (row) db.prepare("DELETE FROM sessions WHERE token = ?").run(token);
    return null;
  }
  return { id: row.id, username: row.username, isAdmin: !!row.is_admin, token };
}

function requireAuth(req, res, next) {
  const user = currentUser(req);
  if (!user) return fail(res, 401, "请先登录");
  req.user = user;
  next();
}

function requireAdmin(req, res, next) {
  if (!req.user.isAdmin) return fail(res, 403, "需要管理员权限");
  next();
}

function publicUser(user) {
  return { username: user.username, isAdmin: user.isAdmin };
}

function validPassword(value) {
  return typeof value === "string" && value.length >= 6 && value.length <= 128;
}

app.get("/api/health", (req, res) => {
  res.json({ ok: true, users: db.prepare("SELECT COUNT(*) AS n FROM users").get().n });
});

app.post("/api/login", (req, res) => {
  const username = typeof req.body?.username === "string" ? req.body.username.trim() : "";
  const password = req.body?.password;
  const row = USERNAME_RE.test(username)
    ? db.prepare("SELECT * FROM users WHERE username = ?").get(username)
    : null;
  if (!row || typeof password !== "string" || !bcrypt.compareSync(password, row.password_hash)) {
    return fail(res, 401, "账号或密码不对");
  }
  const token = crypto.randomBytes(32).toString("hex");
  db.prepare("INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)")
    .run(token, row.id, Date.now() + SESSION_TTL * 1000);
  sessionCookie(res, token, SESSION_TTL);
  res.json({ ok: true, user: publicUser({ username: row.username, isAdmin: !!row.is_admin }) });
});

app.post("/api/logout", (req, res) => {
  const token = readCookie(req, COOKIE_NAME);
  if (token) db.prepare("DELETE FROM sessions WHERE token = ?").run(token);
  sessionCookie(res, "", 0);
  res.json({ ok: true });
});

app.get("/api/me", (req, res) => {
  const user = currentUser(req);
  if (!user) return fail(res, 401, "请先登录");
  res.json({ ok: true, user: publicUser(user) });
});

app.get("/api/state", requireAuth, (req, res) => {
  const row = db.prepare("SELECT state_json, updated_at FROM user_state WHERE user_id = ?").get(req.user.id);
  let state = null;
  if (row) {
    try { state = JSON.parse(row.state_json); } catch { state = null; }
  }
  res.json({ ok: true, state, version: row?.updated_at || null });
});

app.put("/api/state", requireAuth, (req, res) => {
  const state = req.body?.state;
  if (!state || typeof state !== "object" || Array.isArray(state) || !state.periods || !state.tabs) {
    return fail(res, 400, "设置格式不对");
  }
  const current = db.prepare("SELECT updated_at FROM user_state WHERE user_id = ?").get(req.user.id);
  const currentVersion = current?.updated_at || null;
  const baseVersion = req.body?.baseVersion ?? null;
  if (baseVersion !== currentVersion) {
    return res.status(409).json({
      ok: false,
      code: "stale",
      error: "服务器上有更新的设置，请刷新后再修改。",
      version: currentVersion,
    });
  }
  const version = new Date().toISOString();
  db.prepare(`
    INSERT INTO user_state (user_id, state_json, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET state_json = excluded.state_json, updated_at = excluded.updated_at
  `).run(req.user.id, JSON.stringify(state), version);
  res.json({ ok: true, version });
});

app.post("/api/tools/upload", requireAuth, (req, res) => {
  const data = req.body?.data;
  const filename = typeof req.body?.filename === "string" ? req.body.filename : "";
  if (typeof data !== "string") return fail(res, 400, "文件内容不合法");
  const match = /^data:([^;,]*);base64,([\s\S]*)$/.exec(data);
  if (!match) return fail(res, 400, "文件内容不合法");
  if (!/^text\/html$/i.test(match[1]) && !/\.html?$/i.test(filename)) {
    return fail(res, 400, "只支持 HTML 文件");
  }
  let buffer;
  try { buffer = Buffer.from(match[2], "base64"); } catch { return fail(res, 400, "文件解码失败"); }
  if (!buffer.length || buffer.length > 2 * 1024 * 1024) return fail(res, 400, "文件需在 2MB 以内");
  const id = crypto.randomBytes(12).toString("hex");
  const key = `dailyreflect/tools/${id}.html`;
  const cosResult = runCosHelper([key], buffer);
  let url;
  if (cosResult?.url) {
    url = cosResult.url;
  } else {
    fs.writeFileSync(path.join(TOOLS_DIR, `${id}.html`), buffer);
    url = `/DailyReflect/api/tools/file/${id}`;
  }
  res.json({ ok: true, id, url });
});

app.get("/api/tools/file/:id", requireAuth, (req, res) => {
  const id = req.params.id;
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return fail(res, 400, "文件编号不合法");
  let bytes = readCosObject(`dailyreflect/tools/${id}.html`);
  if (!bytes) {
    const file = path.join(TOOLS_DIR, `${id}.html`);
    if (!fs.existsSync(file)) return fail(res, 404, "文件不存在");
    bytes = fs.readFileSync(file);
  }
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache");
  res.send(bytes);
});

app.delete("/api/tools/file/:id", requireAuth, (req, res) => {
  const id = req.params.id;
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return fail(res, 400, "文件编号不合法");
  const file = path.join(TOOLS_DIR, `${id}.html`);
  if (fs.existsSync(file)) fs.unlinkSync(file);
  runCosHelper(["--delete", `dailyreflect/tools/${id}.html`]);
  res.json({ ok: true });
});

app.post("/api/tools/icon/upload", requireAuth, (req, res) => {
  const data = req.body?.data;
  if (typeof data !== "string") return fail(res, 400, "图标内容不合法");
  const match = /^data:([^;,]*);base64,([\s\S]*)$/.exec(data);
  if (!match) return fail(res, 400, "图标内容不合法");
  const ext = ICON_TYPES[match[1].toLowerCase()];
  if (!ext) return fail(res, 400, "只支持 PNG、JPG、WEBP、GIF 图片");
  let buffer;
  try { buffer = Buffer.from(match[2], "base64"); } catch { return fail(res, 400, "图标解码失败"); }
  if (!buffer.length || buffer.length > 1024 * 1024) return fail(res, 400, "图标需在 1MB 以内");
  const id = crypto.randomBytes(12).toString("hex");
  const key = `dailyreflect/icons/${id}.${ext}`;
  const cosResult = runCosHelper([key], buffer);
  let url;
  if (cosResult?.url) {
    url = cosResult.url;
  } else {
    fs.writeFileSync(path.join(ICONS_DIR, `${id}.${ext}`), buffer);
    url = `/DailyReflect/api/tools/icon/${id}`;
  }
  res.json({ ok: true, id, url });
});

app.get("/api/tools/icon/:id", requireAuth, (req, res) => {
  const id = req.params.id;
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return fail(res, 400, "图标编号不合法");
  let bytes = null;
  let ext = null;
  for (const candidate of Object.values(ICON_TYPES)) {
    bytes = readCosObject(`dailyreflect/icons/${id}.${candidate}`);
    if (bytes) { ext = candidate; break; }
  }
  if (!bytes) {
    ext = Object.values(ICON_TYPES).find((value) => fs.existsSync(path.join(ICONS_DIR, `${id}.${value}`)));
    if (!ext) return fail(res, 404, "图标不存在");
    bytes = fs.readFileSync(path.join(ICONS_DIR, `${id}.${ext}`));
  }
  res.setHeader("Content-Type", `image/${ext === "jpg" ? "jpeg" : ext}`);
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Content-Security-Policy", "default-src 'none'");
  res.end(bytes);
});

app.delete("/api/tools/icon/:id", requireAuth, (req, res) => {
  const id = req.params.id;
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return fail(res, 400, "图标编号不合法");
  for (const ext of Object.values(ICON_TYPES)) {
    const file = path.join(ICONS_DIR, `${id}.${ext}`);
    if (fs.existsSync(file)) fs.unlinkSync(file);
    runCosHelper(["--delete", `dailyreflect/icons/${id}.${ext}`]);
  }
  res.json({ ok: true });
});

app.post("/api/me/password", requireAuth, (req, res) => {
  const { oldPassword, newPassword } = req.body || {};
  const row = db.prepare("SELECT password_hash FROM users WHERE id = ?").get(req.user.id);
  if (!row || typeof oldPassword !== "string" || !bcrypt.compareSync(oldPassword, row.password_hash)) {
    return fail(res, 401, "原密码不对");
  }
  if (!validPassword(newPassword)) return fail(res, 400, "新密码需在 6 到 128 位之间");
  db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(bcrypt.hashSync(newPassword, 10), req.user.id);
  res.json({ ok: true });
});

app.get("/api/users", requireAuth, requireAdmin, (req, res) => {
  const rows = db.prepare("SELECT id, username, is_admin, created_at FROM users ORDER BY id").all();
  res.json({ ok: true, users: rows.map((row) => ({
    id: row.id, username: row.username, isAdmin: !!row.is_admin, createdAt: row.created_at,
  })) });
});

app.post("/api/users", requireAuth, requireAdmin, (req, res) => {
  const username = typeof req.body?.username === "string" ? req.body.username.trim() : "";
  const password = req.body?.password;
  const isAdmin = req.body?.isAdmin === true ? 1 : 0;
  if (!USERNAME_RE.test(username)) return fail(res, 400, "账号只能用字母、数字、下划线或连字符，不超过 32 位");
  if (!validPassword(password)) return fail(res, 400, "密码需在 6 到 128 位之间");
  if (db.prepare("SELECT id FROM users WHERE username = ?").get(username)) return fail(res, 409, "这个账号已经存在");
  db.prepare("INSERT INTO users (username, password_hash, is_admin, created_at) VALUES (?, ?, ?, ?)")
    .run(username, bcrypt.hashSync(password, 10), isAdmin, new Date().toISOString());
  res.json({ ok: true });
});

app.post("/api/users/:id/password", requireAuth, requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const password = req.body?.password;
  if (!Number.isInteger(id) || !validPassword(password)) return fail(res, 400, "账号或密码不合法");
  if (!db.prepare("SELECT id FROM users WHERE id = ?").get(id)) return fail(res, 404, "账号不存在");
  db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(bcrypt.hashSync(password, 10), id);
  res.json({ ok: true });
});

app.delete("/api/users/:id", requireAuth, requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id === req.user.id) return fail(res, 400, "不能删除当前登录的账号");
  const result = db.prepare("DELETE FROM users WHERE id = ?").run(id);
  if (!result.changes) return fail(res, 404, "账号不存在");
  db.prepare("DELETE FROM sessions WHERE user_id = ?").run(id);
  db.prepare("DELETE FROM user_state WHERE user_id = ?").run(id);
  res.json({ ok: true });
});

if (STATIC_DIR) {
  app.use("/DailyReflect", express.static(STATIC_DIR, { index: "index.html" }));
}

app.listen(PORT, HOST, () => {
  console.log(`DailyReflect server listening on http://${HOST}:${PORT}`);
});
