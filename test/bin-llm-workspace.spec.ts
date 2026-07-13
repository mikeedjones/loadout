// Integration tests for bin/llm-workspace itself: this suite spawns the real
// compiled binary (a thin stub over out/cli.js — see package.json's pretest)
// against scratch git fixtures, formalizing the manual scratch-repo
// verification used while developing the selection/worktree/clash-handling
// behavior.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { GitFixture } from './gitFixture';

// Resolved from the package root (where `npm test` always runs from) rather
// than __dirname, since that global isn't available if this file ends up
// loaded as an ES module (Node's module-system choice for a lone .ts file
// run outside a bundler is otherwise not something to rely on).
const SCRIPT = path.resolve(process.cwd(), 'bin', 'llm-workspace');

interface RunResult {
  stdout: string;
  stderr: string;
  status: number | null;
}

function run(fx: GitFixture, args: string[]): RunResult {
  const res = spawnSync(SCRIPT, ['-w', fx.workspaceDir, '-r', fx.repoDir, ...args], { encoding: 'utf8' });
  return { stdout: res.stdout || '', stderr: res.stderr || '', status: res.status };
}

describe('bin/llm-workspace (integration)', function () {
  // Each test spawns several git/worktree processes; give it more room than
  // mocha's 2s default.
  this.timeout(20000);

  let fx: GitFixture;
  beforeEach(() => { fx = new GitFixture(); });
  afterEach(() => fx.cleanup());

  it('reports an empty state on a fresh fixture', () => {
    const res = run(fx, ['status']);
    assert.equal(res.status, 0);
    assert.match(res.stdout, /selection:\s+\(none\)/);
    assert.match(res.stdout, /linked files:\s+\(none recorded\)/);
  });

  it('enable with no src populates the selection with every file in the branch and links them', () => {
    fx.addBranch('branchA', {
      'AGENTS.md': '# root\n',
      'frontend/AGENTS.md': '# frontend\n',
    });

    const res = run(fx, ['enable', 'branchA']);
    assert.equal(res.status, 0);

    assert.ok(fs.existsSync(fx.worktreePath('branchA')), 'worktree for branchA should exist');

    const claude = path.join(fx.repoDir, 'CLAUDE.md');
    const frontendClaude = path.join(fx.repoDir, 'frontend', 'CLAUDE.md');
    assert.ok(fs.lstatSync(claude).isSymbolicLink());
    assert.ok(fs.lstatSync(frontendClaude).isSymbolicLink());
    assert.equal(fs.readFileSync(claude, 'utf8'), '# root\n');
    assert.equal(fs.readFileSync(frontendClaude, 'utf8'), '# frontend\n');
    // Resolves into the branch's own worktree, not some other copy.
    assert.ok(fs.realpathSync(claude).startsWith(fs.realpathSync(fx.worktreePath('branchA'))));
  });

  it('enable adds a file from a second branch alongside an existing selection, without disturbing it', () => {
    fx.addBranch('branchA', { 'AGENTS.md': '# a\n' });
    fx.addBranch('branchB', { 'frontend/AGENTS.md': '# b\n' });

    run(fx, ['enable', 'branchA']);
    const res = run(fx, ['enable', 'branchB', 'frontend/AGENTS.md']);
    assert.equal(res.status, 0);

    assert.ok(fs.lstatSync(path.join(fx.repoDir, 'CLAUDE.md')).isSymbolicLink(), 'branchA link survives');
    assert.ok(fs.lstatSync(path.join(fx.repoDir, 'frontend', 'CLAUDE.md')).isSymbolicLink(), 'branchB file now links');
    assert.ok(fs.existsSync(fx.worktreePath('branchA')));
    assert.ok(fs.existsSync(fx.worktreePath('branchB')));
  });

  it('enable with no src selects every file in the branch, merged into an existing selection', () => {
    fx.addBranch('branchA', { 'AGENTS.md': '# a\n' });
    fx.addBranch('branchB', {
      'scripts/AGENTS.md': '# scripts b\n',
      'frontend/AGENTS.md': '# frontend b\n',
    });

    run(fx, ['enable', 'branchA', 'AGENTS.md']);
    const res = run(fx, ['enable', 'branchB']);
    assert.equal(res.status, 0);
    assert.doesNotMatch(res.stderr, /^CONFLICT/m);

    // branchA's file survives untouched, and every branchB file is now
    // selected and linked alongside it.
    assert.equal(fs.readFileSync(path.join(fx.repoDir, 'CLAUDE.md'), 'utf8'), '# a\n');
    assert.ok(fs.lstatSync(path.join(fx.repoDir, 'scripts', 'CLAUDE.md')).isSymbolicLink());
    assert.ok(fs.lstatSync(path.join(fx.repoDir, 'frontend', 'CLAUDE.md')).isSymbolicLink());

    const selection = fx.readIfExists(path.join(fx.workspaceDir, '.llm-workspace.selection')) || '';
    assert.match(selection, /branchA\tAGENTS\.md/);
    assert.match(selection, /branchB\tscripts\/AGENTS\.md/);
    assert.match(selection, /branchB\tfrontend\/AGENTS\.md/);
  });

  it('disable with no src deselects every selected file from the branch, leaving other branches untouched', () => {
    fx.addBranch('branchA', { 'AGENTS.md': '# a\n' });
    fx.addBranch('branchB', {
      'scripts/AGENTS.md': '# scripts b\n',
      'frontend/AGENTS.md': '# frontend b\n',
    });

    run(fx, ['enable', 'branchA', 'AGENTS.md']);
    run(fx, ['enable', 'branchB']);

    const res = run(fx, ['disable', 'branchB']);
    assert.equal(res.status, 0);

    // branchA survives untouched; every branchB file is gone.
    assert.ok(fs.lstatSync(path.join(fx.repoDir, 'CLAUDE.md')).isSymbolicLink());
    assert.equal(fs.existsSync(path.join(fx.repoDir, 'scripts', 'CLAUDE.md')), false);
    assert.equal(fs.existsSync(path.join(fx.repoDir, 'frontend', 'CLAUDE.md')), false);

    const selection = fx.readIfExists(path.join(fx.workspaceDir, '.llm-workspace.selection')) || '';
    assert.match(selection, /branchA\tAGENTS\.md/);
    assert.doesNotMatch(selection, /branchB/);
  });

  it('list reports ON for selected files and OFF for unselected ones', () => {
    fx.addBranch('branchA', { 'AGENTS.md': '# a\n', 'scripts/AGENTS.md': '# scripts\n' });
    run(fx, ['enable', 'branchA', 'AGENTS.md']);

    const res = run(fx, ['list', 'branchA']);
    assert.equal(res.status, 0);
    const rows = res.stdout.trim().split('\n').map((l) => l.split('\t'));
    const byPath = Object.fromEntries(rows.map(([state, srcRel]) => [srcRel, state]));
    assert.equal(byPath['AGENTS.md'], 'ON');
    assert.equal(byPath['scripts/AGENTS.md'], 'OFF');
  });

  it('disable removes just that one link, leaving the rest of the branch linked', () => {
    fx.addBranch('branchA', { 'AGENTS.md': '# a\n', 'scripts/AGENTS.md': '# scripts\n' });
    run(fx, ['enable', 'branchA']);

    const res = run(fx, ['disable', 'branchA', 'AGENTS.md']);
    assert.equal(res.status, 0);

    assert.equal(fs.existsSync(path.join(fx.repoDir, 'CLAUDE.md')), false);
    assert.ok(fs.lstatSync(path.join(fx.repoDir, 'scripts', 'CLAUDE.md')).isSymbolicLink());
  });

  it('flags a clash between two branches mapping to the same destination and leaves it unlinked', () => {
    fx.addBranch('branchA', { 'AGENTS.md': '# a\n' });
    fx.addBranch('branchB', { 'AGENTS.md': '# b\n' });

    run(fx, ['enable', 'branchA', 'AGENTS.md']);
    const res = run(fx, ['enable', 'branchB', 'AGENTS.md']);

    assert.equal(res.status, 0);
    assert.match(res.stderr, /^CONFLICT CLAUDE\.md \(.*branchA:AGENTS\.md.*branchB:AGENTS\.md.*\)$/m);
    assert.equal(fs.existsSync(path.join(fx.repoDir, 'CLAUDE.md')), false, 'neither side should win silently');

    // status independently reports the same clash, for the UI to show a
    // warning icon on — see the disambiguated case in the next test.
    const status = run(fx, ['status']);
    assert.match(status.stdout, /clashes:\n\s+CLAUDE\.md/);

    const resolved = run(fx, ['disable', 'branchB', 'AGENTS.md']);
    assert.equal(resolved.status, 0);
    assert.doesNotMatch(resolved.stderr, /^CONFLICT/m);
    assert.ok(fs.lstatSync(path.join(fx.repoDir, 'CLAUDE.md')).isSymbolicLink(), 'resolves once the clash is gone');
    assert.match(run(fx, ['status']).stdout, /clashes:\s+\(none\)/);
  });

  it('clean removes symlinks but keeps the selection, so link restores them — and does not report a clash', () => {
    fx.addBranch('branchA', { 'AGENTS.md': '# a\n' });
    run(fx, ['enable', 'branchA']);

    const cleaned = run(fx, ['clean']);
    assert.equal(cleaned.status, 0);
    assert.equal(fs.existsSync(path.join(fx.repoDir, 'CLAUDE.md')), false);

    const selectionAfterClean = fx.readIfExists(path.join(fx.workspaceDir, '.llm-workspace.selection'));
    assert.match(selectionAfterClean || '', /branchA/);

    // The selected file is unlinked here for a totally mundane reason (we
    // just cleaned), not a clash — status must not conflate the two, or the
    // sidebar would wrongly show a "this looks like a clash" warning icon.
    const status = run(fx, ['status']);
    assert.match(status.stdout, /selection:\n\s+branchA/);
    assert.match(status.stdout, /linked files:\s+\(none recorded\)/);
    assert.match(status.stdout, /clashes:\s+\(none\)/);

    const relinked = run(fx, ['link']);
    assert.equal(relinked.status, 0);
    assert.ok(fs.lstatSync(path.join(fx.repoDir, 'CLAUDE.md')).isSymbolicLink());
  });

  it('disabling every file from a branch clears the selection, removes links, and prunes its worktree', () => {
    fx.addBranch('branchA', { 'AGENTS.md': '# a\n' });
    run(fx, ['enable', 'branchA']);
    assert.ok(fs.existsSync(fx.worktreePath('branchA')));

    const res = run(fx, ['disable', 'branchA']);
    assert.equal(res.status, 0);
    assert.match(res.stdout, /UNWORKTREE branchA/);

    assert.equal(fs.existsSync(path.join(fx.repoDir, 'CLAUDE.md')), false);
    assert.doesNotMatch(fx.worktreeList(), /worktrees[/\\]branchA/);

    const status = run(fx, ['status']);
    assert.match(status.stdout, /selection:\s+\(none\)/);
  });

  it('dry run (-n) changes nothing on disk', () => {
    fx.addBranch('branchA', { 'AGENTS.md': '# a\n' });

    const beforeTree = fx.snapshotRepoTree();
    const beforeSelection = fx.readIfExists(path.join(fx.workspaceDir, '.llm-workspace.selection'));
    const beforeManifest = fx.readIfExists(path.join(fx.workspaceDir, '.llm-workspace.manifest'));
    const beforeWorktrees = fs.existsSync(path.join(fx.workspaceDir, '.llm-workspace', 'worktrees'));

    const res = run(fx, ['-n', 'enable', 'branchA']);
    assert.equal(res.status, 0);
    assert.match(res.stdout, /DRY/);

    assert.deepEqual(fx.snapshotRepoTree(), beforeTree);
    assert.equal(fx.readIfExists(path.join(fx.workspaceDir, '.llm-workspace.selection')), beforeSelection);
    assert.equal(fx.readIfExists(path.join(fx.workspaceDir, '.llm-workspace.manifest')), beforeManifest);
    assert.equal(fs.existsSync(path.join(fx.workspaceDir, '.llm-workspace', 'worktrees')), beforeWorktrees);
  });

  it('-j/--json prints exactly one JSON value on stdout for status', () => {
    fx.addBranch('branchA', { 'AGENTS.md': '# a\n' });
    run(fx, ['enable', 'branchA']);

    const res = run(fx, ['-j', 'status']);
    assert.equal(res.status, 0);
    assert.equal(res.stderr, '');
    const parsed = JSON.parse(res.stdout);
    assert.equal(parsed.selection[0].branch, 'branchA');
    assert.equal(parsed.repoRoot, fx.repoDir);
  });
});
