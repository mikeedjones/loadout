import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { GitFixture } from '../../test/gitFixture';
import { parseCfgRepos, resolveTarget } from './resolveTarget';

function firstWorkspaceDir(target: Awaited<ReturnType<typeof resolveTarget>>): string | undefined {
  return target.sources[0]?.workspaceDir;
}

describe('resolveTarget', () => {
  let fx: GitFixture;
  beforeEach(() => { fx = new GitFixture(); });
  afterEach(() => fx.cleanup());

  it('cfgWorkspace wins outright regardless of anything else', async () => {
    fx.addBranch('branchA', { 'AGENTS.md': '# a\n' });
    const target = await resolveTarget({
      cfgRepo: '',
      cfgWorkspace: '/some/explicit/workspace',
      cfgRepos: [],
      folders: [fx.workspaceDir, fx.repoDir],
    });
    assert.equal(firstWorkspaceDir(target), '/some/explicit/workspace');
    // repoRoot is unaffected by cfgWorkspace and falls through the rest of
    // the chain: no cfgRepo, no nesting match here, so folders[0].
    assert.equal(target.repoRoot, fx.workspaceDir);
  });

  it('picks a nested `<folder>/loadout` git repo and derives repoRoot from the containing folder', async () => {
    // fx.root/loadout (== fx.workspaceDir) is a git repo nested under
    // fx.root, mirroring the common "open your project, tooling repo checked
    // out inside it" layout.
    const target = await resolveTarget({
      cfgRepo: '',
      cfgWorkspace: '',
      cfgRepos: [],
      folders: [fx.root],
    });
    assert.equal(firstWorkspaceDir(target), fx.workspaceDir);
    assert.equal(target.repoRoot, fx.root);
  });

  it('checks a nested `<cfgRepo>/loadout` git repo too, ahead of folders', async () => {
    const otherFolder = fs.mkdtempSync(path.join(os.tmpdir(), 'other-folder-'));
    try {
      const target = await resolveTarget({
        cfgRepo: fx.root,
        cfgWorkspace: '',
        cfgRepos: [],
        folders: [otherFolder],
      });
      assert.equal(firstWorkspaceDir(target), fx.workspaceDir);
      assert.equal(target.repoRoot, fx.root);
    } finally {
      fs.rmSync(otherFolder, { recursive: true, force: true });
    }
  });

  it('falls back to a folder that structurally looks like a tooling repo', async () => {
    fx.addBranch('branchA', { 'AGENTS.md': '# a\n' });
    // fx.workspaceDir has a branch with a root repo/ dir, but is not nested
    // under any of the given folders, so nesting doesn't match; it should
    // still be picked directly via looksLikeToolingRepo.
    const target = await resolveTarget({
      cfgRepo: '',
      cfgWorkspace: '',
      cfgRepos: [],
      folders: [fx.repoDir, fx.workspaceDir],
    });
    assert.equal(firstWorkspaceDir(target), fx.workspaceDir);
    assert.equal(target.repoRoot, fx.repoDir);
  });

  it('falls back to a folder with a bare .git when no structural match exists', async () => {
    const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'plain-'));
    try {
      const target = await resolveTarget({
        cfgRepo: '',
        cfgWorkspace: '',
        cfgRepos: [],
        folders: [plain, fx.repoDir],
      });
      assert.equal(firstWorkspaceDir(target), fx.repoDir);
      assert.equal(target.repoRoot, plain);
    } finally {
      fs.rmSync(plain, { recursive: true, force: true });
    }
  });

  it('falls back to folders[0] when nothing matches', async () => {
    const a = fs.mkdtempSync(path.join(os.tmpdir(), 'nomatch-a-'));
    const b = fs.mkdtempSync(path.join(os.tmpdir(), 'nomatch-b-'));
    try {
      const target = await resolveTarget({ cfgRepo: '', cfgWorkspace: '', cfgRepos: [], folders: [a, b] });
      assert.equal(firstWorkspaceDir(target), a);
      assert.equal(target.repoRoot, a);
    } finally {
      fs.rmSync(a, { recursive: true, force: true });
      fs.rmSync(b, { recursive: true, force: true });
    }
  });

  it('returns no sources and an undefined repoRoot when folders is empty and nothing is configured', async () => {
    const target = await resolveTarget({ cfgRepo: '', cfgWorkspace: '', cfgRepos: [], folders: [] });
    assert.deepEqual(target.sources, []);
    assert.equal(target.repoRoot, undefined);
  });

  it('repoRoot priority: cfgRepo wins over nesting-derived root wins over folders[0]', async () => {
    // cfgRepo wins outright.
    const withCfgRepo = await resolveTarget({
      cfgRepo: '/explicit/repo/root',
      cfgWorkspace: '',
      cfgRepos: [],
      folders: [fx.root],
    });
    assert.equal(withCfgRepo.repoRoot, '/explicit/repo/root');
    // Nesting-derived root wins over plain folders[0] when no cfgRepo.
    const withNesting = await resolveTarget({
      cfgRepo: '',
      cfgWorkspace: '',
      cfgRepos: [],
      folders: [fx.root],
    });
    assert.equal(withNesting.repoRoot, fx.root);
    // No cfgRepo and no nesting match: falls back to folders[0].
    const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'repo-root-fallback-'));
    try {
      const noMatch = await resolveTarget({ cfgRepo: '', cfgWorkspace: '', cfgRepos: [], folders: [plain] });
      assert.equal(noMatch.repoRoot, plain);
    } finally {
      fs.rmSync(plain, { recursive: true, force: true });
    }
  });

  describe('cfgRepos (multi-repo config)', () => {
    it('maps each entry to a RepoSource, resolving a relative workspaceRoot against folders[0]', async () => {
      const target = await resolveTarget({
        cfgRepo: '',
        cfgWorkspace: '',
        cfgRepos: [
          { name: 'backend', workspaceRoot: fx.workspaceDir, destPrefix: 'packages/backend' },
          { name: 'frontend', workspaceRoot: 'relative-tooling-dir', destPrefix: 'packages/frontend' },
        ],
        folders: [fx.root],
      });
      assert.equal(target.sources.length, 2);
      assert.deepEqual(target.sources[0], {
        name: 'backend',
        workspaceDir: fx.workspaceDir,
        destPrefix: 'packages/backend',
        agentsDir: undefined,
        agentsMdFile: undefined,
        pathOverrides: undefined,
      });
      assert.equal(target.sources[1].workspaceDir, path.resolve(fx.root, 'relative-tooling-dir'));
    });

    it('passes pathOverrides through unchanged', async () => {
      const overrides = [{ match: 'skills/foo', destPrefix: 'custom/foo' }];
      const target = await resolveTarget({
        cfgRepo: '',
        cfgWorkspace: '',
        cfgRepos: [{ name: 'repo', workspaceRoot: fx.workspaceDir, pathOverrides: overrides }],
        folders: [fx.root],
      });
      assert.deepEqual(target.sources[0].pathOverrides, overrides);
    });

    it('reports an error and no sources on a duplicate name', async () => {
      const target = await resolveTarget({
        cfgRepo: '',
        cfgWorkspace: '',
        cfgRepos: [
          { name: 'dup', workspaceRoot: fx.workspaceDir },
          { name: 'dup', workspaceRoot: fx.repoDir },
        ],
        folders: [fx.root],
      });
      assert.deepEqual(target.sources, []);
      assert.match(target.error || '', /duplicate/);
    });

    it('takes over entirely from cfgWorkspace/auto-detection when non-empty', async () => {
      const target = await resolveTarget({
        cfgRepo: '',
        cfgWorkspace: '/should/be/ignored',
        cfgRepos: [{ name: 'only', workspaceRoot: fx.workspaceDir }],
        folders: [fx.root],
      });
      assert.equal(target.sources.length, 1);
      assert.equal(target.sources[0].workspaceDir, fx.workspaceDir);
    });
  });
});

