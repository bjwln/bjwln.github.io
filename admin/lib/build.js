'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { exec, execFile } = require('child_process');
const U = require('./util');

// 构建与发布:
// - 预览:后台起 hexo server(Windows 下用 taskkill /T 杀整棵进程树)
// - 构建:hexo clean && hexo generate(本地验证用,部署实际由 CI 完成)
// - 发布:git add → commit(无改动跳过)→ push,替代 publish-blog.bat
// 任务串行执行:同一时间只允许一个构建/发布任务,日志存 ring buffer 供前端轮询

const MAX_LOG = 500;

// Publish only blog-owned paths; standalone projects and local scratch files stay out.
const BLOG_PATHS = [
  'source', 'themes', 'functions', 'scripts', 'scaffolds', 'docs',
  'admin', 'count-worker', 'images', 'img', 'data', 'archives',
  'categories', '2026', '.github',
  '_config.yml', '_config.butterfly.yml', '_config.landscape.yml', '_admin-config.yml',
  '.nojekyll', 'package.json', 'package-lock.json', 'wrangler.toml',
  '.gitignore', 'publish-blog.bat',
];

const state = {
  task: null,           // { name, status: running|ok|error, startedAt, endedAt }
  logs: [],             // 构建任务日志
  preview: { proc: null, port: null, startedAt: null, logs: [] },
};

function pushLog(lines) {
  for (const l of String(lines).split(/\r?\n/)) {
    if (l.trim()) {
      state.logs.push(l);
      if (state.logs.length > MAX_LOG) state.logs.splice(0, state.logs.length - MAX_LOG);
    }
  }
}

function sh(cmd, opts = {}) {
  return new Promise((resolve, reject) => {
    exec(cmd, { cwd: U.ROOT, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024, windowsHide: true, ...opts }, (err, stdout, stderr) => {
      resolve({ err, stdout: stdout || '', stderr: stderr || '' });
    });
  });
}

function git(cwd, args, env = {}) {
  return new Promise(resolve => {
    execFile('git', args, {
      cwd, env: { ...process.env, ...env }, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024, windowsHide: true,
    }, (err, stdout, stderr) => {
      resolve({ err, stdout: stdout || '', stderr: stderr || '' });
    });
  });
}

function gitError(command, result) {
  const detail = (result.stderr || result.stdout || result.err?.message || '').trim();
  return new Error(`${command} 失败${result.err ? `(退出码 ${result.err.code})` : ''}${detail ? `: ${detail}` : ''}`);
}

async function commitBlogChanges(message, log = () => {}, cwd = U.ROOT) {
  // Keep every managed path in the pathspec, including directories deleted from disk.
  const paths = [...BLOG_PATHS];
  if (!paths.length) throw new Error('仓库中找不到可提交的博客路径');

  // Never include a path that already has staged content, even if it was modified again afterwards.
  let r = await git(cwd, ['diff', '--cached', '--name-only', '-z', 'HEAD']);
  if (r.err) throw gitError('git diff --cached', r);
  const alreadyStaged = new Set(r.stdout.split('\0').filter(Boolean));

  r = await git(cwd, ['diff', '--ignore-space-at-eol', '--name-only', '-z', '--', ...paths]);
  if (r.err) throw gitError('git diff', r);
  const changed = r.stdout.split('\0').filter(Boolean).filter(p => !alreadyStaged.has(p));

  r = await git(cwd, ['ls-files', '--others', '--exclude-standard', '-z', '--', ...paths]);
  if (r.err) throw gitError('git ls-files --others', r);
  const untracked = r.stdout.split('\0').filter(Boolean).filter(p => !alreadyStaged.has(p));
  const files = [...new Set([...changed, ...untracked])];

  if (!files.length) {
    if (alreadyStaged.size) log(`(检测到 ${alreadyStaged.size} 个已暂存文件,为保留暂存区内容而跳过提交)`);
    else log('(没有博客相关改动,跳过提交)');
    return { committed: false, files, paths, skippedStaged: [...alreadyStaged] };
  }

  // Build this commit from HEAD in an isolated index, so unrelated staged files cannot leak into it.
  const indexDir = fs.mkdtempSync(path.join(os.tmpdir(), 'blog-publish-index-'));
  const indexEnv = { GIT_INDEX_FILE: path.join(indexDir, 'index') };
  try {
    r = await git(cwd, ['read-tree', 'HEAD'], indexEnv);
    if (r.err) throw gitError('git read-tree', r);

    r = await git(cwd, ['add', '-A', '--', ...files], indexEnv);
    if (r.err) throw gitError('git add', r);

    r = await git(cwd, ['diff', '--cached', '--ignore-space-at-eol', '--quiet', 'HEAD', '--', ...files], indexEnv);
    if (!r.err) {
      log('(没有博客相关改动,跳过提交)');
      return { committed: false, files, paths, skippedStaged: [...alreadyStaged] };
    }
    if (r.err.code !== 1) throw gitError('git diff --cached --quiet', r);

    r = await git(cwd, ['commit', '-m', message], indexEnv);
    if (r.err) throw gitError('git commit', r);

    // Refresh only the committed paths. Pre-existing staged files outside this set remain untouched.
    r = await git(cwd, ['reset', '--quiet', 'HEAD', '--', ...files]);
    if (r.err) throw gitError('git reset', r);

    if (r.stdout.trim()) log(r.stdout.trim());
    log(`✔ 已提交博客相关改动(${files.length} 个文件)`);
    if (alreadyStaged.size) log(`(保留 ${alreadyStaged.size} 个原有暂存文件,未包含在本次提交)`);
    return { committed: true, files, paths, skippedStaged: [...alreadyStaged] };
  } finally {
    fs.rmSync(indexDir, { recursive: true, force: true });
  }
}

