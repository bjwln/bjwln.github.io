const state = {
  session: {},
  documents: [],
  selectedDocs: new Set(),
  summaries: [],
  ragResults: [],
  screeningRules: {},
  screeningResults: [],
  modelSettings: {},
};

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function setMessage(id, text, type = "") {
  const element = document.getElementById(id);
  element.textContent = text || "";
  element.className = text ? `message ${type}`.trim() : "message";
}

async function api(path, options = {}) {
  const csrfToken = document.querySelector('meta[name="csrf-token"]').content;
  const response = await fetch(path, {
    credentials: "same-origin",
    ...options,
    headers: {
      ...(options.body && !(options.body instanceof FormData)
        ? { "Content-Type": "application/json" }
        : {}),
      "X-CSRF-Token": csrfToken,
      ...(options.headers || {}),
    },
  });
  let data = {};
  try {
    data = await response.json();
  } catch (_) {
    data = { error: "服务器返回格式错误" };
  }
  if (!response.ok) {
    if (response.status === 401) {
      window.location.assign("/login");
    }
    throw new Error(data.error || `请求失败：${response.status}`);
  }
  return data;
}

function selectedDocumentIds() {
  return Array.from(state.selectedDocs);
}

function modelSourceLabel(source) {
  if (source === "server" || source === "preset" || source === "admin") {
    return "管理员模型";
  }
  if (source === "personal") return "我的模型";
  return "未配置模型";
}

function renderModelBadge(modelState) {
  const badge = document.getElementById("mode-badge");
  const configured = Boolean(modelState.model_configured);
  const name = String(modelState.model_name || "").trim();
  badge.textContent = configured ? (name ? `模型：${name}` : "模型已就绪") : "离线检索模式";
  badge.className = `badge ${configured ? "online" : "offline"}`;
  badge.title = configured
    ? `当前模型：${name || "已配置"}（${modelSourceLabel(modelState.model_source)}）`
    : "当前没有可用模型";
}

async function loadSession() {
  try {
    state.session = await api("/api/session");
    renderModelBadge(state.session);
  } catch (error) {
    setMessage("upload-message", error.message, "error");
  }
}

function renderModelSettings(data) {
  state.modelSettings = data;
  const current = document.getElementById("model-current");
  const presets = Array.isArray(data.presets) ? data.presets : [];
  const personalModels = Array.isArray(data.personal_models)
    ? data.personal_models
    : [];
  const selectedAdmin = data.selected_model_source === "admin"
    ? presets.find((preset) => preset.id === data.selected_model_id)
    : null;
  const selectedPersonal = data.selected_model_source === "personal"
    ? personalModels.find((model) => model.id === data.selected_model_id)
    : null;
  const selected = selectedPersonal || selectedAdmin;
  const selectedLabel = String(selected?.label || selected?.model || "").trim();
  const name = String(data.model_name || "").trim();
  if (!data.model_configured) {
    current.textContent = selectedLabel
      ? `${selectedLabel}尚未配置，文献分析将进入离线检索模式。`
      : "当前没有可用模型，文献分析将进入离线检索模式。";
    current.className = "notice warning";
  } else {
    current.textContent = selectedLabel
      ? `当前使用：${selectedLabel} · ${name || "已配置"}（${modelSourceLabel(data.selected_model_source)}）`
      : `当前模型：${name || "已配置"}`;
    current.className = "notice";
  }

  const select = document.getElementById("model-preset-select");
  select.replaceChildren();
  const saveButton = document.getElementById("save-model-settings");
  if (!presets.length) {
    const option = document.createElement("option");
    option.value = "";
    option.textContent = "暂无管理员模型";
    option.disabled = true;
    option.selected = true;
    select.append(option);
    select.disabled = true;
    saveButton.disabled = true;
  } else {
    select.disabled = false;
    if (data.selected_model_source !== "admin") {
      const option = document.createElement("option");
      option.value = "";
      option.textContent = "选择管理员模型";
      option.disabled = true;
      option.selected = true;
      select.append(option);
    }
    presets.forEach((preset) => {
      const option = document.createElement("option");
      option.value = String(preset.id || "");
      option.textContent = preset.configured
        ? `${preset.label || preset.id} · ${preset.model_name || "已配置"}`
        : `${preset.label || preset.id} · 未配置`;
      option.disabled = !preset.configured;
      option.selected = preset.id === data.selected_preset_id;
      select.append(option);
    });
    saveButton.disabled = !select.value;
  }

  renderPersonalModels(data, personalModels);
  renderModelBadge(data);
}