describe('parseCfgRepos', () => {
  it('drops entries missing name or workspaceRoot', () => {
    const parsed = parseCfgRepos([
      { name: 'ok', workspaceRoot: '/a' },
      { name: 'no-root' },
      { workspaceRoot: '/b' },
      null,
      'not-an-object',
    ]);
    assert.deepEqual(parsed, [
      { name: 'ok', workspaceRoot: '/a', destPrefix: undefined, agentsDir: undefined, agentsMdFile: undefined, pathOverrides: undefined },
    ]);
  });

  it('passes optional string fields through when present', () => {
    const parsed = parseCfgRepos([
      { name: 'repo', workspaceRoot: '/a', destPrefix: 'packages/repo', agentsDir: '.agents', agentsMdFile: 'AGENTS.md' },
    ]);
    assert.deepEqual(parsed[0], {
      name: 'repo',
      workspaceRoot: '/a',
      destPrefix: 'packages/repo',
      agentsDir: '.agents',
      agentsMdFile: 'AGENTS.md',
      pathOverrides: undefined,
    });
  });

  it('ignores non-string optional fields', () => {
    const parsed = parseCfgRepos([{ name: 'repo', workspaceRoot: '/a', destPrefix: 42 }]);
    assert.equal(parsed[0].destPrefix, undefined);
  });

  it('passes pathOverrides through when it is an array', () => {
    const overrides = [{ match: 'skills/foo', destPrefix: 'custom/foo' }];
    const parsed = parseCfgRepos([{ name: 'repo', workspaceRoot: '/a', pathOverrides: overrides }]);
    assert.deepEqual(parsed[0].pathOverrides, overrides);
  });

  it('drops pathOverrides when it is not an array', () => {
    const parsed = parseCfgRepos([{ name: 'repo', workspaceRoot: '/a', pathOverrides: 'nope' }]);
    assert.equal(parsed[0].pathOverrides, undefined);
  });
});
