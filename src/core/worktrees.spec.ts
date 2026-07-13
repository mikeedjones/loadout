import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { GitFixture } from '../../test/gitFixture';
import { ensureWorktree, branchFiles, pruneWorktrees, worktreePathFor } from './worktrees';
import { WorktreeAddError } from './types';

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
