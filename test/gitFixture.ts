// Scratch git fixture shared by the core module specs and the bin/loadout
// integration suite: a "tooling repo" (workspaceDir) with branches carrying
// files under repo/, plus a target repo (repoDir) with a root .gitignore that
// covers the usual .claude/CLAUDE.md destinations.

import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const GIT_ENV_ARGS = ['-c', 'user.email=test@example.com', '-c', 'user.name=Test'];

// The code under test (src/core/gitPlumbing.ts) shells out to git directly
// via execFile, inheriting this process's env — it has no `-c user.email=...`
// of its own the way this fixture's own sh() calls do. `git commit-tree`
// (used by consolidate.ts) needs a git identity to succeed, and a fresh CI
// runner or dev machine has none configured. Setting these env vars once,
// scoped to this test process only, covers every git invocation — the
// fixture's own and the app's — without touching any global/local git
// config. `??=` leaves a real configured identity alone if one exists.
process.env.GIT_AUTHOR_NAME ??= 'Test';
process.env.GIT_AUTHOR_EMAIL ??= 'test@example.com';
process.env.GIT_COMMITTER_NAME ??= 'Test';
process.env.GIT_COMMITTER_EMAIL ??= 'test@example.com';

function sh(cmd: string, args: string[], cwd: string): string {
  const res = spawnSync(cmd, args, { cwd, encoding: 'utf8' });
  if (res.status !== 0) {
    throw new Error(`\`${cmd} ${args.join(' ')}\` failed in ${cwd} (exit ${res.status}):\n${res.stderr}`);
  }
  return res.stdout;
}

export class GitFixture {
  root: string;
  workspaceDir: string;
  repoDir: string;

  constructor() {
    this.root = fs.mkdtempSync(path.join(os.tmpdir(), 'loadout-test-'));
    this.workspaceDir = path.join(this.root, 'loadout');
    this.repoDir = path.join(this.root, 'target-repo');
    fs.mkdirSync(this.workspaceDir);
    fs.mkdirSync(this.repoDir);

    sh('git', ['init', '-q'], this.repoDir);
    fs.writeFileSync(path.join(this.repoDir, '.gitignore'), '.claude\nCLAUDE.md\n');
    sh('git', ['add', '.gitignore'], this.repoDir);
    sh('git', [...GIT_ENV_ARGS, 'commit', '-q', '-m', 'init'], this.repoDir);

    sh('git', ['init', '-q', '-b', 'primary'], this.workspaceDir);
    fs.writeFileSync(path.join(this.workspaceDir, 'README.md'), '# fixture\n');
    sh('git', ['add', '.'], this.workspaceDir);
    sh('git', [...GIT_ENV_ARGS, 'commit', '-q', '-m', 'init'], this.workspaceDir);
  }

  // Adds a branch off primary with the given repo/-relative files, then
  // returns to primary — mirrors how a real loadout branch is built.
  addBranch(name: string, files: Record<string, string>): void {
    this.addBranchTo(this.workspaceDir, name, files);
  }

  // Same as addBranch, but against an arbitrary tooling-repo checkout — lets
  // multi-source tests add branches to extraWorkspace() checkouts too.
  addBranchTo(workspaceDir: string, name: string, files: Record<string, string>): void {
    sh('git', ['checkout', '-q', '-b', name], workspaceDir);
    for (const [rel, content] of Object.entries(files)) {
      const full = path.join(workspaceDir, 'repo', rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content);
    }
    sh('git', ['add', '.'], workspaceDir);
    sh('git', [...GIT_ENV_ARGS, 'commit', '-q', '-m', name], workspaceDir);
    sh('git', ['checkout', '-q', 'primary'], workspaceDir);
  }

  // Creates an additional, independent tooling-repo checkout (its own git
  // repo with a `primary` branch) sharing this fixture's single target repo
  // — for multi-source tests, which need several sources landing in one
  // repoDir. Returns the new checkout's absolute path.
  extraWorkspace(name: string): string {
    const dir = path.join(this.root, name);
    fs.mkdirSync(dir);
    sh('git', ['init', '-q', '-b', 'primary'], dir);
    fs.writeFileSync(path.join(dir, 'README.md'), '# fixture\n');
    sh('git', ['add', '.'], dir);
    sh('git', [...GIT_ENV_ARGS, 'commit', '-q', '-m', 'init'], dir);
    return dir;
  }

  worktreePath(branch: string): string {
    return path.join(this.workspaceDir, '.loadout', 'worktrees', branch);
  }

  worktreeList(): string {
    return sh('git', ['worktree', 'list', '--porcelain'], this.workspaceDir);
  }

  // Sorted list of every real file/symlink under the target repo, excluding
  // .git — used to assert a dry run changed nothing on disk.
  snapshotRepoTree(): string[] {
    const out: string[] = [];
    const walk = (dir: string, prefix: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        if (entry.name === '.git') continue;
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        const full = path.join(dir, entry.name);
        if (entry.isSymbolicLink()) {
          out.push(`${rel} -> ${fs.readlinkSync(full)}`);
        } else if (entry.isDirectory()) {
          walk(full, rel);
        } else {
          out.push(rel);
        }
      }
    };
    walk(this.repoDir, '');
    return out;
  }

  readIfExists(p: string): string | undefined {
    return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : undefined;
  }

  cleanup(): void {
    fs.rmSync(this.root, { recursive: true, force: true });
  }
}
