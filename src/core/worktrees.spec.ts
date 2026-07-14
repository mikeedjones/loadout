import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { GitFixture } from '../../test/gitFixture';
import { ensureWorktree, branchFiles, pruneWorktrees, worktreePathFor } from './worktrees';
import { WorktreeAddError } from './types';

// Mirrors GitFixture.addBranchTo, but lets content live under a custom
// top-level directory instead of the hardcoded `repo/` — for exercising a
// non-default sourcePath.
function addBranchUnder(workspaceDir: string, dir: string, name: string, files: Record<string, string>): void {
  const git = (args: string[]) => execFileSync('git', ['-C', workspaceDir, ...args], { encoding: 'utf8' });
  git(['checkout', '-q', '-b', name]);
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(workspaceDir, dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  git(['add', '.']);
  git(['-c', 'user.email=test@example.com', '-c', 'user.name=Test', 'commit', '-q', '-m', name]);
  git(['checkout', '-q', 'primary']);
}

describe('branchFiles', () => {
  let fx: GitFixture;
  beforeEach(() => { fx = new GitFixture(); });
  afterEach(() => fx.cleanup());

  it('lists repo/-relative files, dropping .gitkeep', async () => {
    fx.addBranch('branchA', {
      'AGENTS.md': '# a\n',
      'frontend/AGENTS.md': '# fe\n',
      '.gitkeep': '',
      'scripts/.gitkeep': '',
    });
    const files = await branchFiles(fx.workspaceDir, 'branchA');
    assert.deepEqual(files.sort(), ['AGENTS.md', 'frontend/AGENTS.md']);
  });

  it('returns [] for a branch that does not exist', async () => {
    assert.deepEqual(await branchFiles(fx.workspaceDir, 'nope'), []);
  });

  it('reads from a custom sourcePath instead of repo/ when given one', async () => {
    addBranchUnder(fx.workspaceDir, 'skills', 'branchA', { 'AGENTS.md': '# a\n' });
    assert.deepEqual(await branchFiles(fx.workspaceDir, 'branchA', 'skills'), ['AGENTS.md']);
    // The default sourcePath ('repo') finds nothing on this branch, since
    // its content lives under skills/ instead.
    assert.deepEqual(await branchFiles(fx.workspaceDir, 'branchA'), []);
  });

  it('reads from the branch root when sourcePath is "" (the loadout.repos default)', async () => {
    addBranchUnder(fx.workspaceDir, '.', 'branchA', {
      'AGENTS.md': '# a\n',
      'skills/pdf/SKILL.md': '# pdf\n',
    });
    // The branch inherits primary's README.md too — sourcePath: '' means
    // the whole branch root, not just the newly added files.
    assert.deepEqual(
      (await branchFiles(fx.workspaceDir, 'branchA', '')).sort(),
      ['AGENTS.md', 'README.md', 'skills/pdf/SKILL.md']
    );
  });
});

describe('ensureWorktree', () => {
  let fx: GitFixture;
  beforeEach(() => { fx = new GitFixture(); });
  afterEach(() => fx.cleanup());

  it('creates a worktree on demand and is idempotent on a second call', async () => {
    fx.addBranch('branchA', { 'AGENTS.md': '# a\n' });
    const first = await ensureWorktree(fx.workspaceDir, 'branchA');
    assert.equal(first.path, worktreePathFor(fx.workspaceDir, 'branchA'));
    assert.equal(first.event?.type, 'WORKTREE');
    assert.ok(fs.existsSync(path.join(first.path, '.git')));

    const second = await ensureWorktree(fx.workspaceDir, 'branchA');
    assert.equal(second.event, undefined);
  });

  it('under dry-run, reports a DRY event and creates nothing', async () => {
    fx.addBranch('branchA', { 'AGENTS.md': '# a\n' });
    const res = await ensureWorktree(fx.workspaceDir, 'branchA', true);
    assert.equal(res.event?.type, 'DRY');
    assert.equal(fs.existsSync(res.path), false);
  });

  it('throws WorktreeAddError with captured stderr for an unknown branch', async () => {
    await assert.rejects(() => ensureWorktree(fx.workspaceDir, 'does-not-exist'), WorktreeAddError);
  });

  // Regression: plain `git worktree add <path> <branch>` refuses to check
  // out a branch that's already checked out elsewhere — including the
  // tooling repo's own primary checkout. This bites any repo (e.g. a
  // freshly cloned `loadout.repos` git-URL source) whose default branch is
  // itself a content branch you try to select files from, since a fresh
  // clone leaves that branch checked out at the workspace root.
  it('creates a worktree for a branch that is already checked out at workspaceDir itself', async () => {
    fx.addBranch('branchA', { 'AGENTS.md': '# a\n' });
    execFileSync('git', ['-C', fx.workspaceDir, 'checkout', '-q', 'branchA']);

    const res = await ensureWorktree(fx.workspaceDir, 'branchA');
    assert.equal(res.event?.type, 'WORKTREE');
    assert.ok(fs.existsSync(path.join(res.path, 'repo', 'AGENTS.md')));
  });
});

describe('pruneWorktrees', () => {
  let fx: GitFixture;
  beforeEach(() => { fx = new GitFixture(); });
  afterEach(() => fx.cleanup());

  it('removes worktrees for branches no longer needed', async () => {
    fx.addBranch('branchA', { 'AGENTS.md': '# a\n' });
    await ensureWorktree(fx.workspaceDir, 'branchA');

    const events = await pruneWorktrees(fx.workspaceDir, []);
    assert.deepEqual(events, [{ type: 'UNWORKTREE', branch: 'branchA' }]);
    assert.equal(fs.existsSync(worktreePathFor(fx.workspaceDir, 'branchA')), false);
  });

  it('keeps worktrees still referenced by needed branches', async () => {
    fx.addBranch('branchA', { 'AGENTS.md': '# a\n' });
    await ensureWorktree(fx.workspaceDir, 'branchA');

    const events = await pruneWorktrees(fx.workspaceDir, ['branchA']);
    assert.deepEqual(events, []);
    assert.ok(fs.existsSync(worktreePathFor(fx.workspaceDir, 'branchA')));
  });

  it('warns instead of removing a worktree with uncommitted changes', async () => {
    fx.addBranch('branchA', { 'AGENTS.md': '# a\n' });
    const { path: wt } = await ensureWorktree(fx.workspaceDir, 'branchA');
    fs.writeFileSync(path.join(wt, 'dirty.txt'), 'uncommitted');

    const events = await pruneWorktrees(fx.workspaceDir, []);
    assert.equal(events.length, 1);
    assert.equal(events[0].type, 'WARN');
    assert.ok(fs.existsSync(wt));
  });

  it('under dry-run, reports DRY events and removes nothing', async () => {
    fx.addBranch('branchA', { 'AGENTS.md': '# a\n' });
    await ensureWorktree(fx.workspaceDir, 'branchA');

    const events = await pruneWorktrees(fx.workspaceDir, [], true);
    // git reports worktree paths in their real (symlink-resolved) form —
    // match that here rather than the raw path handed to ensureWorktree.
    const realWt = fs.realpathSync(worktreePathFor(fx.workspaceDir, 'branchA'));
    assert.deepEqual(events, [{ type: 'DRY', text: `git worktree remove ${realWt}` }]);
    assert.ok(fs.existsSync(worktreePathFor(fx.workspaceDir, 'branchA')));
  });
});
