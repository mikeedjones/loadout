import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { GitFixture } from '../../test/gitFixture';
import { LoadoutCore } from './workspace';
import { RepoSource, WorkspaceEvent } from './types';

function refExists(workspaceDir: string, ref: string): boolean {
  try {
    execFileSync('git', ['-C', workspaceDir, 'rev-parse', '--verify', `refs/heads/${ref}`], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
}

const SOURCE = 'main';

// LoadoutCore itself has no built-in default pathRules (see workspace.ts);
// this helper reproduces the <AGENTS>/AGENTS.md convention explicitly so the
// many tests below that aren't specifically about pathRules can keep using
// plain AGENTS.md fixtures.
function core(fx: GitFixture, extra: Partial<{ dryRun: boolean; force: boolean; agentsDir: string }> = {}): LoadoutCore {
  const { agentsDir, ...coreOpts } = extra;
  const pathRules = [
    { match: '<AGENTS>', replace: agentsDir ?? '.claude' },
    { match: 'AGENTS\\.md$', replace: 'CLAUDE.md' },
  ];
  return new LoadoutCore({
    repoRoot: fx.repoDir,
    sources: [{ name: SOURCE, workspaceDir: fx.workspaceDir, pathRules }],
    ...coreOpts,
  });
}

function eventsOfType<T extends WorkspaceEvent['type']>(
  events: WorkspaceEvent[],
  type: T
): Extract<WorkspaceEvent, { type: T }>[] {
  return events.filter((e): e is Extract<WorkspaceEvent, { type: T }> => e.type === type);
}

describe('LoadoutCore', function () {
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

    const { events } = await core(fx).enable(SOURCE, 'branchA');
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
    await c.enable(SOURCE, 'branchA');
    const { events } = await c.enable(SOURCE, 'branchB', 'frontend/AGENTS.md');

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
    await c.enable(SOURCE, 'branchA', 'AGENTS.md');
    await c.enable(SOURCE, 'branchB');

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
    await c.enable(SOURCE, 'branchA', 'AGENTS.md');
    await c.enable(SOURCE, 'branchB');
    await c.disable(SOURCE, 'branchB');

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
    await c.enable(SOURCE, 'branchA');
    await c.enable(SOURCE, 'branchB');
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
    await c.enable(SOURCE, 'branchA', 'AGENTS.md');

    const result = await c.list(SOURCE, 'branchA');
    const byPath = Object.fromEntries(result.entries.map((e) => [e.srcRel, e.state]));
    assert.equal(byPath['AGENTS.md'], 'ON');
    assert.equal(byPath['scripts/AGENTS.md'], 'OFF');
  });

  it('disable removes just that one link, leaving the rest of the branch linked', async () => {
    fx.addBranch('branchA', { 'AGENTS.md': '# a\n', 'scripts/AGENTS.md': '# scripts\n' });
    const c = core(fx);
    await c.enable(SOURCE, 'branchA');
    await c.disable(SOURCE, 'branchA', 'AGENTS.md');

    assert.equal(fs.existsSync(path.join(fx.repoDir, 'CLAUDE.md')), false);
    assert.ok(fs.lstatSync(path.join(fx.repoDir, 'scripts', 'CLAUDE.md')).isSymbolicLink());
  });

  it('flags a clash between two branches mapping to the same destination and leaves it unlinked', async () => {
    fx.addBranch('branchA', { 'AGENTS.md': '# a\n' });
    fx.addBranch('branchB', { 'AGENTS.md': '# b\n' });

    const c = core(fx);
    await c.enable(SOURCE, 'branchA', 'AGENTS.md');
    const { events } = await c.enable(SOURCE, 'branchB', 'AGENTS.md');

    const conflicts = eventsOfType(events, 'CONFLICT');
    assert.equal(conflicts.length, 1);
    assert.equal(conflicts[0].destRel, 'CLAUDE.md');
    const owners = conflicts[0].owners.map((o) => `${o.source}:${o.branch}:${o.srcRel}`);
    assert.deepEqual(owners.sort(), [`${SOURCE}:branchA:AGENTS.md`, `${SOURCE}:branchB:AGENTS.md`]);
    assert.equal(fs.existsSync(path.join(fx.repoDir, 'CLAUDE.md')), false, 'neither side should win silently');

    const status = await c.status();
    assert.deepEqual(status.clashes, ['CLAUDE.md']);

    const resolved = await c.disable(SOURCE, 'branchB', 'AGENTS.md');
    assert.equal(eventsOfType(resolved.events, 'CONFLICT').length, 0);
    assert.ok(fs.lstatSync(path.join(fx.repoDir, 'CLAUDE.md')).isSymbolicLink());
    assert.deepEqual((await c.status()).clashes, []);
  });

  it('clean removes symlinks but keeps the selection, so link restores them — and does not report a clash', async () => {
    fx.addBranch('branchA', { 'AGENTS.md': '# a\n' });
    const c = core(fx);
    await c.enable(SOURCE, 'branchA');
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
    await c.enable(SOURCE, 'branchA');
    assert.ok(fs.existsSync(fx.worktreePath('branchA')));

    const { events } = await c.disable(SOURCE, 'branchA');
    assert.deepEqual(eventsOfType(events, 'UNWORKTREE'), [{ type: 'UNWORKTREE', branch: 'branchA' }]);
    assert.equal(fs.existsSync(path.join(fx.repoDir, 'CLAUDE.md')), false);
    assert.doesNotMatch(fx.worktreeList(), /worktrees[/\\]branchA/);

    assert.deepEqual((await c.status()).selection, []);
  });

  it('dry run changes nothing on disk', async () => {
    fx.addBranch('branchA', { 'AGENTS.md': '# a\n' });

    const beforeTree = fx.snapshotRepoTree();
    const beforeSelection = fx.readIfExists(path.join(fx.workspaceDir, '.loadout.selection'));
    const beforeManifest = fx.readIfExists(path.join(fx.workspaceDir, '.loadout.manifest'));
    const beforeWorktrees = fs.existsSync(path.join(fx.workspaceDir, '.loadout', 'worktrees'));

    const { events } = await core(fx, { dryRun: true }).enable(SOURCE, 'branchA');
    assert.ok(eventsOfType(events, 'DRY').length > 0);

    assert.deepEqual(fx.snapshotRepoTree(), beforeTree);
    assert.equal(fx.readIfExists(path.join(fx.workspaceDir, '.loadout.selection')), beforeSelection);
    assert.equal(fx.readIfExists(path.join(fx.workspaceDir, '.loadout.manifest')), beforeManifest);
    assert.equal(fs.existsSync(path.join(fx.workspaceDir, '.loadout', 'worktrees')), beforeWorktrees);
  });

  it('skips a selected file with code NOT_GITIGNORED when no root .gitignore glob matches it, and fixGitignore + relink resolves it', async () => {
    // A plain file (no <AGENTS>/AGENTS.md placeholder) whose destRel is
    // untouched by dest_rel_for — unlike "AGENTS.md", it isn't covered by
    // the fixture's default ".claude"/"CLAUDE.md" root .gitignore patterns.
    fx.addBranch('branchA', { 'notes/readme.txt': '# notes\n' });
    const c = core(fx);
    const { events } = await c.enable(SOURCE, 'branchA', 'notes/readme.txt');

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

    const { events } = await core(fx).enable(SOURCE, 'branchA', 'AGENTS.md');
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
    // branchFiles never validates against '..' segments either. The default
    // pathRules only rename the trailing "AGENTS.md" component, so the
    // leading '..' segments survive unchanged into destRel too.
    const { events } = await c.enable(SOURCE, 'branchA', '../../escaped/AGENTS.md');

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
    // A misconfigured agentsDir (e.g. via -a) makes the "<AGENTS>" pathRule's
    // substitution alone introduce '..' into destRel, even though srcRel
    // itself (the literal "<AGENTS>/notes.txt" path looked up in the
    // worktree) has none — covers the guard's dest-side check independently
    // of the src-side one.
    const c = core(fx, { agentsDir: '../evil' });

    const { events } = await c.enable(SOURCE, 'branchA', '<AGENTS>/notes.txt');

    const skips = eventsOfType(events, 'SKIP');
    assert.equal(skips.length, 1);
    assert.equal(skips[0].code, 'OUTSIDE_ROOT');
    assert.equal(skips[0].destRel, '../evil/notes.txt');
    assert.equal(fs.existsSync(path.join(fx.repoDir, '..', 'evil')), false);
  });

  it('force overwrites an existing real file at the destination', async () => {
    fx.addBranch('branchA', { 'AGENTS.md': '# a\n' });
    fs.writeFileSync(path.join(fx.repoDir, 'CLAUDE.md'), 'real file, not ours\n');

    const { events } = await core(fx, { force: true }).enable(SOURCE, 'branchA', 'AGENTS.md');
    assert.equal(eventsOfType(events, 'SKIP').length, 0);
    assert.ok(fs.lstatSync(path.join(fx.repoDir, 'CLAUDE.md')).isSymbolicLink());
  });

  describe('multi-source', () => {
    // Two independent tooling checkouts sharing one target repoDir, each
    // with its own prefix rule — the core scenario `loadout.repos` exists for.
    function pathRulesWithPrefix(prefix: string) {
      return [
        { match: '<AGENTS>', replace: '.claude' },
        { match: 'AGENTS\\.md$', replace: 'CLAUDE.md' },
        { match: '^', replace: `${prefix}/` },
      ];
    }

    function twoSourceCore(fx: GitFixture, sourceB: string, extra: Partial<RepoSource>[] = []): LoadoutCore {
      return new LoadoutCore({
        repoRoot: fx.repoDir,
        sources: [
          { name: 'a', workspaceDir: fx.workspaceDir, pathRules: pathRulesWithPrefix('packages/a'), ...extra[0] },
          { name: 'b', workspaceDir: sourceB, pathRules: pathRulesWithPrefix('packages/b'), ...extra[1] },
        ],
      });
    }

    it('links two sources under their own prefix rule independently', async () => {
      const wsB = fx.extraWorkspace('other-tooling');
      fx.addBranch('branchA', { 'AGENTS.md': '# a\n' });
      fx.addBranchTo(wsB, 'branchB', { 'AGENTS.md': '# b\n' });

      const c = twoSourceCore(fx, wsB);
      await c.enable('a', 'branchA');
      await c.enable('b', 'branchB');

      assert.ok(fs.lstatSync(path.join(fx.repoDir, 'packages/a/CLAUDE.md')).isSymbolicLink());
      assert.ok(fs.lstatSync(path.join(fx.repoDir, 'packages/b/CLAUDE.md')).isSymbolicLink());
      assert.equal(fs.readFileSync(path.join(fx.repoDir, 'packages/a/CLAUDE.md'), 'utf8'), '# a\n');
      assert.equal(fs.readFileSync(path.join(fx.repoDir, 'packages/b/CLAUDE.md'), 'utf8'), '# b\n');
    });

    it('flags a cross-source clash naming both sources, and neither side links', async () => {
      const wsB = fx.extraWorkspace('other-tooling');
      fx.addBranch('branchA', { 'AGENTS.md': '# a\n' });
      fx.addBranchTo(wsB, 'branchB', { 'AGENTS.md': '# b\n' });

      // Same prefix rule on both sources this time, so they collide.
      const c = twoSourceCore(fx, wsB, [
        { pathRules: pathRulesWithPrefix('shared') },
        { pathRules: pathRulesWithPrefix('shared') },
      ]);
      await c.enable('a', 'branchA');
      const { events } = await c.enable('b', 'branchB');

      const conflicts = eventsOfType(events, 'CONFLICT');
      assert.equal(conflicts.length, 1);
      assert.equal(conflicts[0].destRel, 'shared/CLAUDE.md');
      const owners = conflicts[0].owners.map((o) => o.source).sort();
      assert.deepEqual(owners, ['a', 'b']);
      assert.equal(fs.existsSync(path.join(fx.repoDir, 'shared', 'CLAUDE.md')), false);
    });

    it("disabling one source's selection leaves the other source's manifest/links untouched", async () => {
      const wsB = fx.extraWorkspace('other-tooling');
      fx.addBranch('branchA', { 'AGENTS.md': '# a\n' });
      fx.addBranchTo(wsB, 'branchB', { 'AGENTS.md': '# b\n' });

      const c = twoSourceCore(fx, wsB);
      await c.enable('a', 'branchA');
      await c.enable('b', 'branchB');
      await c.disable('a', 'branchA');

      assert.equal(fs.existsSync(path.join(fx.repoDir, 'packages/a/CLAUDE.md')), false);
      assert.ok(fs.lstatSync(path.join(fx.repoDir, 'packages/b/CLAUDE.md')).isSymbolicLink());

      const status = await c.status();
      assert.ok(!status.selection.some((e) => e.source === 'a'));
      assert.ok(status.selection.some((e) => e.source === 'b'));
    });

    it('consolidate stays scoped to the one named source', async () => {
      const wsB = fx.extraWorkspace('other-tooling');
      fx.addBranch('branchA', { 'AGENTS.md': '# a\n' });
      fx.addBranchTo(wsB, 'branchB', { 'AGENTS.md': '# b\n' });

      const c = twoSourceCore(fx, wsB);
      await c.enable('a', 'branchA');
      await c.enable('b', 'branchB');

      const { events } = await c.consolidate('a', 'consolidated-a');
      const created = eventsOfType(events, 'CONSOLIDATE');
      assert.equal(created.length, 1);
      assert.equal(created[0].fileCount, 1);

      // The new branch was created in source a's checkout, not b's.
      assert.ok(refExists(fx.workspaceDir, 'consolidated-a'));
      assert.ok(!refExists(wsB, 'consolidated-a'));
    });

    it("a later pathRule redirects one skill's files without affecting siblings", async () => {
      fx.addBranch('branchA', {
        'skills/special/AGENTS.md': '# special\n',
        'skills/plain/AGENTS.md': '# plain\n',
      });
      const c = new LoadoutCore({
        repoRoot: fx.repoDir,
        sources: [
          {
            name: SOURCE,
            workspaceDir: fx.workspaceDir,
            pathRules: [
              { match: 'AGENTS\\.md$', replace: 'CLAUDE.md' },
              { match: '^', replace: 'default-dest/' },
              { match: '^default-dest/(skills/special(?:/.*)?)$', replace: 'custom-dest/$1' },
            ],
          },
        ],
      });

      await c.enable(SOURCE, 'branchA');

      assert.ok(fs.lstatSync(path.join(fx.repoDir, 'custom-dest/skills/special/CLAUDE.md')).isSymbolicLink());
      assert.ok(fs.lstatSync(path.join(fx.repoDir, 'default-dest/skills/plain/CLAUDE.md')).isSymbolicLink());
    });
  });

  describe('sourcePath', () => {
    // Mirrors GitFixture.addBranchTo, but lets content live under a custom
    // top-level directory instead of the hardcoded `repo/`.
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

    it('enable/list/link all read from a custom sourcePath instead of repo/', async () => {
      addBranchUnder(fx.workspaceDir, 'skills', 'branchA', { 'AGENTS.md': '# a\n' });
      const c = new LoadoutCore({
        repoRoot: fx.repoDir,
        sources: [
          {
            name: SOURCE,
            workspaceDir: fx.workspaceDir,
            sourcePath: 'skills',
            pathRules: [{ match: 'AGENTS\\.md$', replace: 'CLAUDE.md' }],
          },
        ],
      });

      const { entries } = await c.list(SOURCE, 'branchA');
      assert.deepEqual(entries, [{ state: 'OFF', srcRel: 'AGENTS.md', destRel: 'CLAUDE.md' }]);

      const { events } = await c.enable(SOURCE, 'branchA');
      assert.equal(eventsOfType(events, 'LINK').length, 1);
      const claude = path.join(fx.repoDir, 'CLAUDE.md');
      assert.ok(fs.lstatSync(claude).isSymbolicLink());
      assert.equal(fs.readFileSync(claude, 'utf8'), '# a\n');
    });

    it('reads from the branch root when sourcePath is "" (the loadout.repos default)', async () => {
      addBranchUnder(fx.workspaceDir, '.', 'branchA', { 'AGENTS.md': '# a\n' });
      const c = new LoadoutCore({
        repoRoot: fx.repoDir,
        sources: [
          {
            name: SOURCE,
            workspaceDir: fx.workspaceDir,
            sourcePath: '',
            pathRules: [{ match: 'AGENTS\\.md$', replace: 'CLAUDE.md' }],
          },
        ],
      });

      const { entries } = await c.list(SOURCE, 'branchA');
      assert.ok(entries.some((e) => e.state !== 'SKIP' && e.srcRel === 'AGENTS.md' && e.destRel === 'CLAUDE.md'));

      await c.enable(SOURCE, 'branchA', 'AGENTS.md');
      const claude = path.join(fx.repoDir, 'CLAUDE.md');
      assert.ok(fs.lstatSync(claude).isSymbolicLink());
      assert.equal(fs.readFileSync(claude, 'utf8'), '# a\n');
    });
  });

  describe('pathRules', () => {
    it('with pathRules: [], mirrors source paths unchanged', async () => {
      fx.addBranch('branchA', { 'AGENTS.md': '# a\n', 'skills/pdf/SKILL.md': '# pdf\n' });
      // The fixture's .gitignore only covers the default .claude/CLAUDE.md
      // destinations — with the rules disabled, destRel keeps the original
      // filenames, so they need their own gitignore coverage to link.
      fs.appendFileSync(path.join(fx.repoDir, '.gitignore'), 'AGENTS.md\nskills/\n');
      const c = new LoadoutCore({
        repoRoot: fx.repoDir,
        sources: [{ name: SOURCE, workspaceDir: fx.workspaceDir, pathRules: [] }],
      });

      const { entries } = await c.list(SOURCE, 'branchA');
      assert.deepEqual(
        entries.sort((a, b) => a.srcRel.localeCompare(b.srcRel)),
        [
          { state: 'OFF', srcRel: 'AGENTS.md', destRel: 'AGENTS.md' },
          { state: 'OFF', srcRel: 'skills/pdf/SKILL.md', destRel: 'skills/pdf/SKILL.md' },
        ]
      );

      const { events } = await c.enable(SOURCE, 'branchA');
      assert.equal(eventsOfType(events, 'LINK').length, 2);
      assert.ok(fs.lstatSync(path.join(fx.repoDir, 'AGENTS.md')).isSymbolicLink());
      assert.ok(fs.lstatSync(path.join(fx.repoDir, 'skills/pdf/SKILL.md')).isSymbolicLink());
    });

    it('also mirrors source paths unchanged when unset (no built-in default rule set)', async () => {
      fx.addBranch('branchA', { 'AGENTS.md': '# a\n' });
      fs.appendFileSync(path.join(fx.repoDir, '.gitignore'), 'AGENTS.md\n');
      const c = new LoadoutCore({
        repoRoot: fx.repoDir,
        sources: [{ name: SOURCE, workspaceDir: fx.workspaceDir }],
      });
      const { entries } = await c.list(SOURCE, 'branchA');
      assert.deepEqual(entries, [{ state: 'OFF', srcRel: 'AGENTS.md', destRel: 'AGENTS.md' }]);
    });

    it('supports a custom rule set, e.g. the <AGENTS>/AGENTS.md convention', async () => {
      fx.addBranch('branchA', { '<AGENTS>/AGENTS.md': '# a\n' });
      fs.appendFileSync(path.join(fx.repoDir, '.gitignore'), '.codex\nAGENT.md\n');
      const c = new LoadoutCore({
        repoRoot: fx.repoDir,
        sources: [
          {
            name: SOURCE,
            workspaceDir: fx.workspaceDir,
            pathRules: [
              { match: '<AGENTS>', replace: '.codex' },
              { match: 'AGENTS\\.md$', replace: 'AGENT.md' },
            ],
          },
        ],
      });
      const { entries } = await c.list(SOURCE, 'branchA');
      assert.deepEqual(entries, [{ state: 'OFF', srcRel: '<AGENTS>/AGENTS.md', destRel: '.codex/AGENT.md' }]);
    });
  });

  describe('setDestOverride', () => {
    it("fully overrides one file's destination, bypassing its pathRules entirely", async () => {
      fx.addBranch('branchA', { 'AGENTS.md': '# a\n' });
      const c = new LoadoutCore({
        repoRoot: fx.repoDir,
        sources: [
          {
            name: SOURCE,
            workspaceDir: fx.workspaceDir,
            pathRules: [
              { match: 'AGENTS\\.md$', replace: 'CLAUDE.md' },
              { match: '^', replace: 'default-dest/' },
            ],
          },
        ],
      });
      await c.enable(SOURCE, 'branchA', 'AGENTS.md');
      assert.ok(fs.lstatSync(path.join(fx.repoDir, 'default-dest/CLAUDE.md')).isSymbolicLink());

      await c.setDestOverride(SOURCE, 'branchA', 'AGENTS.md', 'bespoke/CLAUDE.md');

      assert.equal(fs.existsSync(path.join(fx.repoDir, 'default-dest/CLAUDE.md')), false);
      assert.ok(fs.lstatSync(path.join(fx.repoDir, 'bespoke/CLAUDE.md')).isSymbolicLink());

      const status = await c.status();
      const entry = status.selection.find((e) => e.srcRel === 'AGENTS.md');
      assert.equal(entry?.destOverride, 'bespoke/CLAUDE.md');
      assert.equal(entry?.destRel, 'bespoke/CLAUDE.md');
    });

    it('resolves an existing clash by moving one side out of the way', async () => {
      fx.addBranch('branchA', { 'AGENTS.md': '# a\n' });
      fx.addBranch('branchB', { 'AGENTS.md': '# b\n' });
      const c = core(fx);
      await c.enable(SOURCE, 'branchA', 'AGENTS.md');
      await c.enable(SOURCE, 'branchB', 'AGENTS.md');
      assert.deepEqual((await c.status()).clashes, ['CLAUDE.md']);

      await c.setDestOverride(SOURCE, 'branchB', 'AGENTS.md', 'moved/CLAUDE.md');

      const status = await c.status();
      assert.deepEqual(status.clashes, []);
      assert.ok(fs.lstatSync(path.join(fx.repoDir, 'CLAUDE.md')).isSymbolicLink());
      assert.ok(fs.lstatSync(path.join(fx.repoDir, 'moved', 'CLAUDE.md')).isSymbolicLink());
    });

    it('creates a new clash when overridden onto an already-occupied destination', async () => {
      fx.addBranch('branchA', { 'AGENTS.md': '# a\n', 'other.txt': '# other\n' });
      const c = core(fx);
      await c.enable(SOURCE, 'branchA', 'AGENTS.md');
      await c.enable(SOURCE, 'branchA', 'other.txt');
      await c.fixGitignore(['other.txt']);
      await c.link();
      assert.ok(fs.lstatSync(path.join(fx.repoDir, 'other.txt')).isSymbolicLink());

      const { events } = await c.setDestOverride(SOURCE, 'branchA', 'other.txt', 'CLAUDE.md');
      assert.equal(eventsOfType(events, 'CONFLICT').length, 1);
      assert.deepEqual((await c.status()).clashes, ['CLAUDE.md']);
    });

    it('clearing an override (undefined) resets the file to its default destination', async () => {
      fx.addBranch('branchA', { 'AGENTS.md': '# a\n' });
      const c = core(fx);
      await c.enable(SOURCE, 'branchA', 'AGENTS.md');
      await c.setDestOverride(SOURCE, 'branchA', 'AGENTS.md', 'bespoke/CLAUDE.md');
      await c.setDestOverride(SOURCE, 'branchA', 'AGENTS.md', undefined);

      assert.equal(fs.existsSync(path.join(fx.repoDir, 'bespoke', 'CLAUDE.md')), false);
      assert.ok(fs.lstatSync(path.join(fx.repoDir, 'CLAUDE.md')).isSymbolicLink());
    });
  });
});