function renderPersonalModels(data, models) {
  const list = document.getElementById("personal-model-list");
  document.getElementById("personal-model-count").textContent = `${models.length} 个`;
  if (!models.length) {
    list.innerHTML = '<p class="personal-model-empty">还没有个人模型。填写下方表单即可添加并启用。</p>';
    return;
  }
  list.innerHTML = models.map((model) => {
    const selected = data.selected_model_source === "personal"
      && data.selected_model_id === model.id;
    const modelId = escapeHtml(model.id);
    const keyStatus = model.has_api_key ? "已保存 API Key" : "未设置 API Key";
    return `
      <article class="personal-model-card${selected ? " selected" : ""}">
        <div class="personal-model-card-head">
          <strong>${escapeHtml(model.label || model.model)}</strong>
          <span class="badge ${selected ? "online" : "neutral"}">${selected ? "使用中" : "个人模型"}</span>
        </div>
        <div class="personal-model-card-meta">
          <span>模型：<code>${escapeHtml(model.model)}</code></span>
          <span>接口：<code>${escapeHtml(model.base_url)}</code></span>
          <span>${keyStatus} · Temperature ${escapeHtml(model.temperature)} · Max Tokens ${escapeHtml(model.max_tokens)}</span>
        </div>
        <div class="personal-model-card-actions">
          <button type="button" data-model-action="select" data-model-id="${modelId}" ${selected ? "disabled" : ""}>${selected ? "使用中" : "应用此模型"}</button>
          <button type="button" data-model-action="edit" data-model-id="${modelId}">编辑</button>
          <button type="button" class="danger" data-model-action="delete" data-model-id="${modelId}">删除</button>
        </div>
      </article>
    `;
  }).join("");
}

function syncAdminModelSaveButton() {
  const select = document.getElementById("model-preset-select");
  const saveButton = document.getElementById("save-model-settings");
  saveButton.disabled = select.disabled || !select.value;
}

async function loadModelSettings() {
  try {
    renderModelSettings(await api("/api/model-settings"));
  } catch (error) {
    setMessage("model-message", error.message, "error");
  }
}

async function saveModelSettings(event) {
  event.preventDefault();
  const presetId = document.getElementById("model-preset-select").value;
  if (!presetId) {
    setMessage("model-message", "请选择模型。", "error");
    return;
  }
  const button = document.getElementById("save-model-settings");
  button.disabled = true;
  setMessage("model-message", "正在切换模型...");
  try {
    const data = await api("/api/model-settings", {
      method: "PUT",
      body: JSON.stringify({ source: "admin", preset_id: presetId }),
    });
    state.session = { ...state.session, ...data };
    renderModelSettings(data);
    setMessage("model-message", "已应用所选模型。", "success");
  } catch (error) {
    setMessage("model-message", error.message, "error");
  } finally {
    if (button.isConnected) syncAdminModelSaveButton();
  }
}

function resetPersonalModelForm() {
  const form = document.getElementById("personal-model-form");
  form.reset();
  document.getElementById("personal-model-id").value = "";
  document.getElementById("personal-model-label").value = "";
  document.getElementById("personal-model-name").value = "";
  document.getElementById("personal-model-base-url").value = "";
  document.getElementById("personal-model-api-key").value = "";
  document.getElementById("personal-model-api-key").placeholder = "可选，不使用鉴权时留空";
  document.getElementById("personal-model-clear-key").checked = false;
  document.getElementById("personal-clear-key-row").hidden = true;
  document.getElementById("personal-model-temperature").value = "0.1";
  document.getElementById("personal-model-max-tokens").value = "2200";
  document.getElementById("personal-model-timeout").value = "120";
  document.getElementById("personal-model-form-title").textContent = "添加个人模型";
  document.getElementById("personal-model-submit").textContent = "添加并启用";
  document.getElementById("personal-model-key-hint").textContent = "API Key 只保存在你的独立模型库中。";
  document.getElementById("cancel-personal-model-edit").hidden = true;
}

function fillPersonalModelForm(model) {
  resetPersonalModelForm();
  document.getElementById("personal-model-id").value = String(model.id || "");
  document.getElementById("personal-model-label").value = String(model.label || "");
  document.getElementById("personal-model-name").value = String(model.model || "");
  document.getElementById("personal-model-base-url").value = String(model.base_url || "");
  document.getElementById("personal-model-temperature").value = String(model.temperature ?? 0.1);
  document.getElementById("personal-model-max-tokens").value = String(model.max_tokens ?? 2200);
  document.getElementById("personal-model-timeout").value = String(model.timeout ?? 120);
  document.getElementById("personal-model-form-title").textContent = "编辑个人模型";
  document.getElementById("personal-model-submit").textContent = "保存修改";
  document.getElementById("personal-model-api-key").placeholder = "留空表示保留旧 Key";
  document.getElementById("personal-model-clear-key").checked = false;
  document.getElementById("personal-clear-key-row").hidden = false;
  document.getElementById("personal-model-key-hint").textContent = model.has_api_key
    ? "已保存 API Key。留空会保留原值，勾选下方选项可以清除。"
    : "当前未设置 API Key。";
  document.getElementById("cancel-personal-model-edit").hidden = false;
  document.getElementById("personal-model-form").scrollIntoView({
    behavior: "smooth",
    block: "start",
  });
}

