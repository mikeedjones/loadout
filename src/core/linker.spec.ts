import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { isOurLink, pruneEmptyDirs, createSymlink } from './linker';

describe('isOurLink', () => {
  let dir: string;
  let workspaceDir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'linker-test-'));
    workspaceDir = path.join(dir, 'workspace');
    fs.mkdirSync(workspaceDir);
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('is true for a symlink resolving under workspaceDir', () => {
    const target = path.join(workspaceDir, 'repo', 'CLAUDE.md');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, 'x');
    const dest = path.join(dir, 'CLAUDE.md');
    const rel = path.relative(path.dirname(dest), target);
    fs.symlinkSync(rel, dest);
    assert.equal(isOurLink(dest, workspaceDir), true);
  });

  it('is false for a real file', () => {
    const dest = path.join(dir, 'CLAUDE.md');
    fs.writeFileSync(dest, 'x');
    assert.equal(isOurLink(dest, workspaceDir), false);
  });

  it('is false for a missing path', () => {
    assert.equal(isOurLink(path.join(dir, 'missing.md'), workspaceDir), false);
  });

  it('is false for a symlink resolving outside workspaceDir', () => {
    const dest = path.join(dir, 'CLAUDE.md');
    fs.symlinkSync('/etc/hosts', dest);
    assert.equal(isOurLink(dest, workspaceDir), false);
  });

  it('does not false-match a sibling directory that merely shares a prefix', () => {
    // workspaceDir = ".../workspace"; a link resolving into
    // ".../workspace-x" must NOT be treated as ours.
    const sibling = `${workspaceDir}-x`;
    fs.mkdirSync(sibling);
    const target = path.join(sibling, 'CLAUDE.md');
    fs.writeFileSync(target, 'x');
    const dest = path.join(dir, 'CLAUDE.md');
    fs.symlinkSync(target, dest);
    assert.equal(isOurLink(dest, workspaceDir), false);
  });

  it('still works for a dangling symlink (target no longer exists)', () => {
    const dest = path.join(dir, 'CLAUDE.md');
    const target = path.join(workspaceDir, 'repo', 'gone.md');
    fs.symlinkSync(target, dest);
    assert.equal(isOurLink(dest, workspaceDir), true);
  });
});

describe('pruneEmptyDirs', () => {
  let repoRoot: string;
  beforeEach(() => {
    repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'prune-test-'));
  });
  afterEach(() => {
    fs.rmSync(repoRoot, { recursive: true, force: true });
  });

  it('removes empty parent directories up to (but not including) repoRoot', () => {
    const nested = path.join(repoRoot, 'a', 'b', 'c');
    fs.mkdirSync(nested, { recursive: true });
    pruneEmptyDirs(repoRoot, nested);
    assert.equal(fs.existsSync(path.join(repoRoot, 'a')), false);
    assert.equal(fs.existsSync(repoRoot), true);
  });

  it('stops as soon as a directory is non-empty', () => {
    const nested = path.join(repoRoot, 'a', 'b', 'c');
    fs.mkdirSync(nested, { recursive: true });
    fs.writeFileSync(path.join(repoRoot, 'a', 'keep.txt'), 'x');
    pruneEmptyDirs(repoRoot, nested);
    assert.equal(fs.existsSync(path.join(repoRoot, 'a', 'b')), false);
    assert.equal(fs.existsSync(path.join(repoRoot, 'a')), true);
    assert.equal(fs.existsSync(path.join(repoRoot, 'a', 'keep.txt')), true);
  });

  it('never removes repoRoot itself', () => {
    pruneEmptyDirs(repoRoot, repoRoot);
    assert.equal(fs.existsSync(repoRoot), true);
  });

  it('does nothing under dry-run', () => {
    const nested = path.join(repoRoot, 'a', 'b');
    fs.mkdirSync(nested, { recursive: true });
    pruneEmptyDirs(repoRoot, nested, true);
    assert.equal(fs.existsSync(nested), true);
  });
});

describe('createSymlink', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'create-symlink-test-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('creates parent directories and the symlink', () => {
    const dest = path.join(dir, 'nested', 'CLAUDE.md');
    createSymlink(dest, '../repo/AGENTS.md');
    assert.ok(fs.lstatSync(dest).isSymbolicLink());
    assert.equal(fs.readlinkSync(dest), '../repo/AGENTS.md');
  });
});
