import * as fs from 'fs';
import * as path from 'path';

// Does a symlink at `dest` point (lexically) into `workspaceDir` (the main
// checkout or any of its worktrees)? Works even for dangling links (e.g.
// after a branch's source files were swapped out). The trailing-separator
// guard matters: without it, a workspaceDir of "/foo/workspace" would false-
// match a resolved target under the sibling "/foo/workspace-x".
export function isOurLink(dest: string, workspaceDir: string): boolean {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(dest);
  } catch {
    return false;
  }
  if (!stat.isSymbolicLink()) return false;

  const target = fs.readlinkSync(dest);
  const resolved = path.resolve(path.dirname(dest), target);
  const base = workspaceDir.replace(/[/\\]+$/, '') + path.sep;
  return resolved.startsWith(base);
}

// Removes empty parent directories left behind by an unlink, walking up
// toward (but never past, and never including) repoRoot. Non-recursive
// rmdirSync only — a directory that still has content stops the walk rather
// than being force-deleted.
export function pruneEmptyDirs(repoRoot: string, startDir: string, dryRun?: boolean): void {
  const base = repoRoot.replace(/[/\\]+$/, '');
  let dir = startDir;
  while (dir !== base && dir.startsWith(base + path.sep)) {
    if (dryRun) break;
    try {
      fs.rmdirSync(dir);
    } catch {
      break;
    }
    dir = path.dirname(dir);
  }
}

export function createSymlink(dest: string, target: string): void {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.symlinkSync(target, dest);
}
