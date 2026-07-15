import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { GitFixture } from '../../test/gitFixture';
import { setDebugLogger } from './gitPlumbing';
import { looksLikeRemoteUrl, parseCfgRepos, resolveTarget, slugForCloneUrl } from './resolveTarget';

function sh(cmd: string, args: string[], cwd: string): void {
  const res = spawnSync(cmd, args, { cwd });
  if (res.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed: ${res.stderr}`);
}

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
          { name: 'backend', repo: fx.workspaceDir, pathRules: [{ match: '^', replace: 'packages/backend/' }] },
          { name: 'frontend', repo: 'relative-tooling-dir', pathRules: [{ match: '^', replace: 'packages/frontend/' }] },
        ],
        folders: [fx.root],
      });
      assert.equal(target.sources.length, 2);
      assert.deepEqual(target.sources[0], {
        name: 'backend',
        workspaceDir: fx.workspaceDir,
        sourcePath: '',
        pathRules: [{ match: '^', replace: 'packages/backend/' }],
        branchFilter: undefined,
      });
      assert.equal(target.sources[1].workspaceDir, path.resolve(fx.root, 'relative-tooling-dir'));
    });

    it('passes pathRules through unchanged', async () => {
      const rules = [{ match: '^skills/foo', replace: 'custom/foo' }];
      const target = await resolveTarget({
        cfgRepos: [{ name: 'repo', repo: fx.workspaceDir, pathRules: rules }],
        folders: [fx.root],
      });
      assert.deepEqual(target.sources[0].pathRules, rules);
    });

    it('reports an error and no sources when a pathRules match is not a valid regex', async () => {
      const target = await resolveTarget({
        cfgRepos: [{ name: 'repo', repo: fx.workspaceDir, pathRules: [{ match: '(unclosed', replace: 'x' }] }],
        folders: [fx.root],
      });
      assert.deepEqual(target.sources, []);
      assert.match(target.error || '', /"repo".*invalid pathRules match/);
    });

    it('passes branchFilter through unchanged', async () => {
      const branchFilter = { include: ['^release/'], exclude: ['-wip$'] };
      const target = await resolveTarget({
        cfgRepos: [{ name: 'repo', repo: fx.workspaceDir, branchFilter }],
        folders: [fx.root],
      });
      assert.deepEqual(target.sources[0].branchFilter, branchFilter);
    });

    it('reports an error and no sources when a branchFilter include pattern is not a valid regex', async () => {
      const target = await resolveTarget({
        cfgRepos: [{ name: 'repo', repo: fx.workspaceDir, branchFilter: { include: ['(unclosed'] } }],
        folders: [fx.root],
      });
      assert.deepEqual(target.sources, []);
      assert.match(target.error || '', /"repo".*invalid branchFilter include pattern/);
    });

    it('reports an error and no sources when a branchFilter exclude pattern is not a valid regex', async () => {
      const target = await resolveTarget({
        cfgRepos: [{ name: 'repo', repo: fx.workspaceDir, branchFilter: { exclude: ['(unclosed'] } }],
        folders: [fx.root],
      });
      assert.deepEqual(target.sources, []);
      assert.match(target.error || '', /"repo".*invalid branchFilter exclude pattern/);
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

    it('passes a custom pathRules list through, omitting it when unset', async () => {
      const target = await resolveTarget({
        cfgRepos: [
          { name: 'plain', repo: fx.workspaceDir },
          { name: 'no-rename', repo: fx.workspaceDir, pathRules: [] },
        ],
        folders: [fx.root],
      });
      assert.equal(target.sources[0].pathRules, undefined);
      assert.deepEqual(target.sources[1].pathRules, []);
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

    it('never shells out to git to auto-detect an open folder once loadout.repos is configured', async () => {
      // fx.repoDir is a plain git repo with several branches. A previous
      // version of resolveTarget always content-scanned every open folder
      // (one `git ls-tree` per branch) looking for a workspaceDir it would
      // then discard, since cfgRepos takes over sources entirely — a
      // pathological cost on a folder with hundreds/thousands of branches
      // (e.g. a large work monorepo opened alongside an unrelated
      // loadout.repos-configured tooling repo). Locks in that no git-based
      // auto-detection of any kind runs in this path.
      for (const name of ['branch-a', 'branch-b', 'branch-c']) {
        sh('git', ['checkout', '-q', '-b', name], fx.repoDir);
        sh('git', ['commit', '-q', '--allow-empty', '-m', name], fx.repoDir);
      }

      const calls: string[] = [];
      setDebugLogger((msg) => calls.push(msg));
      try {
        await resolveTarget({ cfgRepos: [{ name: 'x', repo: fx.workspaceDir }], folders: [fx.repoDir] });
      } finally {
        setDebugLogger(undefined);
      }

      assert.equal(calls.some((c) => c.includes(fx.repoDir)), false);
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
          pathRules: undefined,
          branchFilter: undefined,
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
      { name: 'ok', repo: '/a', sourcePath: undefined, pathRules: undefined, branchFilter: undefined },
    ]);
  });

  it('passes optional string fields through when present', () => {
    const parsed = parseCfgRepos([
      {
        name: 'repo',
        repo: '/a',
        sourcePath: 'skills',
        pathRules: [{ match: '<AGENTS>', replace: '.agents' }],
        branchFilter: { include: ['^release/'], exclude: ['-wip$'] },
      },
    ]);
    assert.deepEqual(parsed[0], {
      name: 'repo',
      repo: '/a',
      sourcePath: 'skills',
      pathRules: [{ match: '<AGENTS>', replace: '.agents' }],
      branchFilter: { include: ['^release/'], exclude: ['-wip$'] },
    });
  });

  it('accepts an empty pathRules list', () => {
    const parsed = parseCfgRepos([{ name: 'repo', repo: '/a', pathRules: [] }]);
    assert.deepEqual(parsed[0].pathRules, []);
  });

  it('drops pathRules when it is not an array of {match, replace} objects', () => {
    assert.equal(parseCfgRepos([{ name: 'repo', repo: '/a', pathRules: 'nope' }])[0].pathRules, undefined);
    assert.equal(parseCfgRepos([{ name: 'repo', repo: '/a', pathRules: {} }])[0].pathRules, undefined);
    assert.equal(parseCfgRepos([{ name: 'repo', repo: '/a', pathRules: [{ match: 'x' }] }])[0].pathRules, undefined);
    assert.equal(parseCfgRepos([{ name: 'repo', repo: '/a', pathRules: [{ match: 1, replace: 'x' }] }])[0].pathRules, undefined);
    assert.equal(parseCfgRepos([{ name: 'repo', repo: '/a', pathRules: null }])[0].pathRules, undefined);
  });

  it('ignores non-string sourcePath', () => {
    const parsed = parseCfgRepos([{ name: 'repo', repo: '/a', sourcePath: 42 }]);
    assert.equal(parsed[0].sourcePath, undefined);
  });
});
