import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ignoredByRootGitignoreBatch, patternFor, ensurePatterns } from './gitignore';

function sh(cmd: string, args: string[], cwd: string): void {
  const res = spawnSync(cmd, args, { cwd });
  if (res.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed: ${res.stderr}`);
}

describe('patternFor', () => {
  it('produces an exact, always-anchoring pattern', () => {
    assert.equal(patternFor('CLAUDE.md'), '/CLAUDE.md');
    assert.equal(patternFor('frontend/CLAUDE.md'), '/frontend/CLAUDE.md');
  });
});

describe('ignoredByRootGitignoreBatch', () => {
  let repoRoot: string;
  beforeEach(() => {
    repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gitignore-test-'));
    sh('git', ['init', '-q'], repoRoot);
  });
  afterEach(() => fs.rmSync(repoRoot, { recursive: true, force: true }));

  it('includes a path matched by the root .gitignore', async () => {
    fs.writeFileSync(path.join(repoRoot, '.gitignore'), 'CLAUDE.md\n');
    const ignored = await ignoredByRootGitignoreBatch(repoRoot, ['CLAUDE.md']);
    assert.equal(ignored.has('CLAUDE.md'), true);
  });

  it('excludes a path with no matching pattern', async () => {
    fs.writeFileSync(path.join(repoRoot, '.gitignore'), 'CLAUDE.md\n');
    const ignored = await ignoredByRootGitignoreBatch(repoRoot, ['other.md']);
    assert.equal(ignored.has('other.md'), false);
  });

  it('excludes a path whose only match comes from a nested (non-root) .gitignore', async () => {
    fs.mkdirSync(path.join(repoRoot, 'frontend'));
    fs.writeFileSync(path.join(repoRoot, '.gitignore'), 'unrelated\n');
    fs.writeFileSync(path.join(repoRoot, 'frontend', '.gitignore'), 'CLAUDE.md\n');
    const ignored = await ignoredByRootGitignoreBatch(repoRoot, ['frontend/CLAUDE.md']);
    assert.equal(ignored.has('frontend/CLAUDE.md'), false);
  });

  it('resolves a mix of matched and unmatched paths in a single call', async () => {
    fs.writeFileSync(path.join(repoRoot, '.gitignore'), 'CLAUDE.md\n');
    const ignored = await ignoredByRootGitignoreBatch(repoRoot, ['CLAUDE.md', 'other.md', 'another.md']);
    assert.deepEqual([...ignored], ['CLAUDE.md']);
  });

  it('returns an empty set for an empty input without shelling out', async () => {
    const ignored = await ignoredByRootGitignoreBatch(repoRoot, []);
    assert.deepEqual([...ignored], []);
  });
});

describe('ensurePatterns', () => {
  let repoRoot: string;
  beforeEach(() => {
    repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gitignore-ensure-test-'));
  });
  afterEach(() => fs.rmSync(repoRoot, { recursive: true, force: true }));

  it('creates .gitignore with the given patterns when none exists', async () => {
    const res = await ensurePatterns(repoRoot, ['/CLAUDE.md', '/frontend/CLAUDE.md']);
    assert.deepEqual(res.added, ['/CLAUDE.md', '/frontend/CLAUDE.md']);
    assert.equal(fs.readFileSync(path.join(repoRoot, '.gitignore'), 'utf8'), '/CLAUDE.md\n/frontend/CLAUDE.md\n');
  });

  it('appends only missing patterns, leaving existing lines untouched', async () => {
    fs.writeFileSync(path.join(repoRoot, '.gitignore'), 'node_modules\n/CLAUDE.md\n');
    const res = await ensurePatterns(repoRoot, ['/CLAUDE.md', '/frontend/CLAUDE.md']);
    assert.deepEqual(res.added, ['/frontend/CLAUDE.md']);
    assert.equal(
      fs.readFileSync(path.join(repoRoot, '.gitignore'), 'utf8'),
      'node_modules\n/CLAUDE.md\n/frontend/CLAUDE.md\n'
    );
  });

  it('adds a trailing newline before appending if the file lacked one', async () => {
    fs.writeFileSync(path.join(repoRoot, '.gitignore'), 'node_modules');
    await ensurePatterns(repoRoot, ['/CLAUDE.md']);
    assert.equal(fs.readFileSync(path.join(repoRoot, '.gitignore'), 'utf8'), 'node_modules\n/CLAUDE.md\n');
  });

  it('is a no-op returning added:[] when nothing is missing', async () => {
    fs.writeFileSync(path.join(repoRoot, '.gitignore'), '/CLAUDE.md\n');
    const res = await ensurePatterns(repoRoot, ['/CLAUDE.md']);
    assert.deepEqual(res.added, []);
    assert.equal(fs.readFileSync(path.join(repoRoot, '.gitignore'), 'utf8'), '/CLAUDE.md\n');
  });

  it('under dry-run, reports what would be added without writing', async () => {
    const res = await ensurePatterns(repoRoot, ['/CLAUDE.md'], true);
    assert.deepEqual(res.added, ['/CLAUDE.md']);
    assert.equal(fs.existsSync(path.join(repoRoot, '.gitignore')), false);
  });
});
