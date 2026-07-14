// Bundles every currently-*linked* selection entry into one new branch of
// the tooling repo, built directly from the blobs already in the object
// database — no worktree checkout needed for the destination branch. The new
// branch is a clean orphan commit: no parent history, just a repo/ tree
// mirroring each source file's original path.
//
// Callers pass linkedEntries pre-filtered to "selection entries whose
// destRel actually made it into the manifest" (see
// LoadoutCore.consolidate), so anything that never resolved a
// destination clash at link time is already excluded — there's no separate
// conflict concept to handle here.

import { BranchExistsError, SelectionEntry, WorkspaceEvent } from './types';
import * as git from './gitPlumbing';

export interface ConsolidateOptions {
  dryRun?: boolean;
  force?: boolean;
  sourcePath?: string; // default 'repo' — matches the source's configured sourcePath
}

// Only branch/srcRel matter here — source/destRel/destOverride are
// per-repo-source concerns the caller has already resolved by the time it
// filters down to "what's linked from this one source".
type ConsolidateEntry = Pick<SelectionEntry, 'branch' | 'srcRel'>;

export async function consolidateLinked(
  workspaceDir: string,
  linkedEntries: ConsolidateEntry[],
  newBranch: string,
  opts: ConsolidateOptions = {}
): Promise<{ events: WorkspaceEvent[] }> {
  const events: WorkspaceEvent[] = [];
  const sourcePath = opts.sourcePath ?? 'repo';

  const entries: { mode: string; sha: string; path: string }[] = [];
  const included: ConsolidateEntry[] = [];
  for (const e of linkedEntries) {
    const ref = await git.resolveBranchRef(workspaceDir, e.branch);
    const srcPath = sourcePath ? `${sourcePath}/${e.srcRel}` : e.srcRel;
    const entry = await git.lsTreeEntry(workspaceDir, ref, srcPath);
    if (!entry) {
      events.push({ type: 'WARN', text: `${e.branch}:${e.srcRel} not found` });
      continue;
    }
    entries.push({ ...entry, path: srcPath });
    included.push(e);
  }

  if (!entries.length) {
    events.push({ type: 'WARN', text: 'no resolvable files to consolidate' });
    return { events };
  }

  if ((await git.refExists(workspaceDir, newBranch)) && !opts.force) {
    throw new BranchExistsError(newBranch);
  }

  if (opts.dryRun) {
    events.push({ type: 'DRY', text: `create branch ${newBranch} from ${entries.length} file(s)` });
    return { events };
  }

  const treeSha = await git.writeTreeFromEntries(workspaceDir, entries);
  const message = [
    `Consolidate linked selection into ${newBranch}`,
    '',
    ...included.map((e) => `${e.branch}:${e.srcRel}`),
  ].join('\n');
  const commitSha = await git.commitTree(workspaceDir, treeSha, message);
  await git.updateRef(workspaceDir, newBranch, commitSha);

  events.push({ type: 'CONSOLIDATE', branch: newBranch, fileCount: entries.length });
  return { events };
}