function personalModelPayload() {
  return {
    label: document.getElementById("personal-model-label").value.trim(),
    model: document.getElementById("personal-model-name").value.trim(),
    base_url: document.getElementById("personal-model-base-url").value.trim(),
    api_key: document.getElementById("personal-model-api-key").value,
    clear_api_key: document.getElementById("personal-model-clear-key").checked,
    temperature: document.getElementById("personal-model-temperature").value,
    max_tokens: document.getElementById("personal-model-max-tokens").value,
    timeout: document.getElementById("personal-model-timeout").value,
  };
}

async function submitPersonalModel(event) {
  event.preventDefault();
  const presetId = document.getElementById("personal-model-id").value.trim();
  const button = document.getElementById("personal-model-submit");
  button.disabled = true;
  setMessage("model-message", presetId ? "正在保存个人模型..." : "正在添加个人模型...");
  try {
    const data = await api(
      presetId ? `/api/models/${encodeURIComponent(presetId)}` : "/api/models",
      {
        method: presetId ? "PUT" : "POST",
        body: JSON.stringify(personalModelPayload()),
      }
    );
    state.session = { ...state.session, ...data };
    renderModelSettings(data);
    renderModelBadge(state.session);
    resetPersonalModelForm();
    setMessage(
      "model-message",
      presetId ? "个人模型已更新。" : "个人模型已添加并启用。",
      "success"
    );
  } catch (error) {
    setMessage("model-message", error.message, "error");
  } finally {
    button.disabled = false;
  }
}

async function selectPersonalModel(presetId, button) {
  if (!presetId) return;
  button.disabled = true;
  setMessage("model-message", "正在切换模型...");
  try {
    const data = await api("/api/model-settings", {
      method: "PUT",
      body: JSON.stringify({ source: "personal", preset_id: presetId }),
    });
    state.session = { ...state.session, ...data };
    renderModelSettings(data);
    renderModelBadge(state.session);
    setMessage("model-message", "已应用个人模型。", "success");
  } catch (error) {
    setMessage("model-message", error.message, "error");
    button.disabled = false;
  }
}

function editPersonalModel(presetId) {
  const models = Array.isArray(state.modelSettings.personal_models)
    ? state.modelSettings.personal_models
    : [];
  const model = models.find((item) => item.id === presetId);
  if (!model) {
    setMessage("model-message", "个人模型不存在，请刷新页面。", "error");
    return;
  }
  fillPersonalModelForm(model);
  setMessage("model-message", "");
}

async function deletePersonalModel(presetId, button) {
  const models = Array.isArray(state.modelSettings.personal_models)
    ? state.modelSettings.personal_models
    : [];
  const model = models.find((item) => item.id === presetId);
  if (!model) {
    setMessage("model-message", "个人模型不存在，请刷新页面。", "error");
    return;
  }
  if (!window.confirm(`确定删除“${model.label || model.model}”吗？`)) return;
  button.disabled = true;
  setMessage("model-message", "正在删除个人模型...");
  try {
    const data = await api(`/api/models/${encodeURIComponent(presetId)}`, {
      method: "DELETE",
    });
    state.session = { ...state.session, ...data };
    renderModelSettings(data);
    renderModelBadge(state.session);
    if (document.getElementById("personal-model-id").value === presetId) {
      resetPersonalModelForm();
    }
    setMessage("model-message", "个人模型已删除。", "success");
  } catch (error) {
    setMessage("model-message", error.message, "error");
    button.disabled = false;
  }
}

function handlePersonalModelListClick(event) {
  const button = event.target.closest("[data-model-action]");
  if (!button) return;
  const presetId = button.dataset.modelId || "";
  const action = button.dataset.modelAction;
  if (action === "select") selectPersonalModel(presetId, button);
  if (action === "edit") editPersonalModel(presetId);
  if (action === "delete") deletePersonalModel(presetId, button);
}

async function loadDocuments() {
  try {
    const data = await api("/api/documents");
    state.documents = data.documents;
    state.selectedDocs = new Set(
      state.documents.map((document) => document.document_id).filter((id) => state.selectedDocs.has(id))
    );
    renderDocuments();
    renderSummarySelection();
    renderRagSelection();
    document.getElementById("document-count").textContent = `${state.documents.length} 篇文献`;
  } catch (error) {
    setMessage("upload-message", error.message, "error");
  }
}

