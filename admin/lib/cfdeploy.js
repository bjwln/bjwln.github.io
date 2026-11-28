'use strict';
const settings = require('./settings');

// Cloudflare Pages 历史部署清理。
// 免费版 Deployment Storage 共 10GB,每次部署都完整保存一份构建产物(本站约 123MB,
// 约 81 次部署占满),超限后 Cloudflare 自动删除最老的部署——线上正式站不受影响,
// 但会丢历史版本。这里调 API 主动删除最旧的部署,只保留最近 N 个。

const API = 'https://api.cloudflare.com/client/v4';

async function cfFetch(url, token, options = {}) {
  const res = await fetch(url, {
    method: options.method || 'GET',
    headers: { Authorization: 'Bearer ' + token, ...(options.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.success === false) {
    const msg = (Array.isArray(data.errors) && data.errors[0] && data.errors[0].message) || ('HTTP ' + res.status);
    const e = new Error('Cloudflare API: ' + msg);
    e.status = res.status === 403 || res.status === 400 ? 400 : 502;
    throw e;
  }
  return data.result;
}

// 翻页拉取全部部署,按创建时间从新到旧
async function listDeployments(token, accountId, project) {
  const out = [];
  for (let page = 1; page <= 40; page++) {
    const result = await cfFetch(`${API}/accounts/${accountId}/pages/projects/${encodeURIComponent(project)}/deployments?page=${page}&per_page=25`, token);
    if (!Array.isArray(result) || !result.length) break;
    out.push(...result);
    if (result.length < 25) break;
  }
  out.sort((a, b) => String(b.created_on || '').localeCompare(String(a.created_on || '')));
  return out;
}

async function cleanup({ keep } = {}) {
  const s = await settings.load();
  const token = process.env.CF_API_TOKEN || s.cfApiToken;
  const accountId = process.env.CF_ACCOUNT_ID || s.cfAccountId;
  const project = process.env.CF_PAGES_PROJECT || s.cfPagesProject || 'tysweb';
  const keepN = Math.max(1, Number(keep) || Number(s.cfDeployKeep) || 5);
  if (!token) { const e = new Error('未配置 Cloudflare API Token,请到「设置」页填写(需 Cloudflare Pages 编辑权限)'); e.status = 400; throw e; }
  if (!accountId) { const e = new Error('未配置 Account ID,请到「设置」页填写(Cloudflare 控制台账户首页右侧可查)'); e.status = 400; throw e; }

  const deployments = await listDeployments(token, accountId, project);
  if (!deployments.length) return { ok: true, project, total: 0, deleted: 0, kept: 0, failed: [], keptList: [] };

  const targets = deployments.slice(keepN);
  let deleted = 0;
  const failed = [];
  for (const d of targets) {
    const url = `${API}/accounts/${accountId}/pages/projects/${encodeURIComponent(project)}/deployments/${d.id}`;
    try {
      await cfFetch(url, token, { method: 'DELETE' });
      deleted++;
    } catch (e) {
      // 被域名别名引用过的旧部署需要 force 才能删;当前正在服务的最新 production
      // 永远在保留集(keepN 之内),不会进入 targets,所以这里的 force 是安全的
      if (/aliased/i.test(e.message)) {
        try {
          await cfFetch(url + '?force=true', token, { method: 'DELETE' });
          deleted++;
          continue;
        } catch (e2) {
          failed.push(`${String(d.id || '').slice(0, 8)}: ${e2.message}`);
          continue;
        }
      }
      failed.push(`${String(d.id || '').slice(0, 8)}: ${e.message}`);
    }
  }
  return {
    ok: true,
    project,
    total: deployments.length,
    deleted,
    kept: deployments.length - deleted,
    failed,
    keptList: deployments.slice(0, keepN).map(d => `${String(d.created_on || '').slice(0, 10)} ${d.environment || ''}`),
  };
}

module.exports = { cleanup, listDeployments };
