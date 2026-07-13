// Scratch git fixture shared by the core module specs and the bin/llm-workspace
// integration suite: a "tooling repo" (workspaceDir) with branches carrying
// files under repo/, plus a target repo (repoDir) with a root .gitignore that
// covers the usual .claude/CLAUDE.md destinations.

import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const GIT_ENV_ARGS = ['-c', 'user.email=test@example.com', '-c', 'user.name=Test'];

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
    this.root = fs.mkdtempSync(path.join(os.tmpdir(), 'llm-workspace-test-'));
    this.workspaceDir = path.join(this.root, 'llm-workspace');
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
  // returns to primary — mirrors how a real llm-workspace branch is built.
  addBranch(name: string, files: Record<string, string>): void {
    sh('git', ['checkout', '-q', '-b', name], this.workspaceDir);
    for (const [rel, content] of Object.entries(files)) {
      const full = path.join(this.workspaceDir, 'repo', rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content);
    }
    sh('git', ['add', '.'], this.workspaceDir);
    sh('git', [...GIT_ENV_ARGS, 'commit', '-q', '-m', name], this.workspaceDir);
    sh('git', ['checkout', '-q', 'primary'], this.workspaceDir);
  }

  worktreePath(branch: string): string {
    return path.join(this.workspaceDir, '.llm-workspace', 'worktrees', branch);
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
