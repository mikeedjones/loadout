import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { GitFixture } from '../../test/gitFixture';
import { looksLikeRemoteUrl, parseCfgRepos, resolveTarget, slugForCloneUrl } from './resolveTarget';

function firstWorkspaceDir(target: Awaited<ReturnType<typeof resolveTarget>>): string | undefined {
  return target.sources[0]?.workspaceDir;
}

describe('resolveTarget', () => {
  let fx: GitFixture;
  beforeEach(() => { fx = new GitFixture(); });
  afterEach(() => fx.cleanup());

  it('picks a nested `<folder>/loadout` git repo and derives repoRoot from the containing folder', async () => {
    // fx.root/loadout (== fx.workspaceDir) is a git repo nested under
    // fx.root, mirroring the common "open your project, tooling repo checked
    // out inside it" layout.
    const target = await resolveTarget({ cfgRepos: [], folders: [fx.root] });
    assert.equal(firstWorkspaceDir(target), fx.workspaceDir);
    assert.equal(target.repoRoot, fx.root);
  });

  it('falls back to a folder that structurally looks like a tooling repo', async () => {
    fx.addBranch('branchA', { 'AGENTS.md': '# a\n' });
    // fx.workspaceDir has a branch with a root repo/ dir, but is not nested
    // under any of the given folders, so nesting doesn't match; it should
    // still be picked directly via looksLikeToolingRepo.
    const target = await resolveTarget({ cfgRepos: [], folders: [fx.repoDir, fx.workspaceDir] });
    assert.equal(firstWorkspaceDir(target), fx.workspaceDir);
    assert.equal(target.repoRoot, fx.repoDir);
  });

  it('falls back to a folder with a bare .git when no structural match exists', async () => {
    const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'plain-'));
    try {
      const target = await resolveTarget({ cfgRepos: [], folders: [plain, fx.repoDir] });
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
      const target = await resolveTarget({ cfgRepos: [], folders: [a, b] });
      assert.equal(firstWorkspaceDir(target), a);
      assert.equal(target.repoRoot, a);
    } finally {
      fs.rmSync(a, { recursive: true, force: true });
      fs.rmSync(b, { recursive: true, force: true });
    }
  });

  it('returns no sources and an undefined repoRoot when folders is empty and nothing is configured', async () => {
    const target = await resolveTarget({ cfgRepos: [], folders: [] });
    assert.deepEqual(target.sources, []);
    assert.equal(target.repoRoot, undefined);
  });

  it('repoRoot priority: nesting-derived root wins over folders[0]', async () => {
    const withNesting = await resolveTarget({ cfgRepos: [], folders: [fx.root] });
    assert.equal(withNesting.repoRoot, fx.root);
    // No nesting match: falls back to folders[0].
    const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'repo-root-fallback-'));
    try {
      const noMatch = await resolveTarget({ cfgRepos: [], folders: [plain] });
      assert.equal(noMatch.repoRoot, plain);
    } finally {
      fs.rmSync(plain, { recursive: true, force: true });
    }
  });

  describe('cfgRepos (multi-repo config)', () => {
    it('maps each entry to a RepoSource, resolving a relative repo path against folders[0]', async () => {
      const target = await resolveTarget({
        cfgRepos: [
          { name: 'backend', repo: fx.workspaceDir, destPrefix: 'packages/backend' },
          { name: 'frontend', repo: 'relative-tooling-dir', destPrefix: 'packages/frontend' },
        ],
        folders: [fx.root],
      });
      assert.equal(target.sources.length, 2);
      assert.deepEqual(target.sources[0], {
        name: 'backend',
        workspaceDir: fx.workspaceDir,
        sourcePath: '',
        destPrefix: 'packages/backend',
        pathOverrides: undefined,
      });
      assert.equal(target.sources[1].workspaceDir, path.resolve(fx.root, 'relative-tooling-dir'));
    });

    it('passes pathOverrides through unchanged', async () => {
      const overrides = [{ match: 'skills/foo', destPrefix: 'custom/foo' }];
      const target = await resolveTarget({
        cfgRepos: [{ name: 'repo', repo: fx.workspaceDir, pathOverrides: overrides }],
        folders: [fx.root],
      });
      assert.deepEqual(target.sources[0].pathOverrides, overrides);
    });

    it('passes a custom sourcePath through', async () => {
      const target = await resolveTarget({
        cfgRepos: [{ name: 'repo', repo: fx.workspaceDir, sourcePath: 'skills' }],
        folders: [fx.root],
      });
      assert.equal(target.sources[0].sourcePath, 'skills');
    });

    it('defaults sourcePath to the branch root ("") when not set', async () => {
      const target = await resolveTarget({
        cfgRepos: [{ name: 'repo', repo: fx.workspaceDir }],
        folders: [fx.root],
      });
      assert.equal(target.sources[0].sourcePath, '');
    });

    it('passes a custom rename mapping through, omitting it when unset', async () => {
      const target = await resolveTarget({
        cfgRepos: [
          { name: 'plain', repo: fx.workspaceDir },
          { name: 'no-rename', repo: fx.workspaceDir, rename: {} },
        ],
        folders: [fx.root],
      });
      assert.equal(target.sources[0].rename, undefined);
      assert.deepEqual(target.sources[1].rename, {});
    });

    it('reports an error and no sources on a duplicate name', async () => {
      const target = await resolveTarget({
        cfgRepos: [
          { name: 'dup', repo: fx.workspaceDir },
          { name: 'dup', repo: fx.repoDir },
        ],
        folders: [fx.root],
      });
      assert.deepEqual(target.sources, []);
      assert.match(target.error || '', /duplicate/);
    });

    it('takes over entirely from auto-detection when non-empty', async () => {
      const target = await resolveTarget({
        cfgRepos: [{ name: 'only', repo: fx.workspaceDir }],
        folders: [fx.root],
      });
      assert.equal(target.sources.length, 1);
      assert.equal(target.sources[0].workspaceDir, fx.workspaceDir);
    });

    it('reports an error and no sources when repo is empty', async () => {
      const target = await resolveTarget({
        cfgRepos: [{ name: 'blank', repo: '' }],
        folders: [fx.root],
      });
      assert.deepEqual(target.sources, []);
      assert.match(target.error || '', /"blank".*must set repo/);
    });

    it('resolves a remote-url repo under cloneCacheDir and carries remoteUrl', async () => {
      const url = 'https://example.com/org/skills.git';
      const target = await resolveTarget({
        cfgRepos: [{ name: 'remote', repo: url }],
        folders: [fx.root],
        cloneCacheDir: '/cache',
      });
      assert.deepEqual(target.sources, [
        {
          name: 'remote',
          workspaceDir: path.join('/cache', slugForCloneUrl(url)),
          remoteUrl: url,
          sourcePath: '',
          destPrefix: undefined,
          pathOverrides: undefined,
        },
      ]);
    });

    it('reports an error when a remote-url repo has no cloneCacheDir available', async () => {
      const target = await resolveTarget({
        cfgRepos: [{ name: 'remote', repo: 'https://example.com/org/skills.git' }],
        folders: [fx.root],
      });
      assert.deepEqual(target.sources, []);
      assert.match(target.error || '', /"remote".*clone cache directory/);
    });
  });
});