function renderDocuments() {
  const tbody = document.getElementById("document-table");
  if (!state.documents.length) {
    tbody.innerHTML = '<tr><td colspan="6" class="empty" data-label="">暂无文献</td></tr>';
    return;
  }
  tbody.innerHTML = state.documents.map((document) => `
    <tr>
      <td data-label="选择"><input type="checkbox" data-doc="${escapeHtml(document.document_id)}" ${state.selectedDocs.has(document.document_id) ? "checked" : ""}></td>
      <td data-label="文献"><strong>${escapeHtml(document.title)}</strong><div class="small">${escapeHtml(document.filename)}</div></td>
      <td data-label="页数">${document.pages}</td>
      <td data-label="文本块">${document.chunks}</td>
      <td data-label="字符数">${document.characters}</td>
      <td data-label="操作"><button class="danger" data-delete="${escapeHtml(document.document_id)}">删除</button></td>
    </tr>
  `).join("");
}

function renderSummarySelection() {
  const element = document.getElementById("summary-selection");
  const selected = state.documents.filter((document) => state.selectedDocs.has(document.document_id));
  if (!state.documents.length) {
    element.textContent = "文献库为空，请先上传文献。";
    element.className = "notice warning";
    return;
  }
  if (!selected.length) {
    element.textContent = "尚未选择文献。请先到“文献库”勾选需要总结的一篇或多篇论文。";
    element.className = "notice warning";
    return;
  }
  const names = selected.slice(0, 3).map((document) => document.title).join("、");
  const more = selected.length > 3 ? `等 ${selected.length} 篇` : "";
  element.textContent = `当前将总结 ${selected.length} 篇：${names}${more}`;
  element.className = "notice";
}

function renderRagSelection() {
  const element = document.getElementById("rag-selection");
  const selected = state.documents.filter((document) => state.selectedDocs.has(document.document_id));
  if (!state.documents.length) {
    element.textContent = "文献库为空，请先上传文献。";
    element.className = "notice warning";
    return;
  }
  if (!selected.length) {
    element.textContent = "尚未选择文献。请先到“文献库”勾选需要问答的一篇或多篇论文。";
    element.className = "notice warning";
    return;
  }
  const names = selected.slice(0, 3).map((document) => document.title).join("、");
  const more = selected.length > 3 ? `等 ${selected.length} 篇` : "";
  element.textContent = `当前将在 ${selected.length} 篇文献中检索：${names}${more}`;
  element.className = "notice";
}

async function uploadFiles() {
  const input = document.getElementById("upload-files");
  if (!input.files.length) {
    setMessage("upload-message", "请选择文件。", "error");
    return;
  }
  const formData = new FormData();
  Array.from(input.files).forEach((file) => formData.append("files", file));
  setMessage("upload-message", "正在解析文献...");
  try {
    const data = await api("/api/documents", { method: "POST", body: formData });
    input.value = "";
    await loadDocuments();
    const uploaded = data.documents.map((document) => document.title).join("、");
    const errors = data.errors.length ? `；失败：${data.errors.join("；")}` : "";
    setMessage("upload-message", `已入库：${uploaded}${errors}`, data.errors.length ? "error" : "success");
  } catch (error) {
    setMessage("upload-message", error.message, "error");
  }
}

async function importClassroomExamples() {
  const button = document.getElementById("import-classroom-examples");
  button.disabled = true;
  button.textContent = "正在导入...";
  setMessage("upload-message", "正在解析课堂示例论文...");
  try {
    const data = await api("/api/documents/examples", { method: "POST" });
    await loadDocuments();
    const imported = data.documents.map((document) => document.title).join("、");
    const skipped = data.skipped.length ? `；已存在 ${data.skipped.length} 篇` : "";
    const errors = data.errors.length ? `；失败：${data.errors.join("；")}` : "";
    const summary = imported ? `已导入：${imported}` : "课堂示例已在文献库中";
    setMessage(
      "upload-message",
      `${summary}${skipped}${errors}`,
      data.errors.length ? "error" : "success"
    );
  } catch (error) {
    setMessage("upload-message", error.message, "error");
  } finally {
    button.disabled = false;
    button.textContent = "导入课堂示例";
  }
}

async function deleteDocument(id) {
  if (!confirm("确定删除这篇文献及其解析数据？")) return;
  try {
    await api(`/api/documents/${encodeURIComponent(id)}`, { method: "DELETE" });
    state.selectedDocs.delete(id);
    await loadDocuments();
    setMessage("upload-message", "文献已删除。", "success");
  } catch (error) {
    setMessage("upload-message", error.message, "error");
  }
}

async function runSummary() {
  const ids = selectedDocumentIds();
  if (!ids.length) {
    setMessage("summary-message", "请先在文献库选择文献。", "error");
    return;
  }
  setMessage("summary-message", "正在生成总结...");
  try {
    const data = await api("/api/summarize", {
      method: "POST",
      body: JSON.stringify({ document_ids: ids }),
    });
    state.summaries = data.results;
    renderSummaries();
    const failures = state.summaries.filter((result) => result.error).length;
    setMessage(
      "summary-message",
      failures ? `总结完成，其中 ${failures} 篇失败，请查看对应错误。` : "总结完成。",
      failures ? "error" : "success"
    );
  } catch (error) {
    setMessage("summary-message", error.message, "error");
  }
}

