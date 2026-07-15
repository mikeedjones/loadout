// Thin async wrappers over the git subcommands the core needs. Each function
// owns exactly one command's quirks (which failures are expected and should
// be swallowed vs. real errors) so callers never shell out directly.

import * as cp from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as util from 'util';

import { WorktreeAddError } from './types';

const execFile = util.promisify(cp.execFile);

async function git(dir: string, args: string[], env?: NodeJS.ProcessEnv): Promise<string> {
  const { stdout } = await execFile('git', ['-C', dir, ...args], {
    maxBuffer: 10 * 1024 * 1024,
    ...(env ? { env } : {}),
  });
  return stdout;
}

export async function gitInit(dir: string): Promise<void> {
  await git(dir, ['init', '-q']);
}

// Clones `url` into `dest`. Unlike every other wrapper here, clone doesn't
// run inside an existing repo dir (there's nothing to `-C` into yet), so it
// shells out directly rather than through the git(dir, args) helper above.
// Cleans up a partial `dest` on failure so a retry isn't blocked by git
// clone's refusal to write into a non-empty directory.
export async function gitClone(url: string, dest: string): Promise<void> {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  try {
    await execFile('git', ['clone', '--', url, dest], { maxBuffer: 10 * 1024 * 1024 });
  } catch (err) {
    fs.rmSync(dest, { recursive: true, force: true });
    throw err;
  }
}

// `git fetch` against an existing checkout — used by the "Fetch updates"
// command for remote-backed sources. --prune keeps stale origin/* refs from
// lingering once branches are deleted upstream.
export async function gitFetch(dir: string): Promise<void> {
  await git(dir, ['fetch', '--prune']);
}

// Raw `git branch -a --format=%(refname:short)` lines, one ref per line.
// Cleanup (dedupe local vs. remote-tracking, drop origin/HEAD) is
// core/branchNames.ts's job, not this wrapper's.
export async function listAllBranchRefs(gitDir: string): Promise<string[]> {
  const stdout = await git(gitDir, ['branch', '-a', '--format=%(refname:short)']);
  return stdout.split('\n');
}