describe('looksLikeRemoteUrl', () => {
  it('recognizes URL-scheme forms', () => {
    assert.equal(looksLikeRemoteUrl('https://github.com/org/repo.git'), true);
    assert.equal(looksLikeRemoteUrl('ssh://git@github.com/org/repo.git'), true);
    assert.equal(looksLikeRemoteUrl('git://github.com/org/repo.git'), true);
  });

  it('recognizes scp-like ssh syntax', () => {
    assert.equal(looksLikeRemoteUrl('git@github.com:org/repo.git'), true);
  });

  it('does not misdetect local paths', () => {
    assert.equal(looksLikeRemoteUrl('/abs/path/to/repo'), false);
    assert.equal(looksLikeRemoteUrl('relative/path'), false);
    assert.equal(looksLikeRemoteUrl(''), false);
    assert.equal(looksLikeRemoteUrl('C:\\Users\\me\\repo'), false);
  });
});

describe('slugForCloneUrl', () => {
  it('is deterministic', () => {
    const url = 'https://github.com/org/repo.git';
    assert.equal(slugForCloneUrl(url), slugForCloneUrl(url));
  });

  it('differs for different urls, even scp-like vs https for "the same" repo', () => {
    const a = slugForCloneUrl('https://github.com/org/repo.git');
    const b = slugForCloneUrl('git@github.com:org/repo.git');
    const c = slugForCloneUrl('https://example.com/org/other.git');
    assert.notEqual(a, b);
    assert.notEqual(a, c);
  });

  it('is filesystem-safe across exotic inputs', () => {
    const inputs = [
      'https://github.com/org/repo.git',
      'ssh://git@example.com:2222/org/repo.git',
      `https://example.com/${'a'.repeat(300)}.git`,
      'git@host.com:org/repo..name.git',
    ];
    for (const url of inputs) {
      assert.match(slugForCloneUrl(url), /^[a-zA-Z0-9-]+$/);
    }
  });
});