const paperTypeLabels = {
  empirical_study: "实证研究",
  method_or_system: "方法/系统/框架",
  review: "综述",
  benchmark: "评测/基准",
  conceptual: "概念/理论论文",
  other: "其他",
};

function formatSummaryValue(value, fallback = "not_found") {
  const values = Array.isArray(value) ? value : [value];
  const text = values
    .map((item) => String(item ?? "").trim())
    .filter(Boolean)
    .join("；");
  return text || fallback;
}

function formatPaperType(value) {
  const key = String(value || "").trim();
  if (!key) return "not_found";
  return paperTypeLabels[key] ? `${paperTypeLabels[key]}（${key}）` : key;
}

function renderSummaries() {
  const container = document.getElementById("summary-results");
  if (!state.summaries.length) {
    container.innerHTML = '<div class="empty">暂无结果</div>';
    return;
  }
  container.innerHTML = state.summaries.map((result, index) => {
    const mode = result.mode === "offline" ? "offline" : "model";
    const evidence = Array.isArray(result.evidence) ? result.evidence : [];
    const evidenceTotal = Number(result.evidence_total ?? evidence.length);
    const evidenceVerified = Number(
      result.evidence_verified ?? evidence.filter((item) => item.verified_in_context).length
    );
    const statusClass = result.error ? "error" : mode;
    const statusLabel = result.error ? "生成失败" : mode === "offline" ? "离线片段" : "模型输出";
    const fields = [
      ["论文类型", formatPaperType(result.paper_type)],
      ["作者", formatSummaryValue(result.authors)],
      ["年份", formatSummaryValue(result.year)],
      ["期刊/会议", formatSummaryValue(result.venue)],
      ["研究问题", formatSummaryValue(result.research_problem)],
      ["研究目标", formatSummaryValue(result.objective)],
      ["研究设计", result.study_design],
      ["数据/场景", formatSummaryValue(result.data_or_setting)],
      ["方法/路径", formatSummaryValue(result.methods_or_approach)],
      ["研究对象", result.population],
      ["样本量", result.sample_size],
      ["暴露/干预", result.exposure_or_intervention],
      ["对照", result.comparator],
      ["主要结果", formatSummaryValue(result.key_results)],
      ["主要贡献", formatSummaryValue(result.contributions)],
      ["评价指标", formatSummaryValue(result.statistical_metrics)],
      ["局限", formatSummaryValue(result.limitations)],
      ["不确定项", formatSummaryValue(result.uncertainties)],
    ];
    return `
      <article class="result-card">
        <div class="result-title">
          <h3>${escapeHtml(result.document_title || result.title || result.document_id)}</h3>
          <span class="status ${statusClass}">${statusLabel}</span>
        </div>
        ${result.error ? `<div class="message error">${escapeHtml(result.error)}</div>` : ""}
        ${result.note ? `<div class="notice">${escapeHtml(result.note)}</div>` : ""}
        ${result.error ? "" : `
          <div class="definition-grid">
            ${fields.map(([label, value]) => `<div><strong>${label}</strong>${escapeHtml(formatSummaryValue(value))}</div>`).join("")}
          </div>
        `}
        <details open><summary>证据校验（${evidenceVerified}/${evidenceTotal} 条已定位）</summary>
          <div class="table-wrap">
            <table>
              <thead><tr><th>来源</th><th>原文摘录</th><th>校验</th></tr></thead>
              <tbody>
                ${evidence.map((item) => `
                  <tr>
                    <td>${escapeHtml(item.source_ref || "未定位页码")}</td>
                    <td>${escapeHtml(item.quote || "")}<div class="small">${escapeHtml(item.note || "")}</div></td>
                    <td><span class="status ${item.verified_in_context ? "verified" : "unverified"}">${item.verified_in_context ? "已定位" : "需人工"}</span></td>
                  </tr>
                `).join("") || '<tr><td colspan="3" class="empty">无证据</td></tr>'}
              </tbody>
            </table>
          </div>
        </details>
        <label class="review-label">人工复核结论
          <input class="review-input" data-review-summary="${index}" placeholder="记录人工判断">
        </label>
      </article>
    `;
  }).join("");
}

async function runRag() {
  const question = document.getElementById("rag-question").value.trim();
  if (!question) {
    setMessage("rag-message", "请输入研究问题。", "error");
    return;
  }
  const ids = selectedDocumentIds();
  if (!ids.length) {
    setMessage("rag-message", "请先在文献库勾选问答范围。", "error");
    return;
  }
  setMessage("rag-message", "正在检索和生成...");
  try {
    const data = await api("/api/rag", {
      method: "POST",
      body: JSON.stringify({
        question,
        document_ids: ids,
        top_k: document.getElementById("rag-top-k").value,
      }),
    });
    state.ragResults.push(data);
    renderRag();
    setMessage("rag-message", "问答完成。", "success");
  } catch (error) {
    setMessage("rag-message", error.message, "error");
  }
}

