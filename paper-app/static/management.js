const csrfToken = document.querySelector('meta[name="csrf-token"]').content;
const message = document.getElementById("management-message");
const rows = document.getElementById("account-rows");
const accountSearch = document.getElementById("account-search");
const accountDialog = document.getElementById("account-dialog");
const accountForm = document.getElementById("account-form");
const deleteDialog = document.getElementById("delete-dialog");
const modelPresetForms = document.querySelectorAll(".model-preset-form");

let users = [];
let pendingDelete = null;

function showMessage(text, type = "success") {
  message.textContent = text;
  message.className = `management-message visible ${type}`;
}

function clearMessage() {
  message.textContent = "";
  message.className = "management-message";
}

async function api(path, options = {}) {
  const headers = new Headers(options.headers || {});
  if (options.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  if ((options.method || "GET").toUpperCase() !== "GET") {
    headers.set("X-CSRF-Token", csrfToken);
  }
  const response = await fetch(path, { ...options, headers });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || "请求失败，请稍后重试");
  }
  return data;
}

function formatDate(value) {
  if (!value) return "-";
  const date = new Date(value.endsWith("Z") ? value : `${value}Z`);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function createCell(label, content) {
  const cell = document.createElement("td");
  cell.dataset.label = label;
  if (typeof content === "string") {
    cell.textContent = content;
  } else {
    cell.append(content);
  }
  return cell;
}

function actionButton(label, action, username, danger = false) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = label;
  button.dataset.action = action;
  button.dataset.username = username;
  if (danger) button.className = "danger";
  return button;
}

function accountRow(user) {
  const row = document.createElement("tr");

  const identity = document.createElement("div");
  identity.className = "account-cell";
  const username = document.createElement("strong");
  username.textContent = user.username;
  if (user.is_admin) {
    const role = document.createElement("span");
    role.className = "role-badge";
    role.textContent = "管理员";
    username.append(role);
  }
  const id = document.createElement("span");
  id.textContent = `ID ${user.id}`;
  identity.append(username, id);
  row.append(createCell("账号", identity));
  row.append(createCell("显示名", user.display_name));

  const state = document.createElement("span");
  state.className = `status ${user.is_active ? "state-active" : "state-disabled"}`;
  state.textContent = user.is_active ? "启用" : "停用";
  row.append(createCell("状态", state));
  row.append(createCell("创建时间", formatDate(user.created_at)));

  const actions = document.createElement("div");
  actions.className = "row-actions";
  actions.append(actionButton("编辑", "edit", user.username));
  if (!user.is_admin) {
    actions.append(
      actionButton(
        user.is_active ? "停用" : "启用",
        "toggle",
        user.username
      ),
      actionButton("删除", "delete", user.username, true)
    );
  }
  row.append(createCell("操作", actions));
  return row;
}

function renderUsers() {
  const query = accountSearch.value.trim().toLowerCase();
  const visible = users.filter((user) => {
    if (!query) return true;
    return (
      user.username.toLowerCase().includes(query) ||
      user.display_name.toLowerCase().includes(query)
    );
  });
  rows.replaceChildren();
  if (!visible.length) {
    const row = document.createElement("tr");
    const cell = document.createElement("td");
    cell.className = "empty";
    cell.colSpan = 5;
    cell.textContent = query ? "没有匹配的账号" : "暂无账号";
    row.append(cell);
    rows.append(row);
    return;
  }
  visible.forEach((user) => rows.append(accountRow(user)));
}

async function loadUsers() {
  const data = await api("/management/api/users");
  users = data.users;
  document.getElementById("account-count").textContent = String(
    users.filter((user) => !user.is_admin).length
  );
  renderUsers();
}

