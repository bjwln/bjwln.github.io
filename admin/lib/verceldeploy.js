'use strict';
const settings = require('./settings');

// Vercel 历史部署清理。
// Hobby 版 Deployment Storage 限额 10GB,超限后 Vercel 自动删除较老的未保护部署
// (production/回滚目标受保护)。这里调 API 删除最旧的部署,只保留最近 N 个;
// production 部署照删不误——Vercel 会继续由保留集中的最新 production 提供服务。
// 注意:Vercel 按 GB-months 计量,删除后控制台的用量数字要 24h+ 才回落。

const API = 'https://api.vercel.com';
const { exec } = require('child_process');

function sh(cmd) {
  return new Promise(resolve => exec(cmd, { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024, windowsHide: true }, (err, stdout) => resolve({ err, stdout: stdout || '' })));
}

async function vFetch(url, token, options = {}) {
  const proxy = process.env.VERCEL_PROXY || (await settings.load()).vercelProxy || '';
  if (proxy) {
    // api.vercel.com 在部分网络直连超时,走本机代理(curl)重试
    const args = [`curl -s -m 90 -x ${proxy}`, `-X ${options.method || 'GET'}`, `-H "Authorization: Bearer ${token}"`, `"${url}"`, '-w "\\n%{http_code}"'];
    const { stdout } = await sh(args.join(' '));
    const idx = stdout.lastIndexOf('\n');
    const code = Number(stdout.slice(idx + 1).trim()) || 0;
    let data = {};
    try { data = JSON.parse(stdout.slice(0, idx)); } catch { /* 非 JSON 响应 */ }
    if (code < 200 || code >= 300) {
      const msg = data.error && data.error.message ? data.error.message : ('HTTP ' + code);
      const e = new Error('Vercel API: ' + msg);
      e.status = code === 401 || code === 403 ? 400 : 502;
      throw e;
    }
    return data;
  }
  const res = await fetch(url, {
    method: options.method || 'GET',
    headers: { Authorization: 'Bearer ' + token },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data.error && data.error.message ? data.error.message : ('HTTP ' + res.status);
    const e = new Error('Vercel API: ' + msg);
    e.status = res.status === 403 || res.status === 401 ? 400 : 502;
    throw e;
  }
  return data;
}

async function resolveTeamId(token, teamSlug) {
  const data = await vFetch(`${API}/v2/teams?limit=100`, token);
  const teams = data.teams || [];
  if (!teams.length) return null; // 个人帐户,无需 teamId
  const hit = teams.find(t => t.slug === teamSlug) ||
    teams.find(t => String(t.name || '').toLowerCase().includes(String(teamSlug || '').toLowerCase())) ||
    (teams.length === 1 ? teams[0] : null);
  if (!hit) {
    const e = new Error('找不到团队「' + teamSlug + '」,Token 可访问的团队: ' + teams.map(t => t.slug).join(', '));
    e.status = 400; throw e;
  }
  return hit.id;
}

async function listDeployments(token, teamId) {
  const out = [];
  let until = null;
  for (let i = 0; i < 50; i++) {
    const q = new URLSearchParams({ limit: '100', ...(teamId ? { teamId } : {}), ...(until ? { until } : {}) });
    const data = await vFetch(`${API}/v6/deployments?${q}`, token);
    const list = data.deployments || [];
    out.push(...list);
    const next = data.pagination && data.pagination.next;
    if (!next) break;
    until = next; // pagination.next 是上一页最旧一条的 created 时间戳
  }
  out.sort((a, b) => (b.created || 0) - (a.created || 0));
  return out;
}

async function cleanup({ keep } = {}) {
  const s = await settings.load();
  const token = process.env.VERCEL_TOKEN || s.vercelToken;
  const teamSlug = process.env.VERCEL_TEAM || s.vercelTeam || 'bjwlns-projects';
  const keepN = Math.max(1, Number(keep) || Number(s.vercelKeep) || 5);
  if (!token) { const e = new Error('未配置 Vercel Access Token,请到「设置」页填写(vercel.com → Settings → Tokens)'); e.status = 400; throw e; }

  const teamId = await resolveTeamId(token, teamSlug);
  const deployments = await listDeployments(token, teamId);
  if (!deployments.length) return { ok: true, team: teamSlug, total: 0, deleted: 0, kept: 0, failed: [], keptList: [] };

  const targets = deployments.slice(keepN);
  const q = teamId ? '?teamId=' + teamId : '';
  let deleted = 0;
  const failed = [];
  for (const d of targets) {
    try {
      await vFetch(`${API}/v13/deployments/${d.uid}${q}`, token, { method: 'DELETE' });
      deleted++;
    } catch (e) {
      // production 中正在服务的部署若被 Vercel 保护会删除失败,记入 failed 并继续
      failed.push(`${String(d.uid || '').slice(0, 8)}: ${e.message}`);
    }
  }
  return {
    ok: true,
    team: teamSlug,
    total: deployments.length,
    deleted,
    kept: deployments.length - deleted,
    failed,
    keptList: deployments.slice(0, keepN).map(d =>
      `${new Date(Number(d.created)).toISOString().slice(0, 10)} ${d.target || 'preview'} ${d.project || ''}`),
  };
}

module.exports = { cleanup, listDeployments, resolveTeamId };