async function runTask(name, steps) {
  if (state.task && state.task.status === 'running') { const e = new Error('已有任务在运行中: ' + state.task.name); e.status = 409; throw e; }
  state.task = { name, status: 'running', startedAt: Date.now(), endedAt: null };
  pushLog(`\n===== [${U.fmtDate()}] ${name} =====`);
  (async () => {
    try {
      for (const step of steps) {
        // JS 步骤:fn 为异步函数,log 用于往任务日志追加内容
        if (step.fn) {
          pushLog(`$ ${step.label || '(js step)'}`);
          await step.fn(pushLog);
          continue;
        }
        pushLog(`$ ${step.cmd}`);
        const { err, stdout, stderr } = await sh(step.cmd);
        if (stdout.trim()) pushLog(stdout.trim());
        if (stderr.trim() && !step.allowStderr) pushLog('[stderr] ' + stderr.trim());
        if (err) {
          if (step.ignoreExitCode) { pushLog(`(退出码 ${err.code},已忽略)`); continue; }
          throw new Error(`「${step.cmd}」失败,退出码 ${err.code}`);
        }
      }
      state.task.status = 'ok';
      pushLog(`✔ ${name} 完成`);
    } catch (e) {
      state.task.status = 'error';
      pushLog(`✘ ${name} 失败: ${e.message}`);
    } finally {
      state.task.endedAt = Date.now();
    }
  })();
  return { started: true, task: state.task };
}

function generate() {
  return runTask('本地构建', [
    { cmd: 'npx hexo clean' },
    { cmd: 'npx hexo generate' },
  ]);
}

async function publish(message) {
  const msg = String(message || 'update').replace(/"/g, "'");
  return runTask('发布(git push)', [
    { label: '提交博客相关改动', fn: log => commitBlogChanges(msg, log) },
    { cmd: 'git push' },
    // push 后 CI 会新建部署;先删最旧的,把 Deployment Storage 总量压在保留数内。
    // 未配置 Token 或清理失败都只记日志,不影响发布结果。
    { label: '清理 Cloudflare 历史部署', fn: async log => {
        const cfdeploy = require('./cfdeploy');
        try {
          const r = await cfdeploy.cleanup({});
          log(`✔ 已删除 ${r.deleted} 个历史部署,现存 ${r.kept} 个(保留最近 ${r.keptList.length} 个)`);
          if (r.failed.length) log('⚠ 未能删除: ' + r.failed.join('; '));
        } catch (e) {
          log(`(跳过清理: ${e.message})`);
        }
      } },
    { label: '清理 Vercel 历史部署', fn: async log => {
        const verceldeploy = require('./verceldeploy');
        try {
          const r = await verceldeploy.cleanup({});
          log(`✔ 已删除 ${r.deleted} 个历史部署,现存 ${r.kept} 个(保留最近 ${r.keptList.length} 个;用量数字 24h 后才回落)`);
          if (r.failed.length) log('⚠ 未能删除: ' + r.failed.join('; '));
        } catch (e) {
          log(`(跳过清理: ${e.message})`);
        }
      } },
  ]);
}

function previewStatus() {
  const p = state.preview;
  return {
    previewRunning: !!p.proc,
    previewPort: p.port,
    startedAt: p.startedAt,
    previewLogs: p.logs.slice(-100),
    task: state.task,
    logs: state.logs.slice(-200),
  };
}

function previewStart(port) {
  if (state.preview.proc) { const e = new Error('预览已在运行中(端口 ' + state.preview.port + ')'); e.status = 409; throw e; }
  const p = Number(port) || 4000;
  state.preview.logs = [];
  const log = l => { state.preview.logs.push(l); if (state.preview.logs.length > MAX_LOG) state.preview.logs.splice(0, state.preview.logs.length - MAX_LOG); };
  const proc = exec(`npx hexo server -p ${p}`, { cwd: U.ROOT, windowsHide: true, encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 });
  proc.stdout.on('data', d => log(d.toString().trim()));
  proc.stderr.on('data', d => log('[stderr] ' + d.toString().trim()));
  proc.on('exit', code => { log(`hexo server 已退出(退出码 ${code})`); state.preview.proc = null; state.preview.port = null; });
  state.preview.proc = proc;
  state.preview.port = p;
  state.preview.startedAt = U.fmtDate();
  return { running: true, port: p };
}

async function previewStop() {
  const p = state.preview;
  if (!p.proc) return { running: false };
  const pid = p.proc.pid;
  p.proc = null; p.port = null;
  if (process.platform === 'win32') {
    await sh(`taskkill /PID ${pid} /T /F`);
  } else {
    try { process.kill(-pid); } catch { try { p.kill(); } catch {} }
  }
  return { running: false };
}

function status() {
  return {
    task: state.task,
    logs: state.logs.slice(-200),
    previewRunning: !!state.preview.proc,
    previewPort: state.preview.port,
  };
}

module.exports = {
  BLOG_PATHS, commitBlogChanges,
  generate, publish, previewStart, previewStop, previewStatus, status,
};
