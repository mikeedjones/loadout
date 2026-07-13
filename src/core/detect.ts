import * as fs from 'fs';
import * as path from 'path';

import * as git from './gitPlumbing';

// True if `dir` is a git repo with at least one branch (local first, short-
// circuit) whose root tree has a `repo/` entry — the tool's own defining
// structural convention, used to auto-detect a nested tooling-repo checkout
// without hardcoding any particular target-project name.
export async function looksLikeToolingRepo(dir: string): Promise<boolean> {
  if (!fs.existsSync(path.join(dir, '.git'))) return false;

  const refs = await git.listAllBranchRefs(dir);
  const local: string[] = [];
  const remote: string[] = [];
  for (const raw of refs) {
    const name = raw.trim();
    if (!name || name === 'origin' || name.endsWith('/HEAD')) continue;
    if (name.startsWith('origin/')) remote.push(name);
    else local.push(name);
  }

  for (const branch of [...local, ...remote]) {
    if (await git.treeHasDir(dir, branch, 'repo')) return true;
  }
  return false;
}
