const csrfToken = document.querySelector('meta[name="csrf-token"]').content;
const message = document.getElementById("management-message");
const rows = document.getElementById("account-rows");
const accountSearch = document.getElementById("account-search");
const accountDialog = document.getElementById("account-dialog");
const accountForm = document.getElementById("account-form");
const deleteDialog = document.getElementById("delete-dialog");
const modelForm = document.getElementById("model-form");
const modelList = document.getElementById("model-list");
const modelDeleteDialog = document.getElementById("model-delete-dialog");

let users = [];
let models = [];
let pendingDelete = null;
let pendingModelDelete = null;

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

function modelActionButton(label, action, modelId, danger = false) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = label;
  button.dataset.modelAction = action;
  button.dataset.modelId = modelId;
  if (danger) button.className = "danger";
  return button;
}

function modelRow(model) {
  const row = document.createElement("article");
  row.className = "model-list-row";

  const identity = document.createElement("div");
  identity.className = "model-list-identity";
  const heading = document.createElement("div");
  heading.className = "model-list-name";
  const label = document.createElement("strong");
  label.textContent = model.label || model.model;
  const state = document.createElement("span");
  state.className = "model-status online";
  state.textContent = "可用";
  heading.append(label, state);
  const modelName = document.createElement("p");
  modelName.textContent = model.model;
  identity.append(heading, modelName);

  const connection = document.createElement("div");
  connection.className = "model-list-connection";
  const addressLabel = document.createElement("span");
  addressLabel.textContent = "接口地址";
  const address = document.createElement("code");
  address.textContent = model.base_url;
  address.title = model.base_url;
  const secret = document.createElement("small");
  secret.textContent = `API Key：${model.has_api_key ? "已保存" : "未配置"}`;
  connection.append(addressLabel, address, secret);

  const actions = document.createElement("div");
  actions.className = "model-list-actions";
  actions.append(
    modelActionButton("编辑", "edit", model.id),
    modelActionButton("删除", "delete", model.id, true)
  );
  row.append(identity, connection, actions);
  return row;
}

function renderModels(presets) {
  models = Array.isArray(presets) ? presets : [];
  modelList.replaceChildren();
  document.getElementById("model-list-count").textContent =
    `${models.length} 个`;
  const status = document.getElementById("model-status");
  status.className = `model-status ${models.length ? "online" : "offline"}`;
  status.textContent = models.length
    ? `${models.length} 套可用`
    : "0 套可用";
  document.getElementById("model-nav-state").textContent = models.length
    ? `${models.length} 套可用`
    : "未配置";
  document.getElementById("model-form-state").textContent = models.length
    ? `已保存 ${models.length} 个模型`
    : "尚未添加模型";

  if (!models.length) {
    const empty = document.createElement("p");
    empty.className = "model-list-empty";
    empty.textContent = "还没有添加模型。";
    modelList.append(empty);
    return;
  }
  models.forEach((model) => modelList.append(modelRow(model)));
}

async function loadModels() {
  const data = await api("/management/api/models");
  renderModels(data.presets || []);
}

function setModelFormError(text = "") {
  document.getElementById("model-form-error").textContent = text;
}

function resetModelForm() {
  modelForm.reset();
  document.getElementById("model-id").value = "";
  document.getElementById("model-temperature").value = "0.1";
  document.getElementById("model-max-tokens").value = "2200";
  document.getElementById("model-timeout").value = "120";
  document.getElementById("model-form-title").textContent = "添加模型";
  document.getElementById("model-submit").textContent = "添加模型";
  document.getElementById("cancel-model-edit").hidden = true;
  document.getElementById("clear-model-key-row").hidden = true;
  document.getElementById("model-key-hint").textContent =
    "API Key 将只保存在服务器端。";
  setModelFormError();
}

