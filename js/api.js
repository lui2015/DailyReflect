const API_BASE = "/DailyReflect/api";

async function request(url, options = {}) {
  let response;
  try {
    response = await fetch(API_BASE + url, {
      credentials: "same-origin",
      ...options,
      headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    });
  } catch {
    throw new Error("连不上服务器，请检查网络后重试");
  }
  let data = {};
  try { data = await response.json(); } catch { /* 空响应按错误处理 */ }
  if (!response.ok) {
    const error = new Error(data.error || "请求失败，请重试");
    error.status = response.status;
    throw error;
  }
  return data;
}

export const api = {
  me: () => request("/me"),
  login: (username, password) => request("/login", { method: "POST", body: JSON.stringify({ username, password }) }),
  logout: () => request("/logout", { method: "POST" }),
  getState: () => request("/state"),
  saveState: (state, baseVersion = null) => request("/state", { method: "PUT", body: JSON.stringify({ state, baseVersion }) }),
  uploadHtml: (data, filename) => request("/tools/upload", {
    method: "POST", body: JSON.stringify({ data, filename }),
  }),
  deleteToolFile: (id) => request(`/tools/file/${id}`, { method: "DELETE" }),
  uploadIcon: (data, filename) => request("/tools/icon/upload", {
    method: "POST", body: JSON.stringify({ data, filename }),
  }),
  deleteIcon: (id) => request(`/tools/icon/${id}`, { method: "DELETE" }),
  changePassword: (oldPassword, newPassword) => request("/me/password", {
    method: "POST", body: JSON.stringify({ oldPassword, newPassword }),
  }),
  users: () => request("/users"),
  addUser: (username, password, isAdmin) => request("/users", {
    method: "POST", body: JSON.stringify({ username, password, isAdmin }),
  }),
  resetPassword: (id, password) => request(`/users/${id}/password`, {
    method: "POST", body: JSON.stringify({ password }),
  }),
  deleteUser: (id) => request(`/users/${id}`, { method: "DELETE" }),
};
