'use strict';
const fs = require('fs/promises');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');
const build = require('../lib/build');

const exec = promisify(execFile);
let failed = 0;

function check(name, cond, extra) {
  if (cond) console.log('  ok', name);
  else { failed++; console.log('  FAIL', name, extra === undefined ? '' : JSON.stringify(extra).slice(0, 300)); }
}

async function git(cwd, ...args) {
  const r = await exec('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  return r.stdout.trim();
}

async function main() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'blog-build-test-'));
  try {
    await git(dir, 'init');
    await git(dir, 'config', 'user.name', 'Admin Build Test');
    await git(dir, 'config', 'user.email', 'admin-build-test@example.invalid');

    await fs.mkdir(path.join(dir, 'source'), { recursive: true });
    await fs.mkdir(path.join(dir, 'paper-app'), { recursive: true });
    await fs.writeFile(path.join(dir, 'source', 'a.md'), 'initial\n');
    await fs.writeFile(path.join(dir, 'source', 'eol.md'), 'same content\n');
    await fs.writeFile(path.join(dir, 'paper-app', 'a.txt'), 'initial\n');
    await git(dir, 'add', '.');
    await git(dir, 'commit', '-m', 'initial');

    check('paper-app not in publish whitelist', !build.BLOG_PATHS.includes('paper-app'));
    check('admin config is in publish whitelist', build.BLOG_PATHS.includes('_admin-config.yml'));

    await fs.writeFile(path.join(dir, 'source', 'eol.md'), 'same content\r\n');

    await fs.writeFile(path.join(dir, 'source', 'a.md'), 'blog change\n');
    await fs.writeFile(path.join(dir, 'paper-app', 'a.txt'), 'standalone change\n');
    const statusBefore = await git(dir, 'status', '--porcelain');
    check('line-ending-only change is detected by status', statusBefore.includes('paper-app/a.txt'), statusBefore);
    const first = await build.commitBlogChanges('blog only', () => {}, dir);
    const changed = await git(dir, 'show', '--name-only', '--format=', 'HEAD');
    check('blog-only commit succeeds', first.committed === true, first);
    check('only source/a.md is committed', changed === 'source/a.md', changed);
    const status = await git(dir, 'status', '--porcelain');
    check('paper-app change remains uncommitted', status.includes('paper-app/a.txt'), status);

    const before = await git(dir, 'rev-list', '--count', 'HEAD');
    const second = await build.commitBlogChanges('no blog change', () => {}, dir);
    const after = await git(dir, 'rev-list', '--count', 'HEAD');
    check('no blog change skips commit', second.committed === false && before === after, { second, before, after });
    const eolStatus = await git(dir, 'status', '--porcelain');
    check('line-ending-only file remains unstaged', eolStatus.includes('source/eol.md'), eolStatus);

    // Pre-existing staged files must survive a publish and stay out of its commit.
    await fs.writeFile(path.join(dir, 'source', 'staged.md'), 'staged by user\n');
    await fs.writeFile(path.join(dir, 'paper-app', 'staged.txt'), 'staged outside blog paths\n');
    await git(dir, 'add', 'source/staged.md', 'paper-app/staged.txt');
    await fs.writeFile(path.join(dir, 'source', 'publish-now.md'), 'publish this\n');
    const isolated = await build.commitBlogChanges('isolated publish', () => {}, dir);
    const isolatedChanged = await git(dir, 'show', '--name-only', '--format=', 'HEAD');
    const isolatedStatus = await git(dir, 'status', '--porcelain');
    check('staged files are not included in publish commit', isolated.committed && isolatedChanged === 'source/publish-now.md' && isolated.skippedStaged.length === 2, { isolated, isolatedChanged });
    check('staged blog file remains staged', isolatedStatus.includes('A  source/staged.md'), isolatedStatus);
    check('staged non-blog file remains staged', isolatedStatus.includes('A  paper-app/staged.txt'), isolatedStatus);

    await fs.writeFile(path.join(dir, '_config.yml'), 'site: test\n');
    await git(dir, 'add', '_config.yml');
    await git(dir, 'commit', '-m', 'add top-level config');
    await fs.rm(path.join(dir, '_config.yml'));
    const deletion = await build.commitBlogChanges('delete config', () => {}, dir);
    const deleted = await git(dir, 'show', '--name-status', '--format=', 'HEAD');
    check('top-level blog file deletion is published', deletion.committed && deleted === 'D\t_config.yml', { deletion, deleted });

    await fs.mkdir(path.join(dir, 'source', 'whole-dir'), { recursive: true });
    await fs.writeFile(path.join(dir, 'source', 'whole-dir', 'gone.md'), 'remove this directory\n');
    await git(dir, 'add', 'source/whole-dir/gone.md');
    await git(dir, 'commit', '-m', 'add managed directory');
    await fs.rm(path.join(dir, 'source', 'whole-dir'), { recursive: true });
    const dirDeletion = await build.commitBlogChanges('delete managed directory', () => {}, dir);
    const dirDeleted = await git(dir, 'show', '--name-status', '--format=', 'HEAD');
    check('whole managed directory deletion is published', dirDeletion.committed && dirDeleted === 'D\tsource/whole-dir/gone.md', { dirDeletion, dirDeleted });

    await fs.mkdir(path.join(dir, '.git', 'hooks'), { recursive: true });
    await fs.writeFile(path.join(dir, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\nexit 1\n');
    await fs.chmod(path.join(dir, '.git', 'hooks', 'pre-commit'), 0o755);
    await fs.writeFile(path.join(dir, 'source', 'a.md'), 'hook failure\n');
    let rejected = false;
    try {
      await build.commitBlogChanges('must fail', () => {}, dir);
    } catch (e) {
      rejected = /git commit/.test(e.message);
    }
    check('commit failure is reported', rejected);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }

  console.log(failed === 0 ? '\nbuild tests passed' : `\n${failed} build test(s) failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch(e => { console.error(e); process.exit(1); });
