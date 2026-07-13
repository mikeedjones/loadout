import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { GitFixture } from '../../test/gitFixture';
import { looksLikeToolingRepo } from './detect';

describe('looksLikeToolingRepo', () => {
  let fx: GitFixture;
  beforeEach(() => { fx = new GitFixture(); });
  afterEach(() => fx.cleanup());

  it('is true when a branch has a root repo/ dir', async () => {
    fx.addBranch('branchA', { 'AGENTS.md': '# a\n' });
    assert.equal(await looksLikeToolingRepo(fx.workspaceDir), true);
  });

  it('is false for a git repo with no branch containing repo/', async () => {
    assert.equal(await looksLikeToolingRepo(fx.workspaceDir), false);
  });

  it('is false for a non-git directory', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'not-git-'));
    try {
      assert.equal(await looksLikeToolingRepo(dir), false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('is false for the target repo itself (no repo/ tree of its own)', async () => {
    assert.equal(await looksLikeToolingRepo(fx.repoDir), false);
  });
});