describe('parseCfgRepos', () => {
  it('drops entries missing name or repo', () => {
    const parsed = parseCfgRepos([
      { name: 'ok', repo: '/a' },
      { name: 'no-repo' },
      { repo: '/b' },
      null,
      'not-an-object',
    ]);
    assert.deepEqual(parsed, [
      { name: 'ok', repo: '/a', sourcePath: undefined, rename: undefined, destPrefix: undefined, pathOverrides: undefined },
    ]);
  });

  it('passes optional string fields through when present', () => {
    const parsed = parseCfgRepos([
      { name: 'repo', repo: '/a', sourcePath: 'skills', rename: { '<AGENTS>': '.agents' }, destPrefix: 'packages/repo' },
    ]);
    assert.deepEqual(parsed[0], {
      name: 'repo',
      repo: '/a',
      sourcePath: 'skills',
      rename: { '<AGENTS>': '.agents' },
      destPrefix: 'packages/repo',
      pathOverrides: undefined,
    });
  });

  it('accepts an empty rename mapping', () => {
    const parsed = parseCfgRepos([{ name: 'repo', repo: '/a', rename: {} }]);
    assert.deepEqual(parsed[0].rename, {});
  });

  it('drops rename when it is not a plain string-to-string object', () => {
    assert.equal(parseCfgRepos([{ name: 'repo', repo: '/a', rename: 'nope' }])[0].rename, undefined);
    assert.equal(parseCfgRepos([{ name: 'repo', repo: '/a', rename: [] }])[0].rename, undefined);
    assert.equal(parseCfgRepos([{ name: 'repo', repo: '/a', rename: { a: 1 } }])[0].rename, undefined);
    assert.equal(parseCfgRepos([{ name: 'repo', repo: '/a', rename: null }])[0].rename, undefined);
  });

  it('ignores non-string optional fields', () => {
    const parsed = parseCfgRepos([{ name: 'repo', repo: '/a', destPrefix: 42 }]);
    assert.equal(parsed[0].destPrefix, undefined);
  });

  it('passes pathOverrides through when it is an array', () => {
    const overrides = [{ match: 'skills/foo', destPrefix: 'custom/foo' }];
    const parsed = parseCfgRepos([{ name: 'repo', repo: '/a', pathOverrides: overrides }]);
    assert.deepEqual(parsed[0].pathOverrides, overrides);
  });

  it('drops pathOverrides when it is not an array', () => {
    const parsed = parseCfgRepos([{ name: 'repo', repo: '/a', pathOverrides: 'nope' }]);
    assert.equal(parsed[0].pathOverrides, undefined);
  });
});