describe('LoadoutCore#listBranches branchFilter', function () {
  this.timeout(20000);

  let fx: GitFixture;
  beforeEach(() => { fx = new GitFixture(); });
  afterEach(() => fx.cleanup());

  function coreWithFilter(branchFilter: RepoSource['branchFilter']): LoadoutCore {
    return new LoadoutCore({
      repoRoot: fx.repoDir,
      sources: [{ name: SOURCE, workspaceDir: fx.workspaceDir, branchFilter }],
    });
  }

  it('narrows the branch list to a source\'s configured branchFilter', async () => {
    fx.addBranch('release/1.0', { 'AGENTS.md': '# a\n' });
    fx.addBranch('release/2.0', { 'AGENTS.md': '# a\n' });
    fx.addBranch('dependabot/npm/foo', { 'AGENTS.md': '# a\n' });

    const branches = await coreWithFilter({ include: ['^(primary|release/.*)$'], exclude: ['1\\.0$'] }).listBranches(SOURCE);
    assert.deepEqual(branches, ['primary', 'release/2.0']);
  });

  it('lists every branch when no branchFilter is configured', async () => {
    fx.addBranch('release/1.0', { 'AGENTS.md': '# a\n' });
    const branches = await coreWithFilter(undefined).listBranches(SOURCE);
    assert.deepEqual(branches, ['primary', 'release/1.0']);
  });
});