function editModel(modelId) {
  const model = models.find((item) => item.id === modelId);
  if (!model) return;
  document.getElementById("model-id").value = model.id;
  document.getElementById("model-label").value = model.label || "";
  document.getElementById("model-name").value = model.model || "";
  document.getElementById("model-base-url").value = model.base_url || "";
  document.getElementById("model-api-key").value = "";
  document.getElementById("model-temperature").value =
    String(model.temperature ?? 0.1);
  document.getElementById("model-max-tokens").value =
    String(model.max_tokens ?? 2200);
  document.getElementById("model-timeout").value =
    String(model.timeout ?? 120);
  document.getElementById("clear-model-key").checked = false;
  document.getElementById("clear-model-key-row").hidden = false;
  document.getElementById("model-form-title").textContent = "编辑模型";
  document.getElementById("model-submit").textContent = "保存修改";
  document.getElementById("cancel-model-edit").hidden = false;
  document.getElementById("model-key-hint").textContent = model.has_api_key
    ? "API Key 已保存；留空表示保持不变。"
    : "该模型尚未保存 API Key。";
  setModelFormError();
  document.querySelector(".model-form-section").scrollIntoView({
    behavior: "smooth",
    block: "start",
  });
}

async function saveModel(event) {
  event.preventDefault();
  clearMessage();
  setModelFormError();
  const modelId = document.getElementById("model-id").value;
  const payload = {
    label: document.getElementById("model-label").value.trim(),
    model: document.getElementById("model-name").value.trim(),
    base_url: document.getElementById("model-base-url").value.trim(),
    api_key: document.getElementById("model-api-key").value,
    clear_api_key: document.getElementById("clear-model-key").checked,
    temperature: Number(document.getElementById("model-temperature").value),
    max_tokens: Number(document.getElementById("model-max-tokens").value),
    timeout: Number(document.getElementById("model-timeout").value),
  };
  const button = document.getElementById("model-submit");
  button.disabled = true;
  try {
    const data = await api(
      modelId
        ? `/management/api/models/${encodeURIComponent(modelId)}`
        : "/management/api/models",
      {
        method: modelId ? "PUT" : "POST",
        body: JSON.stringify(payload),
      }
    );
    await loadModels();
    resetModelForm();
    showMessage(
      modelId
        ? `模型“${data.preset.label}”已更新`
        : `模型“${data.preset.label}”已添加`
    );
  } catch (requestError) {
    setModelFormError(requestError.message);
  } finally {
    button.disabled = false;
  }
}

function askDeleteModel(modelId) {
  const model = models.find((item) => item.id === modelId);
  if (!model) return;
  pendingModelDelete = model;
  document.getElementById("model-delete-description").textContent =
    `将删除模型“${model.label}”。仍选择该模型的学生会自动回退到其他可用模型。`;
  document.getElementById("model-delete-error").textContent = "";
  modelDeleteDialog.showModal();
}

async function confirmDeleteModel() {
  if (!pendingModelDelete) return;
  const error = document.getElementById("model-delete-error");
  error.textContent = "";
  const button = document.getElementById("confirm-model-delete");
  button.disabled = true;
  try {
    await api(
      `/management/api/models/${encodeURIComponent(pendingModelDelete.id)}`,
      { method: "DELETE" }
    );
    const deletedLabel = pendingModelDelete.label;
    if (document.getElementById("model-id").value === pendingModelDelete.id) {
      resetModelForm();
    }
    pendingModelDelete = null;
    modelDeleteDialog.close();
    await loadModels();
    showMessage(`模型“${deletedLabel}”已删除`);
  } catch (requestError) {
    error.textContent = requestError.message;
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
modelForm.addEventListener("submit", saveModel);
document.getElementById("cancel-model-edit").addEventListener("click", resetModelForm);
modelList.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-model-action]");
  if (!button) return;
  if (button.dataset.modelAction === "edit") editModel(button.dataset.modelId);
  if (button.dataset.modelAction === "delete") {
    askDeleteModel(button.dataset.modelId);
  }
});
document
  .getElementById("confirm-model-delete")
  .addEventListener("click", confirmDeleteModel);

Promise.all([loadUsers(), loadModels()])
  .then(() => {
    if (location.hash === "#model") switchView("model");
    else switchView("accounts");
  })
  .catch((error) => {
    showMessage(error.message, "error");
  });