function openAccountDialog(user = null) {
  clearMessage();
  document.getElementById("account-dialog-error").textContent = "";
  document.getElementById("account-original-username").value =
    user?.username || "";
  document.getElementById("account-dialog-title").textContent = user
    ? "编辑账号"
    : "新建账号";
  document.getElementById("account-submit").textContent = user
    ? "保存修改"
    : "创建账号";

  const username = document.getElementById("account-username");
  username.value = user?.username || "";
  username.readOnly = Boolean(user);
  document.getElementById("account-display-name").value =
    user?.display_name || "";
  const password = document.getElementById("account-password");
  password.value = "";
  password.required = !user;
  document.getElementById("account-password-hint").textContent = user
    ? "留空表示不修改密码；新密码至少 8 个字符。"
    : "新账号密码至少 8 个字符。";
  const active = document.getElementById("account-active");
  active.checked = user ? user.is_active : true;
  active.disabled = Boolean(user?.is_admin);
  accountDialog.showModal();
  username.focus();
}

async function saveAccount(event) {
  event.preventDefault();
  const error = document.getElementById("account-dialog-error");
  error.textContent = "";
  const original = document.getElementById("account-original-username").value;
  const payload = {
    username: document.getElementById("account-username").value.trim(),
    display_name: document.getElementById("account-display-name").value.trim(),
    password: document.getElementById("account-password").value,
    is_active: document.getElementById("account-active").checked,
  };
  try {
    if (original) {
      if (!payload.password) delete payload.password;
      const data = await api(`/management/api/users/${encodeURIComponent(original)}`, {
        method: "PATCH",
        body: JSON.stringify(payload),
      });
      users = users.map((user) =>
        user.username === original ? data.user : user
      );
      showMessage(`账号 ${original} 已更新`);
    } else {
      const data = await api("/management/api/users", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      users.push(data.user);
      users.sort((a, b) => a.username.localeCompare(b.username));
      showMessage(`账号 ${data.user.username} 已创建`);
    }
    accountDialog.close();
    await loadUsers();
  } catch (requestError) {
    error.textContent = requestError.message;
  }
}

function askDelete(user) {
  pendingDelete = user;
  document.getElementById("delete-description").textContent =
    `将删除账号“${user.username}”及其全部文献、上传文件和导出记录。此操作不能撤销。`;
  document.getElementById("delete-dialog-error").textContent = "";
  deleteDialog.showModal();
}

async function confirmDelete() {
  if (!pendingDelete) return;
  const error = document.getElementById("delete-dialog-error");
  error.textContent = "";
  try {
    await api(`/management/api/users/${encodeURIComponent(pendingDelete.username)}`, {
      method: "DELETE",
    });
    showMessage(`账号 ${pendingDelete.username} 已删除`);
    pendingDelete = null;
    deleteDialog.close();
    await loadUsers();
  } catch (requestError) {
    error.textContent = requestError.message;
  }
}

async function toggleUser(username) {
  const user = users.find((item) => item.username === username);
  if (!user) return;
  try {
    const data = await api(`/management/api/users/${encodeURIComponent(username)}`, {
      method: "PATCH",
      body: JSON.stringify({ is_active: !user.is_active }),
    });
    users = users.map((item) => (item.username === username ? data.user : item));
    renderUsers();
    showMessage(`账号 ${username} 已${data.user.is_active ? "启用" : "停用"}`);
  } catch (requestError) {
    showMessage(requestError.message, "error");
  }
}

function presetCard(presetId) {
  return document.querySelector(`[data-preset-card="${presetId}"]`);
}

function presetField(card, field) {
  return card.querySelector(`[data-field="${field}"]`);
}

function setPresetEnabled(card, enabled) {
  presetField(card, "enabled").checked = enabled;
  ["base_url", "model", "api_key", "clear_api_key"].forEach((field) => {
    presetField(card, field).disabled = !enabled;
  });
}

function renderPreset(preset) {
  const card = presetCard(preset.id);
  if (!card) return;
  const enabled = Boolean(preset.base_url && preset.model);
  setPresetEnabled(card, enabled);
  presetField(card, "base_url").value = preset.base_url || "";
  presetField(card, "model").value = preset.model || "";
  presetField(card, "api_key").value = "";
  presetField(card, "clear_api_key").checked = false;

  const status = card.querySelector("[data-preset-status]");
  status.className = `model-status ${enabled ? "online" : "offline"}`;
  status.textContent = enabled ? "已配置" : "未配置";
  card.querySelector("[data-secret-state]").textContent =
    `API Key 状态：${preset.has_api_key ? "已保存" : "未配置"}`;
}

function renderModels(presets) {
  presets.forEach(renderPreset);
  const configured = presets.filter(
    (preset) => preset.base_url && preset.model
  ).length;
  const status = document.getElementById("model-status");
  status.className = `model-status ${configured ? "online" : "offline"}`;
  status.textContent = `${configured} 套可用`;
  document.getElementById("model-nav-state").textContent = configured
    ? `${configured} 套可用`
    : "未配置";
}

async function loadModels() {
  const data = await api("/management/api/models");
  renderModels(data.presets || []);
}

async function savePreset(event) {
  event.preventDefault();
  clearMessage();
  const form = event.currentTarget;
  const presetId = form.dataset.presetId;
  const card = presetCard(presetId);
  const payload = {
    enabled: presetField(card, "enabled").checked,
    base_url: presetField(card, "base_url").value.trim(),
    model: presetField(card, "model").value.trim(),
    api_key: presetField(card, "api_key").value,
    clear_api_key: presetField(card, "clear_api_key").checked,
  };
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    const data = await api(`/management/api/models/${encodeURIComponent(presetId)}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    });
    renderPreset(data.preset);
    const presets = Array.from(document.querySelectorAll("[data-preset-card]"))
      .map((item) => {
        const model = presetField(item, "model").value.trim();
        const baseUrl = presetField(item, "base_url").value.trim();
        return { base_url: baseUrl, model };
      });
    renderModels(presets);
    showMessage(
      data.preset.base_url
        ? `${data.preset.label}配置已保存`
        : `${data.preset.label}已关闭`
    );
  } catch (requestError) {
    showMessage(requestError.message, "error");
  } finally {
    button.disabled = false;
  }
}

function switchView(view) {
  document.querySelectorAll(".management-nav").forEach((button) => {
    button.classList.toggle("active", button.dataset.view === view);
  });
  document.querySelectorAll(".management-view").forEach((panel) => {
    const active = panel.id === `${view}-view`;
    panel.classList.toggle("active", active);
    panel.hidden = !active;
  });
  history.replaceState(null, "", `#${view}`);
}

document.querySelectorAll(".management-nav").forEach((button) => {
  button.addEventListener("click", () => switchView(button.dataset.view));
});

document.getElementById("create-account").addEventListener("click", () => {
  openAccountDialog();
});

document.querySelectorAll("[data-close-dialog]").forEach((button) => {
  button.addEventListener("click", () => {
    document.getElementById(button.dataset.closeDialog).close();
  });
});

rows.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-action]");
  if (!button) return;
  const user = users.find((item) => item.username === button.dataset.username);
  if (!user) return;
  if (button.dataset.action === "edit") openAccountDialog(user);
  if (button.dataset.action === "toggle") toggleUser(user.username);
  if (button.dataset.action === "delete") askDelete(user);
});

accountSearch.addEventListener("input", renderUsers);
accountForm.addEventListener("submit", saveAccount);
document.getElementById("confirm-delete").addEventListener("click", confirmDelete);
modelPresetForms.forEach((form) => {
  const card = presetCard(form.dataset.presetId);
  presetField(card, "enabled").addEventListener("change", (event) => {
    setPresetEnabled(card, event.target.checked);
  });
  form.addEventListener("submit", savePreset);
});

Promise.all([loadUsers(), loadModels()])
  .then(() => {
    if (location.hash === "#model") switchView("model");
    else switchView("accounts");
  })
  .catch((error) => {
    showMessage(error.message, "error");
  });
