import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as util from 'node:util';
import { GitFixture } from '../../test/gitFixture';
import { gitClone, gitFetch, listAllBranchRefs, refExists } from './gitPlumbing';

const execFileAsync = util.promisify(execFile);

describe('gitClone', () => {
  let fx: GitFixture;
  let dest: string;
  beforeEach(() => {
    fx = new GitFixture();
    dest = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gitclone-dest-')), 'nested', 'dest');
  });
  afterEach(() => {
    fx.cleanup();
    fs.rmSync(path.dirname(path.dirname(dest)), { recursive: true, force: true });
  });

  it('clones a local repo into dest, creating parent directories', async () => {
    await gitClone(fx.workspaceDir, dest);
    assert.equal(fs.existsSync(path.join(dest, '.git')), true);
    assert.equal(fs.readFileSync(path.join(dest, 'README.md'), 'utf8'), '# fixture\n');
  });

  it('clones from a file:// URL against the same local repo', async () => {
    await gitClone(`file://${fx.workspaceDir}`, dest);
    assert.equal(fs.existsSync(path.join(dest, '.git')), true);
  });

  it('throws and leaves no partial dest on a bad source', async () => {
    const badSource = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gitclone-bad-')), 'nope');
    await assert.rejects(gitClone(badSource, dest));
    assert.equal(fs.existsSync(dest), false);
  });
});

describe('gitFetch', () => {
  let fx: GitFixture;
  let dest: string;
  beforeEach(async () => {
    fx = new GitFixture();
    dest = fs.mkdtempSync(path.join(os.tmpdir(), 'gitfetch-dest-'));
    await gitClone(fx.workspaceDir, dest);
  });
  afterEach(() => {
    fx.cleanup();
    fs.rmSync(dest, { recursive: true, force: true });
  });

  it('pulls down a branch created on the remote after the initial clone', async () => {
    fx.addBranch('new-branch', { 'AGENTS.md': '# a\n' });
    assert.equal(await refExists(dest, 'new-branch'), false);

    await gitFetch(dest);

    const refs = await listAllBranchRefs(dest);
    assert.equal(refs.some((r) => r.trim() === 'origin/new-branch'), true);
  });

  it('prunes remote-tracking refs for branches deleted on the remote', async () => {
    fx.addBranch('to-delete', { 'AGENTS.md': '# a\n' });
    await gitFetch(dest);
    let refs = await listAllBranchRefs(dest);
    assert.equal(refs.some((r) => r.trim() === 'origin/to-delete'), true);

    await execFileAsync('git', ['-C', fx.workspaceDir, 'branch', '-D', 'to-delete']);
    await gitFetch(dest);

    refs = await listAllBranchRefs(dest);
    assert.equal(refs.some((r) => r.trim() === 'origin/to-delete'), false);
  });
});
