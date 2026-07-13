import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { initTooling } from './init';

describe('initTooling', () => {
  let root: string;
  let workspaceDir: string;
  let repoRoot: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'init-tooling-test-'));
    workspaceDir = path.join(root, 'llm-workspace');
    repoRoot = path.join(root, 'target-repo');
    fs.mkdirSync(repoRoot, { recursive: true });
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it('git-inits a fresh workspaceDir, scaffolds repo/<AGENTS>/AGENTS.md, and gitignores state files', async () => {
    const { events } = await initTooling({ workspaceDir, repoRoot });

    assert.ok(fs.existsSync(path.join(workspaceDir, '.git')));
    assert.equal(
      fs.readFileSync(path.join(workspaceDir, 'repo', '<AGENTS>', 'AGENTS.md'), 'utf8'),
      '# AGENTS.md\n'
    );
    const gitignore = fs.readFileSync(path.join(repoRoot, '.gitignore'), 'utf8');
    assert.match(gitignore, /\.llm-workspace\//);
    assert.match(gitignore, /\.llm-workspace\.selection/);
    assert.match(gitignore, /\.llm-workspace\.manifest/);
    assert.match(gitignore, /\.llm-workspace\.current/);
    assert.ok(events.length > 0);
  });

  it('works when workspaceDir already exists but is empty (not yet a git repo)', async () => {
    fs.mkdirSync(workspaceDir);
    await initTooling({ workspaceDir, repoRoot });
    assert.ok(fs.existsSync(path.join(workspaceDir, '.git')));
    assert.ok(fs.existsSync(path.join(workspaceDir, 'repo', '<AGENTS>', 'AGENTS.md')));
  });

  it('never overwrites an existing repo/ tree', async () => {
    fs.mkdirSync(path.join(workspaceDir, 'repo', 'custom'), { recursive: true });
    fs.writeFileSync(path.join(workspaceDir, 'repo', 'custom', 'AGENTS.md'), '# custom, do not touch\n');

    await initTooling({ workspaceDir, repoRoot });

    assert.equal(fs.existsSync(path.join(workspaceDir, 'repo', '<AGENTS>')), false);
    assert.equal(
      fs.readFileSync(path.join(workspaceDir, 'repo', 'custom', 'AGENTS.md'), 'utf8'),
      '# custom, do not touch\n'
    );
  });

  it('is idempotent on a second run', async () => {
    await initTooling({ workspaceDir, repoRoot });
    const before = fs.readFileSync(path.join(repoRoot, '.gitignore'), 'utf8');

    const { events } = await initTooling({ workspaceDir, repoRoot });

    assert.equal(fs.readFileSync(path.join(repoRoot, '.gitignore'), 'utf8'), before);
    assert.deepEqual(events, []);
  });

  it('under dry-run, reports what would happen and creates nothing', async () => {
    const { events } = await initTooling({ workspaceDir, repoRoot, dryRun: true });
    assert.ok(events.some((e) => e.type === 'DRY'));
    assert.equal(fs.existsSync(workspaceDir), false);
    assert.equal(fs.existsSync(path.join(repoRoot, '.gitignore')), false);
  });
});