function renderRag() {
  const container = document.getElementById("rag-result");
  if (!state.ragResults.length) {
    container.innerHTML = '<div class="empty">暂无结果</div>';
    return;
  }
  container.innerHTML = state.ragResults.map((result, index) => {
    const judgment = String(result.judgment || "unclear").replace(/[^a-z_]/gi, "");
    return `
      <article class="result-card">
        <div class="result-title">
          <h3>${escapeHtml(result.question)}</h3>
          <span class="status ${escapeHtml(judgment)}">${escapeHtml(result.judgment || "unclear")}</span>
        </div>
        <p>${escapeHtml(result.answer)}</p>
        ${result.uncertainty ? `<div class="notice warning">${escapeHtml(result.uncertainty)}</div>` : ""}
        <div class="table-wrap">
          <table>
            <thead><tr><th>来源</th><th>原文摘录</th><th>回查</th></tr></thead>
            <tbody>
              ${(result.evidence || []).map((item) => `
                <tr>
                  <td>${escapeHtml(item.source_ref || "")}</td>
                  <td>${escapeHtml(item.quote || "")}</td>
                  <td><span class="status ${item.verified_in_context ? "verified" : "unverified"}">${item.verified_in_context ? "已回查" : "需人工"}</span></td>
                </tr>
              `).join("") || '<tr><td colspan="3" class="empty">无证据</td></tr>'}
            </tbody>
          </table>
        </div>
        <details><summary>检索到的文本块</summary>
          ${(result.retrieved || []).map((item) => `
            <blockquote><strong>${escapeHtml(item.source_ref)} · score ${item.score}</strong>${escapeHtml(item.snippet)}</blockquote>
          `).join("")}
        </details>
        <label class="review-label">人工复核结论
          <input class="review-input" data-review-rag="${index}" placeholder="记录人工判断">
        </label>
      </article>
    `;
  }).join("");
}

