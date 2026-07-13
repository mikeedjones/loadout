import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { GitFixture } from '../../test/gitFixture';
import { LlmWorkspaceCore } from './workspace';
import { WorkspaceEvent } from './types';

function core(fx: GitFixture, extra: Partial<{ dryRun: boolean; force: boolean }> = {}): LlmWorkspaceCore {
  return new LlmWorkspaceCore({ workspaceDir: fx.workspaceDir, repoRoot: fx.repoDir, ...extra });
}

function eventsOfType<T extends WorkspaceEvent['type']>(
  events: WorkspaceEvent[],
  type: T
): Extract<WorkspaceEvent, { type: T }>[] {
  return events.filter((e): e is Extract<WorkspaceEvent, { type: T }> => e.type === type);
}

describe('LlmWorkspaceCore', function () {
  this.timeout(20000);

  let fx: GitFixture;
  beforeEach(() => { fx = new GitFixture(); });
  afterEach(() => fx.cleanup());

  it('reports an empty state on a fresh fixture', async () => {
    const status = await core(fx).status();
    assert.deepEqual(status.selection, []);
    assert.deepEqual(status.linkedFiles, []);
    assert.deepEqual(status.clashes, []);
  });

  it('enable with no src selects every file in the branch and links them', async () => {
    fx.addBranch('branchA', { 'AGENTS.md': '# root\n', 'frontend/AGENTS.md': '# frontend\n' });

    const { events } = await core(fx).enable('branchA');
    assert.equal(eventsOfType(events, 'LINK').length, 2);
    assert.ok(fs.existsSync(fx.worktreePath('branchA')));

    const claude = path.join(fx.repoDir, 'CLAUDE.md');
    const frontendClaude = path.join(fx.repoDir, 'frontend', 'CLAUDE.md');
    assert.ok(fs.lstatSync(claude).isSymbolicLink());
    assert.ok(fs.lstatSync(frontendClaude).isSymbolicLink());
    assert.equal(fs.readFileSync(claude, 'utf8'), '# root\n');
    assert.equal(fs.readFileSync(frontendClaude, 'utf8'), '# frontend\n');
    assert.ok(fs.realpathSync(claude).startsWith(fs.realpathSync(fx.worktreePath('branchA'))));
  });

  it('enable adds a file from a second branch alongside an existing selection, without disturbing it', async () => {
    fx.addBranch('branchA', { 'AGENTS.md': '# a\n' });
    fx.addBranch('branchB', { 'frontend/AGENTS.md': '# b\n' });

    const c = core(fx);
    await c.enable('branchA');
    const { events } = await c.enable('branchB', 'frontend/AGENTS.md');

    assert.equal(eventsOfType(events, 'CONFLICT').length, 0);
    assert.ok(fs.lstatSync(path.join(fx.repoDir, 'CLAUDE.md')).isSymbolicLink(), 'branchA link survives');
    assert.ok(fs.lstatSync(path.join(fx.repoDir, 'frontend', 'CLAUDE.md')).isSymbolicLink());
    assert.ok(fs.existsSync(fx.worktreePath('branchA')));
    assert.ok(fs.existsSync(fx.worktreePath('branchB')));
  });

  it('enable with no src selects every file in the branch, merged into an existing selection', async () => {
    fx.addBranch('branchA', { 'AGENTS.md': '# a\n' });
    fx.addBranch('branchB', { 'scripts/AGENTS.md': '# scripts b\n', 'frontend/AGENTS.md': '# frontend b\n' });

    const c = core(fx);
    await c.enable('branchA', 'AGENTS.md');
    await c.enable('branchB');

    assert.equal(fs.readFileSync(path.join(fx.repoDir, 'CLAUDE.md'), 'utf8'), '# a\n');
    assert.ok(fs.lstatSync(path.join(fx.repoDir, 'scripts', 'CLAUDE.md')).isSymbolicLink());
    assert.ok(fs.lstatSync(path.join(fx.repoDir, 'frontend', 'CLAUDE.md')).isSymbolicLink());

    const status = await c.status();
    const bySrc = Object.fromEntries(status.selection.map((s) => [`${s.branch}\t${s.srcRel}`, true]));
    assert.ok(bySrc['branchA\tAGENTS.md']);
    assert.ok(bySrc['branchB\tscripts/AGENTS.md']);
    assert.ok(bySrc['branchB\tfrontend/AGENTS.md']);
  });

  it('disable with no src deselects every selected file from the branch, leaving other branches untouched', async () => {
    fx.addBranch('branchA', { 'AGENTS.md': '# a\n' });
    fx.addBranch('branchB', { 'scripts/AGENTS.md': '# scripts b\n', 'frontend/AGENTS.md': '# frontend b\n' });

    const c = core(fx);
    await c.enable('branchA', 'AGENTS.md');
    await c.enable('branchB');
    await c.disable('branchB');

    assert.ok(fs.lstatSync(path.join(fx.repoDir, 'CLAUDE.md')).isSymbolicLink());
    assert.equal(fs.existsSync(path.join(fx.repoDir, 'scripts', 'CLAUDE.md')), false);
    assert.equal(fs.existsSync(path.join(fx.repoDir, 'frontend', 'CLAUDE.md')), false);

    const status = await c.status();
    assert.ok(status.selection.some((s) => s.branch === 'branchA'));
    assert.ok(!status.selection.some((s) => s.branch === 'branchB'));
  });

  it('disableAll clears the selection across every branch, removes every link, and prunes every worktree', async () => {
    fx.addBranch('branchA', { 'AGENTS.md': '# a\n' });
    fx.addBranch('branchB', { 'scripts/AGENTS.md': '# scripts b\n' });

    const c = core(fx);
    await c.enable('branchA');
    await c.enable('branchB');
    assert.ok(fs.existsSync(fx.worktreePath('branchA')));
    assert.ok(fs.existsSync(fx.worktreePath('branchB')));

    const { events } = await c.disableAll();
    assert.deepEqual(
      eventsOfType(events, 'UNWORKTREE').map((e) => e.branch).sort(),
      ['branchA', 'branchB']
    );
    assert.equal(fs.existsSync(path.join(fx.repoDir, 'CLAUDE.md')), false);
    assert.equal(fs.existsSync(path.join(fx.repoDir, 'scripts', 'CLAUDE.md')), false);

    assert.deepEqual((await c.status()).selection, []);
  });

  it('list reports ON for selected files and OFF for unselected ones', async () => {
    fx.addBranch('branchA', { 'AGENTS.md': '# a\n', 'scripts/AGENTS.md': '# scripts\n' });
    const c = core(fx);
    await c.enable('branchA', 'AGENTS.md');

    const result = await c.list('branchA');
    const byPath = Object.fromEntries(result.entries.map((e) => [e.srcRel, e.state]));
    assert.equal(byPath['AGENTS.md'], 'ON');
    assert.equal(byPath['scripts/AGENTS.md'], 'OFF');
  });

  it('disable removes just that one link, leaving the rest of the branch linked', async () => {
    fx.addBranch('branchA', { 'AGENTS.md': '# a\n', 'scripts/AGENTS.md': '# scripts\n' });
    const c = core(fx);
    await c.enable('branchA');
    await c.disable('branchA', 'AGENTS.md');

    assert.equal(fs.existsSync(path.join(fx.repoDir, 'CLAUDE.md')), false);
    assert.ok(fs.lstatSync(path.join(fx.repoDir, 'scripts', 'CLAUDE.md')).isSymbolicLink());
  });

  it('flags a clash between two branches mapping to the same destination and leaves it unlinked', async () => {
    fx.addBranch('branchA', { 'AGENTS.md': '# a\n' });
    fx.addBranch('branchB', { 'AGENTS.md': '# b\n' });

    const c = core(fx);
    await c.enable('branchA', 'AGENTS.md');
    const { events } = await c.enable('branchB', 'AGENTS.md');

    const conflicts = eventsOfType(events, 'CONFLICT');
    assert.equal(conflicts.length, 1);
    assert.equal(conflicts[0].destRel, 'CLAUDE.md');
    const owners = conflicts[0].owners.map((o) => `${o.branch}:${o.srcRel}`);
    assert.deepEqual(owners.sort(), ['branchA:AGENTS.md', 'branchB:AGENTS.md']);
    assert.equal(fs.existsSync(path.join(fx.repoDir, 'CLAUDE.md')), false, 'neither side should win silently');

    const status = await c.status();
    assert.deepEqual(status.clashes, ['CLAUDE.md']);

    const resolved = await c.disable('branchB', 'AGENTS.md');
    assert.equal(eventsOfType(resolved.events, 'CONFLICT').length, 0);
    assert.ok(fs.lstatSync(path.join(fx.repoDir, 'CLAUDE.md')).isSymbolicLink());
    assert.deepEqual((await c.status()).clashes, []);
  });

  it('clean removes symlinks but keeps the selection, so link restores them — and does not report a clash', async () => {
    fx.addBranch('branchA', { 'AGENTS.md': '# a\n' });
    const c = core(fx);
    await c.enable('branchA');
    await c.clean();

    assert.equal(fs.existsSync(path.join(fx.repoDir, 'CLAUDE.md')), false);
    const status = await c.status();
    assert.ok(status.selection.some((s) => s.branch === 'branchA'));
    assert.deepEqual(status.linkedFiles, []);
    assert.deepEqual(status.clashes, []);

    await c.link();
    assert.ok(fs.lstatSync(path.join(fx.repoDir, 'CLAUDE.md')).isSymbolicLink());
  });

  it('disabling every file from a branch clears its selection, removes links, and prunes its worktree', async () => {
    fx.addBranch('branchA', { 'AGENTS.md': '# a\n' });
    const c = core(fx);
    await c.enable('branchA');
    assert.ok(fs.existsSync(fx.worktreePath('branchA')));

    const { events } = await c.disable('branchA');
    assert.deepEqual(eventsOfType(events, 'UNWORKTREE'), [{ type: 'UNWORKTREE', branch: 'branchA' }]);
    assert.equal(fs.existsSync(path.join(fx.repoDir, 'CLAUDE.md')), false);
    assert.doesNotMatch(fx.worktreeList(), /worktrees[/\\]branchA/);

    assert.deepEqual((await c.status()).selection, []);
  });

  it('dry run changes nothing on disk', async () => {
    fx.addBranch('branchA', { 'AGENTS.md': '# a\n' });

    const beforeTree = fx.snapshotRepoTree();
    const beforeSelection = fx.readIfExists(path.join(fx.workspaceDir, '.llm-workspace.selection'));
    const beforeManifest = fx.readIfExists(path.join(fx.workspaceDir, '.llm-workspace.manifest'));
    const beforeWorktrees = fs.existsSync(path.join(fx.workspaceDir, '.llm-workspace', 'worktrees'));

    const { events } = await core(fx, { dryRun: true }).enable('branchA');
    assert.ok(eventsOfType(events, 'DRY').length > 0);

    assert.deepEqual(fx.snapshotRepoTree(), beforeTree);
    assert.equal(fx.readIfExists(path.join(fx.workspaceDir, '.llm-workspace.selection')), beforeSelection);
    assert.equal(fx.readIfExists(path.join(fx.workspaceDir, '.llm-workspace.manifest')), beforeManifest);
    assert.equal(fs.existsSync(path.join(fx.workspaceDir, '.llm-workspace', 'worktrees')), beforeWorktrees);
  });

  it('skips a selected file with code NOT_GITIGNORED when no root .gitignore glob matches it, and fixGitignore + relink resolves it', async () => {
    // A plain file (no <AGENTS>/AGENTS.md placeholder) whose destRel is
    // untouched by dest_rel_for — unlike "AGENTS.md", it isn't covered by
    // the fixture's default ".claude"/"CLAUDE.md" root .gitignore patterns.
    fx.addBranch('branchA', { 'notes/readme.txt': '# notes\n' });
    const c = core(fx);
    const { events } = await c.enable('branchA', 'notes/readme.txt');

    const skips = eventsOfType(events, 'SKIP');
    assert.equal(skips.length, 1);
    assert.equal(skips[0].code, 'NOT_GITIGNORED');
    assert.equal(skips[0].destRel, 'notes/readme.txt');
    assert.equal(fs.existsSync(path.join(fx.repoDir, 'notes', 'readme.txt')), false);

    const fixed = await c.fixGitignore([skips[0].destRel]);
    assert.deepEqual(fixed.added, ['/notes/readme.txt']);

    const relinked = await c.link();
    assert.equal(eventsOfType(relinked.events, 'SKIP').length, 0);
    assert.ok(fs.lstatSync(path.join(fx.repoDir, 'notes', 'readme.txt')).isSymbolicLink());
  });

  it('skips a selected file with code DEST_EXISTS when a real file already occupies the destination', async () => {
    fx.addBranch('branchA', { 'AGENTS.md': '# a\n' });
    fs.writeFileSync(path.join(fx.repoDir, 'CLAUDE.md'), 'real file, not ours\n');

    const { events } = await core(fx).enable('branchA', 'AGENTS.md');
    const skips = eventsOfType(events, 'SKIP');
    assert.equal(skips.length, 1);
    assert.equal(skips[0].code, 'DEST_EXISTS');
    assert.equal(fs.readFileSync(path.join(fx.repoDir, 'CLAUDE.md'), 'utf8'), 'real file, not ours\n');
  });

  it('skips with code OUTSIDE_ROOT a selection whose srcRel escapes the worktree root via "..", and writes nothing outside it', async () => {
    fx.addBranch('branchA', { 'AGENTS.md': '# a\n' });
    const c = core(fx);

    const beforeTree = fx.snapshotRepoTree();
    // Simulates a hand-crafted git tree entry: enable() with an explicit
    // srcRel bypasses branchFiles/ls-tree entirely, the same way a
    // maliciously-crafted tree object's entry would reach syncSelection —
    // branchFiles never validates against '..' segments either. destRelFor
    // only renames the trailing "AGENTS.md" component, so the leading '..'
    // segments survive unchanged into destRel too.
    const { events } = await c.enable('branchA', '../../escaped/AGENTS.md');

    const skips = eventsOfType(events, 'SKIP');
    assert.equal(skips.length, 1);
    assert.equal(skips[0].code, 'OUTSIDE_ROOT');
    assert.equal(skips[0].destRel, '../../escaped/CLAUDE.md');
    assert.equal(eventsOfType(events, 'LINK').length, 0);

    // Nothing escaped onto disk: the target repo tree is unchanged, and
    // no file/symlink was created above either the target repo root or the
    // worktree's repo dir.
    assert.deepEqual(fx.snapshotRepoTree(), beforeTree);
    assert.equal(fs.existsSync(path.join(fx.repoDir, '..', 'escaped')), false);
    assert.equal(fs.existsSync(path.join(fx.workspaceDir, '..', 'escaped')), false);
    assert.equal(fs.existsSync(path.join(fx.workspaceDir, 'escaped')), false);
  });

  it('skips with code OUTSIDE_ROOT when only the destRel side escapes the target repo root', async () => {
    fx.addBranch('branchA', { 'placeholder.txt': 'x\n' });
    // A misconfigured agentsDir (e.g. via -a) makes destRelFor's "<AGENTS>"
    // substitution alone introduce '..' into destRel, even though srcRel
    // itself (the literal "<AGENTS>/notes.txt" path looked up in the
    // worktree) has none — covers the guard's dest-side check independently
    // of the src-side one.
    const c = new LlmWorkspaceCore({ workspaceDir: fx.workspaceDir, repoRoot: fx.repoDir, agentsDir: '../evil' });

    const { events } = await c.enable('branchA', '<AGENTS>/notes.txt');

    const skips = eventsOfType(events, 'SKIP');
    assert.equal(skips.length, 1);
    assert.equal(skips[0].code, 'OUTSIDE_ROOT');
    assert.equal(skips[0].destRel, '../evil/notes.txt');
    assert.equal(fs.existsSync(path.join(fx.repoDir, '..', 'evil')), false);
  });

  it('force overwrites an existing real file at the destination', async () => {
    fx.addBranch('branchA', { 'AGENTS.md': '# a\n' });
    fs.writeFileSync(path.join(fx.repoDir, 'CLAUDE.md'), 'real file, not ours\n');

    const { events } = await core(fx, { force: true }).enable('branchA', 'AGENTS.md');
    assert.equal(eventsOfType(events, 'SKIP').length, 0);
    assert.ok(fs.lstatSync(path.join(fx.repoDir, 'CLAUDE.md')).isSymbolicLink());
  });
});