// `git ls-tree`, unlike `git checkout`/`git worktree add`, doesn't
// auto-resolve a bare branch name to a remote-tracking branch when no local
// branch exists yet — so resolve that ourselves for read-only lookups.
export async function resolveBranchRef(gitDir: string, branch: string): Promise<string> {
  try {
    await git(gitDir, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`]);
    return branch;
  } catch {
    /* fall through */
  }
  try {
    await git(gitDir, ['show-ref', '--verify', '--quiet', `refs/remotes/origin/${branch}`]);
    return `origin/${branch}`;
  } catch {
    return branch;
  }
}

// Lists every file path under `prefix` in `ref`'s tree (paths are relative
// to the repo root, not to `prefix`). An unresolvable ref (e.g. a branch that
// no longer exists) is an expected case here, not an error — swallow to [].
export async function lsTreeFiles(gitDir: string, ref: string, prefix: string): Promise<string[]> {
  try {
    const stdout = await git(gitDir, ['ls-tree', '-r', '--name-only', ref, '--', prefix]);
    return stdout.split('\n').filter((l) => l.length > 0);
  } catch {
    return [];
  }
}

// True if `ref`'s root tree has a tree (directory) entry named `dirName`.
export async function treeHasDir(gitDir: string, ref: string, dirName: string): Promise<boolean> {
  try {
    const stdout = await git(gitDir, ['ls-tree', ref, '--', dirName]);
    return stdout.split('\n').some((line) => line.split(/\s+/)[1] === 'tree');
  } catch {
    return false;
  }
}

export interface CheckIgnoreResult {
  ignored: boolean;
  source?: string;
}

// Is `destRel` matched by a glob in `repoRoot`'s gitignore? We let git do the
// matching (correct gitignore semantics), but hand back which file the
// matching pattern came from so callers can require it be the *root*
// .gitignore specifically. A non-zero exit (no match) is expected, not an
// error.
export async function checkIgnoreV(repoRoot: string, destRel: string): Promise<CheckIgnoreResult> {
  try {
    const stdout = await git(repoRoot, ['check-ignore', '-v', '--', destRel]);
    const line = stdout.split('\n')[0] || '';
    const source = line.split(':')[0];
    return { ignored: true, source };
  } catch {
    return { ignored: false };
  }
}

// --detach is required, not cosmetic: without it, git refuses to add a
// worktree for a branch that's already checked out elsewhere — including
// the source repo's own primary checkout (e.g. `main` right after a fresh
// clone, or whatever branch a local tooling-repo checkout happens to be on).
// Since these worktrees are read-only content mirrors (nothing is ever
// committed inside one — see worktrees.ts), a branch's checkout state
// elsewhere is irrelevant to us; --detach just checks out that ref's
// current commit without claiming the branch. `ref` must already be a
// concrete, resolvable revision (see resolveBranchRef) — detached mode
// skips the DWIM that plain `git worktree add <path> <branch>` uses to
// turn a bare remote-tracking name into a new local branch.
export async function worktreeAdd(gitDir: string, worktreePath: string, ref: string): Promise<void> {
  try {
    await git(gitDir, ['worktree', 'add', '--detach', worktreePath, ref]);
  } catch (err: any) {
    const stderr = String(err.stderr || err.message || err);
    throw new WorktreeAddError(ref, stderr);
  }
}

export async function worktreeRemove(gitDir: string, worktreePath: string): Promise<boolean> {
  try {
    await git(gitDir, ['worktree', 'remove', worktreePath]);
    return true;
  } catch {
    return false;
  }
}

export async function worktreeListPorcelain(gitDir: string): Promise<string> {
  try {
    return await git(gitDir, ['worktree', 'list', '--porcelain']);
  } catch {
    return '';
  }
}

export async function hasUncommittedChanges(dir: string): Promise<boolean> {
  try {
    const stdout = await git(dir, ['status', '--porcelain']);
    return stdout.trim().length > 0;
  } catch {
    return false;
  }
}

export async function refExists(gitDir: string, branch: string): Promise<boolean> {
  try {
    await git(gitDir, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`]);
    return true;
  } catch {
    return false;
  }
}

export interface TreeEntry {
  mode: string;
  sha: string;
}

// Resolves one path's blob mode+sha within ref's tree, without a checkout —
// used to pull existing blobs straight out of the object database when
// assembling a new tree (see writeTreeFromEntries).
export async function lsTreeEntry(gitDir: string, ref: string, relPath: string): Promise<TreeEntry | undefined> {
  try {
    const stdout = await git(gitDir, ['ls-tree', ref, '--', relPath]);
    const line = stdout.split('\n').find((l) => l.length > 0);
    if (!line) return undefined;
    const [meta] = line.split('\t');
    const [mode, , sha] = meta.split(/\s+/);
    return { mode, sha };
  } catch {
    return undefined;
  }
}

// Builds a tree object from explicit (mode, sha, path) entries via a scratch
// index file, so a tree can be assembled purely from blobs that already
// exist in the object database — no working-tree checkout needed. The
// scratch index is removed afterward regardless of outcome.
export async function writeTreeFromEntries(
  gitDir: string,
  entries: { mode: string; sha: string; path: string }[]
): Promise<string> {
  const tmpIndex = path.join(
    os.tmpdir(),
    `loadout-index-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`
  );
  const env = { ...process.env, GIT_INDEX_FILE: tmpIndex };
  try {
    for (const e of entries) {
      await git(gitDir, ['update-index', '--add', '--cacheinfo', `${e.mode},${e.sha},${e.path}`], env);
    }
    const stdout = await git(gitDir, ['write-tree'], env);
    return stdout.trim();
  } finally {
    fs.rmSync(tmpIndex, { force: true });
  }
}

export async function commitTree(gitDir: string, treeSha: string, message: string): Promise<string> {
  const stdout = await git(gitDir, ['commit-tree', treeSha, '-m', message]);
  return stdout.trim();
}

export async function updateRef(gitDir: string, branch: string, commitSha: string): Promise<void> {
  await git(gitDir, ['update-ref', `refs/heads/${branch}`, commitSha]);
}
