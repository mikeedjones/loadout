import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { GitFixture } from '../../test/gitFixture';
import { resolveTarget } from './resolveTarget';

describe('resolveTarget', () => {
  let fx: GitFixture;
  beforeEach(() => { fx = new GitFixture(); });
  afterEach(() => fx.cleanup());

  it('cfgWorkspace wins outright regardless of anything else', async () => {
    fx.addBranch('branchA', { 'AGENTS.md': '# a\n' });
    const target = await resolveTarget({
      cfgRepo: '',
      cfgWorkspace: '/some/explicit/workspace',
      folders: [fx.workspaceDir, fx.repoDir],
    });
    assert.equal(target.workspaceDir, '/some/explicit/workspace');
    // repoRoot is unaffected by cfgWorkspace and falls through the rest of
    // the chain: no cfgRepo, no nesting match here, so folders[0].
    assert.equal(target.repoRoot, fx.workspaceDir);
  });

  it('picks a nested `<folder>/llm-workspace` git repo and derives repoRoot from the containing folder', async () => {
    // fx.root/llm-workspace (== fx.workspaceDir) is a git repo nested under
    // fx.root, mirroring the common "open your project, tooling repo checked
    // out inside it" layout.
    const target = await resolveTarget({
      cfgRepo: '',
      cfgWorkspace: '',
      folders: [fx.root],
    });
    assert.equal(target.workspaceDir, fx.workspaceDir);
    assert.equal(target.repoRoot, fx.root);
  });

  it('checks a nested `<cfgRepo>/llm-workspace` git repo too, ahead of folders', async () => {
    const otherFolder = fs.mkdtempSync(path.join(os.tmpdir(), 'other-folder-'));
    try {
      const target = await resolveTarget({
        cfgRepo: fx.root,
        cfgWorkspace: '',
        folders: [otherFolder],
      });
      assert.equal(target.workspaceDir, fx.workspaceDir);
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
      folders: [fx.repoDir, fx.workspaceDir],
    });
    assert.equal(target.workspaceDir, fx.workspaceDir);
    assert.equal(target.repoRoot, fx.repoDir);
  });

  it('falls back to a folder with a bare .git when no structural match exists', async () => {
    const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'plain-'));
    try {
      const target = await resolveTarget({
        cfgRepo: '',
        cfgWorkspace: '',
        folders: [plain, fx.repoDir],
      });
      assert.equal(target.workspaceDir, fx.repoDir);
      assert.equal(target.repoRoot, plain);
    } finally {
      fs.rmSync(plain, { recursive: true, force: true });
    }
  });

  it('falls back to folders[0] when nothing matches', async () => {
    const a = fs.mkdtempSync(path.join(os.tmpdir(), 'nomatch-a-'));
    const b = fs.mkdtempSync(path.join(os.tmpdir(), 'nomatch-b-'));
    try {
      const target = await resolveTarget({ cfgRepo: '', cfgWorkspace: '', folders: [a, b] });
      assert.equal(target.workspaceDir, a);
      assert.equal(target.repoRoot, a);
    } finally {
      fs.rmSync(a, { recursive: true, force: true });
      fs.rmSync(b, { recursive: true, force: true });
    }
  });

  it('returns undefined for both when folders is empty and nothing is configured', async () => {
    const target = await resolveTarget({ cfgRepo: '', cfgWorkspace: '', folders: [] });
    assert.equal(target.workspaceDir, undefined);
    assert.equal(target.repoRoot, undefined);
  });

  it('repoRoot priority: cfgRepo wins over nesting-derived root wins over folders[0]', async () => {
    // cfgRepo wins outright.
    const withCfgRepo = await resolveTarget({
      cfgRepo: '/explicit/repo/root',
      cfgWorkspace: '',
      folders: [fx.root],
    });
    assert.equal(withCfgRepo.repoRoot, '/explicit/repo/root');
    // Nesting-derived root wins over plain folders[0] when no cfgRepo.
    const withNesting = await resolveTarget({
      cfgRepo: '',
      cfgWorkspace: '',
      folders: [fx.root],
    });
    assert.equal(withNesting.repoRoot, fx.root);
    // No cfgRepo and no nesting match: falls back to folders[0].
    const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'repo-root-fallback-'));
    try {
      const noMatch = await resolveTarget({ cfgRepo: '', cfgWorkspace: '', folders: [plain] });
      assert.equal(noMatch.repoRoot, plain);
    } finally {
      fs.rmSync(plain, { recursive: true, force: true });
    }
  });
});