async function runScreening() {
  const rules = {
    population: document.getElementById("rule-population").value.trim(),
    intervention: document.getElementById("rule-intervention").value.trim(),
    comparator: document.getElementById("rule-comparator").value.trim(),
    outcome: document.getElementById("rule-outcome").value.trim(),
    study_design: document.getElementById("rule-study-design").value.trim(),
    time_range: document.getElementById("rule-time-range").value.trim(),
  };
  const csvText = document.getElementById("screening-csv").value.trim();
  if (!csvText) {
    setMessage("screening-message", "请粘贴CSV记录。", "error");
    return;
  }
  setMessage("screening-message", "正在预筛选...");
  try {
    const data = await api("/api/screen", {
      method: "POST",
      body: JSON.stringify({
        rules,
        csv_text: csvText,
        document_ids: selectedDocumentIds(),
      }),
    });
    state.screeningResults = data.results;
    state.screeningRules = data.rules || rules;
    renderScreening();
    setMessage("screening-message", "预筛选完成。", "success");
  } catch (error) {
    setMessage("screening-message", error.message, "error");
  }
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  const source = text.replace(/^\uFEFF/, "");

  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (quoted) {
      if (char === '"') {
        if (source[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"') {
      quoted = true;
    } else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (char !== "\r") {
      field += char;
    }
  }
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter(item => item.length > 1 || item[0] !== "");
}

function normalizeKey(key) {
  return String(key || "").trim().toLowerCase().replace(/[\s_-]+/g, "");
}

function pickField(row, aliases) {
  for (const alias of aliases) {
    const value = row[alias];
    if (value !== undefined && String(value).trim() !== "") {
      return String(value).trim();
    }
  }
  return "";
}

function csvEscape(value) {
  const text = String(value ?? "");
  if (/[",\n\r]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

function convertScreeningCsv(text) {
  const rows = parseCsv(text);
  if (rows.length < 2) {
    throw new Error("CSV中没有数据行。");
  }
  const headers = rows[0].map(normalizeKey);
  const aliases = {
    record_id: ["record_id", "id", "key", "number"],
    title: ["title", "name", "shorttitle"],
    abstract: ["abstract", "abstractnote", "summary", "notes"],
    study_design: ["study_design", "studydesign", "itemtype", "type", "publicationtype"],
    year: ["year", "publicationyear", "date", "pubyear"],
  };

  const outputRows = rows.slice(1).map((row, index) => {
    const record = {};
    headers.forEach((header, position) => {
      record[header] = row[position] ?? "";
    });
    return {
      record_id: pickField(record, aliases.record_id) || `R${String(index + 1).padStart(3, "0")}`,
      title: pickField(record, aliases.title),
      abstract: pickField(record, aliases.abstract),
      study_design: pickField(record, aliases.study_design),
      year: pickField(record, aliases.year),
    };
  });

  const missingTitles = outputRows.filter(row => !row.title).length;
  const missingAbstracts = outputRows.filter(row => !row.abstract).length;
  const header = "record_id,title,abstract,study_design,year";
  const body = outputRows.map(row => [
    row.record_id,
    row.title,
    row.abstract,
    row.study_design,
    row.year,
  ].map(csvEscape).join(","));
  return {
    csvText: [header, ...body].join("\n"),
    total: outputRows.length,
    missingTitles,
    missingAbstracts,
  };
}

async function loadScreeningFile(event) {
  const file = event.target.files && event.target.files[0];
  if (!file) return;
  try {
    const text = await file.text();
    const converted = convertScreeningCsv(text);
    document.getElementById("screening-csv").value = converted.csvText;
    const missing = [];
    if (converted.missingTitles > 0) missing.push(`${converted.missingTitles} 条缺标题`);
    if (converted.missingAbstracts > 0) missing.push(`${converted.missingAbstracts} 条缺摘要`);
    const suffix = missing.length ? `；${missing.join("，")}。` : "。";
    setMessage("screening-message", `已导入 ${converted.total} 条记录${suffix}`, "success");
  } catch (error) {
    setMessage("screening-message", error.message, "error");
  } finally {
    event.target.value = "";
  }
}

function fillScreeningSample() {
  const sample = [
    "record_id,title,abstract,study_design,year",
    'S001,Remote monitoring study,"A randomized trial of adults using remote monitoring compared with usual care; outcome was adherence.",RCT,2023',
    'S002,Animal experiment,"Laboratory study of a monitoring device in animals; no human participants.",Animal study,2020',
    'S003,Guideline summary,"Summary of recommendations; no primary participant outcome data.",Guideline,2024',
  ].join("\n");
  document.getElementById("screening-csv").value = sample;
  document.getElementById("rule-population").value = "近五年公开实证研究或目标数据集";
  document.getElementById("rule-intervention").value = "AI辅助初筛或远程管理";
  document.getElementById("rule-comparator").value = "人工筛选或传统流程";
  document.getElementById("rule-outcome").value = "纳入一致性、漏检率或主要结果";
  document.getElementById("rule-study-design").value = "实证研究、RCT、队列或系统综述";
  document.getElementById("rule-time-range").value = "2020-2026";
  setMessage("screening-message", "已填入课堂示例。", "success");
}

function renderScreening() {
  const tbody = document.getElementById("screening-table");
  if (!state.screeningResults.length) {
    tbody.innerHTML = '<tr><td colspan="6" class="empty" data-label="">暂无结果</td></tr>';
    return;
  }
  tbody.innerHTML = state.screeningResults.map((result, index) => `
    <tr>
      <td data-label="记录"><strong>${escapeHtml(result.record_id || "")}</strong><div>${escapeHtml(result.title || "")}</div></td>
      <td data-label="AI初筛"><span class="status ${escapeHtml(result.decision || "unclear")}">${escapeHtml(result.decision || "unclear")}</span></td>
      <td data-label="原因">${escapeHtml((result.reasons || []).join("；"))}</td>
      <td data-label="缺失">${escapeHtml((result.missing_fields || []).join("；"))}</td>
      <td data-label="置信度">${escapeHtml(result.confidence || "")}</td>
      <td data-label="复核"><input class="review-input" data-review-screening="${index}" placeholder="人工最终判断"></td>
    </tr>
  `).join("");
}

function collectReviewValue(selector, index) {
  const input = document.querySelector(`[data-review-${selector}="${index}"]`);
  return input ? input.value.trim() : "";
}

async function exportRecords(name, rows) {
  if (!rows.length) {
    setMessage("export-message", "没有可导出的记录。", "error");
    return;
  }
  try {
    const data = await api("/api/export", {
      method: "POST",
      body: JSON.stringify({ name, rows }),
    });
    const links = document.getElementById("export-links");
    const link = document.createElement("a");
    link.className = "download-link";
    link.href = data.url;
    link.textContent = data.filename;
    link.download = data.filename;
    links.prepend(link);
    setMessage("export-message", "CSV已生成。", "success");
  } catch (error) {
    setMessage("export-message", error.message, "error");
  }
}

function exportSummary() {
  const rows = state.summaries.map((result, index) => ({
    document_id: result.document_id,
    title: result.document_title || result.title || "",
    paper_type: result.paper_type || "",
    authors: formatSummaryValue(result.authors, ""),
    year: formatSummaryValue(result.year, ""),
    venue: formatSummaryValue(result.venue, ""),
    research_problem: formatSummaryValue(result.research_problem, ""),
    objective: formatSummaryValue(result.objective, ""),
    study_design: result.study_design || "",
    data_or_setting: formatSummaryValue(result.data_or_setting, ""),
    methods_or_approach: formatSummaryValue(result.methods_or_approach, ""),
    population: result.population || "",
    sample_size: result.sample_size || "",
    intervention: result.exposure_or_intervention || "",
    comparator: result.comparator || "",
    outcomes: formatSummaryValue(result.outcomes, ""),
    key_results: formatSummaryValue(result.key_results, ""),
    contributions: formatSummaryValue(result.contributions, ""),
    statistical_metrics: formatSummaryValue(result.statistical_metrics, ""),
    limitations: formatSummaryValue(result.limitations, ""),
    uncertainties: formatSummaryValue(result.uncertainties, ""),
    evidence_grade: formatSummaryValue(result.evidence_grade, ""),
    evidence: JSON.stringify(result.evidence || []),
    evidence_total: result.evidence_total ?? (result.evidence || []).length,
    evidence_verified: result.evidence_verified ?? 0,
    mode: result.mode || "",
    note: result.note || "",
    error: result.error || "",
    ai_need_review: result.need_human_review ?? true,
    human_review: collectReviewValue("summary", index),
  }));
  exportRecords("论文总结核查表", rows);
}

function exportRag() {
  const rows = state.ragResults.map((result, index) => ({
    question: result.question,
    ai_answer: result.answer,
    judgment: result.judgment,
    evidence: JSON.stringify(result.evidence || []),
    uncertainty: result.uncertainty || "",
    need_human_review: result.need_human_review ?? true,
    human_review: collectReviewValue("rag", index),
  }));
  if (rows.some((row) => !row.human_review)) {
    setMessage("export-message", "请先填写每条证据问答的人工复核结论。", "error");
    return;
  }
  exportRecords("证据问答核查表", rows);
}

function exportScreening() {
  const rules = state.screeningRules || {};
  const rows = state.screeningResults.map((result, index) => {
    const humanReview = collectReviewValue("screening", index);
    return {
      screening_rule_population: rules.population || "",
      screening_rule_intervention: rules.intervention || "",
      screening_rule_comparator: rules.comparator || "",
      screening_rule_outcome: rules.outcome || "",
      screening_rule_study_design: rules.study_design || "",
      screening_rule_time_range: rules.time_range || "",
      record_id: result.record_id,
      title: result.title,
      ai_decision: result.decision,
      reasons: (result.reasons || []).join("；"),
      missing_fields: (result.missing_fields || []).join("；"),
      confidence: result.confidence,
      evidence: JSON.stringify(result.evidence || []),
      need_human_review: result.need_human_review ?? true,
      human_review: humanReview,
    };
  });
  if (rows.some((row) => !row.human_review)) {
    setMessage("export-message", "请先填写每条预筛选记录的人工复核结论。", "error");
    return;
  }
  exportRecords("预筛选复核记录", rows);
}

document.querySelectorAll(".tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((item) => {
      item.classList.toggle("active", item === tab);
      item.setAttribute("aria-selected", item === tab ? "true" : "false");
    });
    document.querySelectorAll(".panel").forEach((panel) => {
      panel.classList.toggle("active", panel.id === tab.dataset.tab);
    });
    if (tab.dataset.tab === "summary") renderSummarySelection();
    if (tab.dataset.tab === "rag") renderRagSelection();
    if (tab.dataset.tab === "model") loadModelSettings();
  });
});

