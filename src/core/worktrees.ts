// Every branch's files are read from
// .loadout/worktrees/<branch>/repo/..., created on demand. This is
// deliberately uniform (no special case for whatever branch happens to be
// checked out at workspaceDir) — that keeps a branch's checkout state
// irrelevant to linking and sidesteps git's one-checkout-per-branch rule.

import * as fs from 'fs';
import * as path from 'path';

import * as git from './gitPlumbing';
import { WorkspaceEvent } from './types';

export function worktreePathFor(workspaceDir: string, branch: string): string {
  return path.join(workspaceDir, '.loadout', 'worktrees', branch);
}

export async function ensureWorktree(
  workspaceDir: string,
  branch: string,
  dryRun?: boolean
): Promise<{ path: string; event?: WorkspaceEvent }> {
  const wt = worktreePathFor(workspaceDir, branch);
  if (fs.existsSync(path.join(wt, '.git'))) {
    return { path: wt };
  }
  if (dryRun) {
    return { path: wt, event: { type: 'DRY', text: `git worktree add --detach ${wt} ${branch}` } };
  }
  const ref = await git.resolveBranchRef(workspaceDir, branch);
  await git.worktreeAdd(workspaceDir, wt, ref); // throws WorktreeAddError on failure
  const relPath = path.relative(workspaceDir, wt);
  return { path: wt, event: { type: 'WORKTREE', branch, relPath } };
}

// The sourcePath-relative files that exist in `branch`, without needing a
// worktree — just reads the branch's tree object. An empty sourcePath means
// the branch root itself — `git ls-tree` rejects an empty-string pathspec,
// so that case is passed as `.` instead (no prefix to strip from the result).
export async function branchFiles(workspaceDir: string, branch: string, sourcePath = 'repo'): Promise<string[]> {
  const ref = await git.resolveBranchRef(workspaceDir, branch);
  const files = await git.lsTreeFiles(workspaceDir, ref, sourcePath || '.');
  const prefixRe = sourcePath ? new RegExp(`^${sourcePath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/`) : undefined;
  return files
    .map((f) => (prefixRe ? f.replace(prefixRe, '') : f))
    .filter((f) => f.length > 0 && f !== '.gitkeep' && !f.endsWith('/.gitkeep'));
}

// Remove worktrees for branches no longer referenced by the selection.
// Skips (warns on) any worktree with uncommitted changes rather than
// discarding edits made through a linked file.
export async function pruneWorktrees(
  workspaceDir: string,
  neededBranches: string[],
  dryRun?: boolean
): Promise<WorkspaceEvent[]> {
  const events: WorkspaceEvent[] = [];
  const worktreesRoot = path.join(workspaceDir, '.loadout', 'worktrees');
  const needed = new Set(neededBranches);

  // `git worktree list` reports paths through their real (symlink-resolved)
  // form — on macOS, tmp dirs live under /var, itself a symlink to
  // /private/var, so comparing against workspaceDir's own (non-resolved)
  // path would never match. Resolve worktreesRoot the same way before
  // prefix-matching against git's output.
  const worktreesRootReal = fs.existsSync(worktreesRoot) ? fs.realpathSync(worktreesRoot) : worktreesRoot;

  const porcelain = await git.worktreeListPorcelain(workspaceDir);
  for (const line of porcelain.split('\n')) {
    if (!line.startsWith('worktree ')) continue;
    const wtPath = line.slice('worktree '.length).trim();
    const base = worktreesRootReal.replace(/[/\\]+$/, '') + path.sep;
    if (!wtPath.startsWith(base)) continue;
    const branch = path.relative(worktreesRootReal, wtPath);
    if (needed.has(branch)) continue;

    if (await git.hasUncommittedChanges(wtPath)) {
      events.push({ type: 'WARN', text: `worktree for ${branch} has uncommitted changes; not removing (${wtPath})` });
      continue;
    }
    if (dryRun) {
      events.push({ type: 'DRY', text: `git worktree remove ${wtPath}` });
      continue;
    }
    const ok = await git.worktreeRemove(workspaceDir, wtPath);
    events.push(
      ok
        ? { type: 'UNWORKTREE', branch }
        : { type: 'WARN', text: `could not remove worktree for ${branch} (${wtPath})` }
    );
  }
  return events;
}
