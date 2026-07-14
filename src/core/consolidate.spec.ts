import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { GitFixture } from '../../test/gitFixture';
import { consolidateLinked } from './consolidate';
import { BranchExistsError } from './types';

function git(workspaceDir: string, args: string[]): string {
  return execFileSync('git', ['-C', workspaceDir, ...args], { encoding: 'utf8' }).trim();
}

// Mirrors GitFixture.addBranchTo, but lets content live under a custom
// top-level directory instead of the hardcoded `repo/` — for exercising a
// non-default sourcePath.
function addBranchUnder(workspaceDir: string, dir: string, name: string, files: Record<string, string>): void {
  git(workspaceDir, ['checkout', '-q', '-b', name]);
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(workspaceDir, dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  git(workspaceDir, ['add', '.']);
  git(workspaceDir, ['-c', 'user.email=test@example.com', '-c', 'user.name=Test', 'commit', '-q', '-m', name]);
  git(workspaceDir, ['checkout', '-q', 'primary']);
}

// consolidateLinked only needs branch/srcRel (see ConsolidateEntry in
// consolidate.ts) — destRel is included here only because that's the shape
// LoadoutCore.status() actually produces in real usage, not because it's
// required.
type LinkedEntry = { branch: string; srcRel: string; destRel: string };

describe('consolidateLinked', () => {
  let fx: GitFixture;
  beforeEach(() => { fx = new GitFixture(); });
  afterEach(() => fx.cleanup());

  it('bundles the given entries into a fresh orphan branch mirroring their source content', async () => {
    fx.addBranch('branchA', { 'AGENTS.md': '# a\n', 'frontend/AGENTS.md': '# fe\n' });
    fx.addBranch('branchB', { 'notes/readme.txt': 'notes\n' });

    const linkedEntries: LinkedEntry[] = [
      { branch: 'branchA', srcRel: 'AGENTS.md', destRel: '.claude/CLAUDE.md' },
      { branch: 'branchA', srcRel: 'frontend/AGENTS.md', destRel: 'frontend/.claude/CLAUDE.md' },
      { branch: 'branchB', srcRel: 'notes/readme.txt', destRel: 'notes/readme.txt' },
    ];

    const { events } = await consolidateLinked(fx.workspaceDir, linkedEntries, 'combined');
    assert.deepEqual(events, [{ type: 'CONSOLIDATE', branch: 'combined', fileCount: 3 }]);

    assert.equal(git(fx.workspaceDir, ['show', 'combined:repo/AGENTS.md']), '# a');
    assert.equal(git(fx.workspaceDir, ['show', 'combined:repo/frontend/AGENTS.md']), '# fe');
    assert.equal(git(fx.workspaceDir, ['show', 'combined:repo/notes/readme.txt']), 'notes');

    // Orphan: no parent commit.
    assert.equal(git(fx.workspaceDir, ['log', '--format=%P', '-1', 'combined']), '');
  });

  it('warns and skips an entry whose file no longer exists in its branch', async () => {
    fx.addBranch('branchA', { 'AGENTS.md': '# a\n' });
    const linkedEntries: LinkedEntry[] = [
      { branch: 'branchA', srcRel: 'AGENTS.md', destRel: '.claude/CLAUDE.md' },
      { branch: 'branchA', srcRel: 'missing.md', destRel: 'missing.md' },
    ];

    const { events } = await consolidateLinked(fx.workspaceDir, linkedEntries, 'combined');
    assert.ok(events.some((e) => e.type === 'WARN' && e.text.includes('branchA:missing.md')));
    assert.ok(events.some((e) => e.type === 'CONSOLIDATE' && e.fileCount === 1));
  });

  it('warns without creating a branch when nothing resolves', async () => {
    fx.addBranch('branchA', { 'AGENTS.md': '# a\n' });
    const linkedEntries: LinkedEntry[] = [{ branch: 'branchA', srcRel: 'missing.md', destRel: 'missing.md' }];

    const { events } = await consolidateLinked(fx.workspaceDir, linkedEntries, 'combined');
    assert.deepEqual(events, [
      { type: 'WARN', text: 'branchA:missing.md not found' },
      { type: 'WARN', text: 'no resolvable files to consolidate' },
    ]);
    assert.throws(() => git(fx.workspaceDir, ['rev-parse', '--verify', 'refs/heads/combined']));
  });

  it('under dry-run, reports a DRY event and creates no branch', async () => {
    fx.addBranch('branchA', { 'AGENTS.md': '# a\n' });
    const linkedEntries: LinkedEntry[] = [{ branch: 'branchA', srcRel: 'AGENTS.md', destRel: '.claude/CLAUDE.md' }];

    const { events } = await consolidateLinked(fx.workspaceDir, linkedEntries, 'combined', { dryRun: true });
    assert.deepEqual(events, [{ type: 'DRY', text: 'create branch combined from 1 file(s)' }]);
    assert.throws(() => git(fx.workspaceDir, ['rev-parse', '--verify', 'refs/heads/combined']));
  });

  it('reads source blobs from a custom sourcePath and writes the new branch under it', async () => {
    addBranchUnder(fx.workspaceDir, 'skills', 'branchA', { 'AGENTS.md': '# a\n' });

    const linkedEntries: LinkedEntry[] = [{ branch: 'branchA', srcRel: 'AGENTS.md', destRel: '.claude/CLAUDE.md' }];
    const { events } = await consolidateLinked(fx.workspaceDir, linkedEntries, 'combined', { sourcePath: 'skills' });
    assert.deepEqual(events, [{ type: 'CONSOLIDATE', branch: 'combined', fileCount: 1 }]);
    assert.equal(git(fx.workspaceDir, ['show', 'combined:skills/AGENTS.md']), '# a');
  });

  it('reads source blobs from the branch root when sourcePath is "" (the loadout.repos default)', async () => {
    addBranchUnder(fx.workspaceDir, '.', 'branchA', { 'AGENTS.md': '# a\n' });

    const linkedEntries: LinkedEntry[] = [{ branch: 'branchA', srcRel: 'AGENTS.md', destRel: '.claude/CLAUDE.md' }];
    const { events } = await consolidateLinked(fx.workspaceDir, linkedEntries, 'combined', { sourcePath: '' });
    assert.deepEqual(events, [{ type: 'CONSOLIDATE', branch: 'combined', fileCount: 1 }]);
    assert.equal(git(fx.workspaceDir, ['show', 'combined:AGENTS.md']), '# a');
  });

  it('throws BranchExistsError for an existing branch without force, overwrites with force', async () => {
    fx.addBranch('branchA', { 'AGENTS.md': '# a\n' });
    fx.addBranch('combined', { 'old.txt': 'old\n' });
    const linkedEntries: LinkedEntry[] = [{ branch: 'branchA', srcRel: 'AGENTS.md', destRel: '.claude/CLAUDE.md' }];

    await assert.rejects(() => consolidateLinked(fx.workspaceDir, linkedEntries, 'combined'), BranchExistsError);

    const { events } = await consolidateLinked(fx.workspaceDir, linkedEntries, 'combined', { force: true });
    assert.deepEqual(events, [{ type: 'CONSOLIDATE', branch: 'combined', fileCount: 1 }]);
    assert.equal(git(fx.workspaceDir, ['show', 'combined:repo/AGENTS.md']), '# a');
    assert.throws(() => git(fx.workspaceDir, ['show', 'combined:repo/old.txt']));
  });
});