document.getElementById("upload-files").addEventListener("change", uploadFiles);
document
  .getElementById("import-classroom-examples")
  .addEventListener("click", importClassroomExamples);
document.getElementById("refresh-documents").addEventListener("click", loadDocuments);
document.getElementById("document-table").addEventListener("change", (event) => {
  if (event.target.matches('[data-doc]')) {
    const id = event.target.dataset.doc;
    if (event.target.checked) state.selectedDocs.add(id);
    else state.selectedDocs.delete(id);
    renderSummarySelection();
    renderRagSelection();
  }
});
document.getElementById("document-table").addEventListener("click", (event) => {
  const button = event.target.closest("[data-delete]");
  if (button) deleteDocument(button.dataset.delete);
});
document.getElementById("run-summary").addEventListener("click", runSummary);
document.getElementById("run-rag").addEventListener("click", runRag);
document.getElementById("run-screening").addEventListener("click", runScreening);
document.getElementById("screening-file").addEventListener("change", loadScreeningFile);
document.getElementById("load-screening-sample").addEventListener("click", fillScreeningSample);
document.getElementById("export-summary").addEventListener("click", exportSummary);
document.getElementById("export-rag").addEventListener("click", exportRag);
document.getElementById("export-screening").addEventListener("click", exportScreening);
document.getElementById("model-settings-form").addEventListener("submit", saveModelSettings);
document.getElementById("model-preset-select").addEventListener("change", syncAdminModelSaveButton);
document.getElementById("personal-model-form").addEventListener("submit", submitPersonalModel);
document.getElementById("cancel-personal-model-edit").addEventListener("click", () => {
  resetPersonalModelForm();
  setMessage("model-message", "");
});
document.getElementById("personal-model-list").addEventListener("click", handlePersonalModelListClick);

loadSession();
loadDocuments();
loadModelSettings();
