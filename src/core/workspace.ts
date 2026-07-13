// LlmWorkspaceCore: the orchestrator. Every branch's files are read from an
// on-demand git worktree, so files from any number of branches can be linked
// in side by side. Which files are linked is tracked as an explicit
// selection, independent of any one branch's checkout.
//
// If two selected files (from any branches) remap to the same destination —
// e.g. two branches each have their own root AGENTS.md — that's a clash:
// neither is linked (no silently-picked winner). Only files whose remapped
// destination matches a glob in the target repo's *root* .gitignore are
// linked, so the symlinks never show up in the target repo's git status.

import * as fs from 'fs';
import * as path from 'path';

import { consolidateLinked } from './consolidate';
import { destRelFor } from './linkPaths';
import { createSymlink, isOurLink, pruneEmptyDirs } from './linker';
import * as manifestStore from './manifestStore';
import { dedupeBranchNames } from './branchNames';
import { ignoredByRootGitignore, patternFor, ensurePatterns } from './gitignore';
import * as selectionStore from './selectionStore';
import { SelectionPair } from './selectionStore';
import {
  CoreOptions,
  ListEntry,
  ListResult,
  RepoRootNotFoundError,
  SelectionEntry,
  StatusResult,
  WorkspaceEvent,
} from './types';
import { listAllBranchRefs } from './gitPlumbing';
import { branchFiles, ensureWorktree, pruneWorktrees, worktreePathFor } from './worktrees';

function isSymlink(p: string): boolean {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

function isSymlinkTo(dest: string, target: string): boolean {
  try {
    return fs.lstatSync(dest).isSymbolicLink() && fs.readlinkSync(dest) === target;
  } catch {
    return false;
  }
}

// Resolves `rel` against `root` and returns the resolved absolute path only
// if it lands strictly inside `root` (never equal to it — these are always
// files, never the root itself). `srcRel` comes straight from `git ls-tree`
// output, and `destRel` is a literal string transform of it (see
// linkPaths.ts) — neither strips or rejects '..' segments, so a hand-crafted
// git tree entry could otherwise make syncSelection read from or write to
// somewhere outside the intended worktree/repo directory.
function resolveInsideRoot(root: string, rel: string): string | undefined {
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(resolvedRoot, rel);
  return resolved.startsWith(resolvedRoot + path.sep) ? resolved : undefined;
}

export class LlmWorkspaceCore {
  readonly workspaceDir: string;
  readonly repoRoot: string;
  private readonly dryRun: boolean;
  private readonly force: boolean;
  private readonly agentsDir: string;
  private readonly agentsMdFile: string;

  constructor(opts: CoreOptions) {
    if (!path.isAbsolute(opts.repoRoot)) {
      throw new RepoRootNotFoundError(`target repo must be an absolute path: ${opts.repoRoot}`);
    }
    if (!fs.existsSync(opts.repoRoot) || !fs.statSync(opts.repoRoot).isDirectory()) {
      throw new RepoRootNotFoundError(`target repo not found: ${opts.repoRoot}`);
    }
    this.workspaceDir = opts.workspaceDir;
    this.repoRoot = path.resolve(opts.repoRoot);
    this.dryRun = opts.dryRun ?? false;
    this.force = opts.force ?? false;
    this.agentsDir = opts.agentsDir ?? '.claude';
    this.agentsMdFile = opts.agentsMdFile ?? 'CLAUDE.md';
  }

  private destRelFor(srcRel: string): string {
    return destRelFor(srcRel, this.agentsDir, this.agentsMdFile);
  }

  // Groups selection pairs by their remapped destination — the same check
  // both sync (to find real link conflicts) and status (to report them
  // read-only) need.
  private groupByDest(pairs: SelectionPair[]): Map<string, { branch: string; srcRel: string }[]> {
    const map = new Map<string, { branch: string; srcRel: string }[]>();
    for (const p of pairs) {
      const destRel = this.destRelFor(p.srcRel);
      const owners = map.get(destRel) ?? [];
      owners.push({ branch: p.branch, srcRel: p.srcRel });
      map.set(destRel, owners);
    }
    return map;
  }

  // Remove every symlink recorded in the manifest that is still ours.
  private async cleanLinks(): Promise<WorkspaceEvent[]> {
    const events: WorkspaceEvent[] = [];
    for (const destRel of manifestStore.read(this.workspaceDir)) {
      const dest = path.join(this.repoRoot, destRel);
      if (!isOurLink(dest, this.workspaceDir)) continue;
      if (this.dryRun) {
        events.push({ type: 'DRY', text: `rm -f ${dest}` });
      } else {
        fs.rmSync(dest, { force: true });
      }
      pruneEmptyDirs(this.repoRoot, path.dirname(dest), this.dryRun);
      events.push({ type: 'UNLINK', destRel });
    }
    manifestStore.clear(this.workspaceDir, this.dryRun);
    return events;
  }

  // Write per-file symlinks for `pairs`, rebuilding the manifest, then prune
  // any worktrees the (possibly just-changed) selection no longer needs.
  // Takes `pairs` explicitly rather than re-reading the selection file, so a
  // dry run previews the change being made right now — not whatever was
  // last persisted (selectionStore.write is itself a no-op under dry run).
  private async syncSelection(pairs: SelectionPair[]): Promise<WorkspaceEvent[]> {
    const events: WorkspaceEvent[] = [];
    const grouped = this.groupByDest(pairs);
    const manifestEntries: string[] = [];

    for (const [destRel, owners] of grouped) {
      if (owners.length > 1) {
        events.push({ type: 'CONFLICT', destRel, owners });
        continue;
      }
      const { branch, srcRel } = owners[0];

      // Guard against traversal before anything else touches the
      // filesystem — a hand-crafted git tree in the tooling repo could
      // contain a '..' segment that survives destRelFor's literal string
      // substitution, so the worktree/repo dir is never a safe boundary to
      // assume without checking. `worktreePathFor` is deterministic (same
      // path ensureWorktree would return) so this doesn't need the worktree
      // to exist yet.
      const srcRoot = path.join(worktreePathFor(this.workspaceDir, branch), 'repo');
      const src = resolveInsideRoot(srcRoot, srcRel);
      const dest = resolveInsideRoot(this.repoRoot, destRel);
      if (!src || !dest) {
        events.push({
          type: 'SKIP',
          destRel,
          code: 'OUTSIDE_ROOT',
          reason: 'source or destination path escapes its root',
        });
        continue;
      }

      if (!(await ignoredByRootGitignore(this.repoRoot, destRel))) {
        events.push({ type: 'SKIP', destRel, code: 'NOT_GITIGNORED', reason: 'no matching glob in root .gitignore' });
        continue;
      }

      const { event: wtEvent } = await ensureWorktree(this.workspaceDir, branch, this.dryRun);
      if (wtEvent) events.push(wtEvent);

      const destDir = path.dirname(dest);
      const target = path.relative(destDir, src);

      if (fs.existsSync(srcRoot) && !fs.existsSync(src) && !isSymlink(src)) {
        events.push({ type: 'WARN', text: `${destRel} (${branch}:${srcRel} not found)` });
      }

      if (isSymlinkTo(dest, target)) {
        manifestEntries.push(destRel);
        events.push({ type: 'OK', destRel });
        continue;
      }

      if (fs.existsSync(dest) || isSymlink(dest)) {
        if (this.force) {
          if (this.dryRun) {
            events.push({ type: 'DRY', text: `rm -f ${dest}` });
          } else {
            fs.rmSync(dest, { force: true });
          }
        } else {
          events.push({ type: 'SKIP', destRel, code: 'DEST_EXISTS', reason: 'exists; use -f to replace' });
          continue;
        }
      }

      if (this.dryRun) {
        events.push({ type: 'DRY', text: `mkdir -p ${destDir}` });
        events.push({ type: 'DRY', text: `ln -s ${target} ${dest}` });
      } else {
        createSymlink(dest, target);
      }
      manifestEntries.push(destRel);
      events.push({ type: 'LINK', destRel, target });
    }

    manifestStore.write(this.workspaceDir, manifestEntries, this.dryRun);

    const needed = [...new Set(pairs.map((p) => p.branch))];
    events.push(...(await pruneWorktrees(this.workspaceDir, needed, this.dryRun)));

    return events;
  }

  // Adds one file to the selection (every file in `branch`, merged into
  // whatever else is already selected, if srcRel is omitted), then syncs.
  async enable(branch: string, srcRel?: string): Promise<{ events: WorkspaceEvent[] }> {
    let pairs = selectionStore.read(this.workspaceDir);
    if (srcRel) {
      pairs = selectionStore.add(pairs, branch, srcRel);
    } else {
      for (const f of await branchFiles(this.workspaceDir, branch)) {
        pairs = selectionStore.add(pairs, branch, f);
      }
    }
    selectionStore.write(this.workspaceDir, pairs, this.dryRun);

    const events: WorkspaceEvent[] = [];
    events.push(...(await this.cleanLinks()));
    events.push(...(await this.syncSelection(pairs)));
    return { events };
  }

  // Removes one file from the selection (every selected file in `branch` if
  // srcRel is omitted), then syncs.
  async disable(branch: string, srcRel?: string): Promise<{ events: WorkspaceEvent[] }> {
    let pairs = selectionStore.read(this.workspaceDir);
    pairs = srcRel ? selectionStore.remove(pairs, branch, srcRel) : pairs.filter((p) => p.branch !== branch);
    selectionStore.write(this.workspaceDir, pairs, this.dryRun);

    const events: WorkspaceEvent[] = [];
    events.push(...(await this.cleanLinks()));
    events.push(...(await this.syncSelection(pairs)));
    return { events };
  }

  // Empties the selection across every branch at once, then syncs — removes
  // every link and prunes every worktree, unlike `clean`, which only removes
  // links and leaves the selection (and thus a subsequent `link`) untouched.
  async disableAll(): Promise<{ events: WorkspaceEvent[] }> {
    const pairs: SelectionPair[] = [];
    selectionStore.write(this.workspaceDir, pairs, this.dryRun);

    const events: WorkspaceEvent[] = [];
    events.push(...(await this.cleanLinks()));
    events.push(...(await this.syncSelection(pairs)));
    return { events };
  }

  async link(): Promise<{ events: WorkspaceEvent[] }> {
    const events: WorkspaceEvent[] = [];
    events.push(...(await this.cleanLinks()));
    events.push(...(await this.syncSelection(selectionStore.read(this.workspaceDir))));
    return { events };
  }

  async clean(): Promise<{ events: WorkspaceEvent[] }> {
    return { events: await this.cleanLinks() };
  }

  async list(branch: string): Promise<ListResult> {
    const selectedSrcs = new Set(
      selectionStore.read(this.workspaceDir).filter((p) => p.branch === branch).map((p) => p.srcRel)
    );

    const entries: ListEntry[] = [];
    for (const srcRel of await branchFiles(this.workspaceDir, branch)) {
      const destRel = this.destRelFor(srcRel);
      if (!(await ignoredByRootGitignore(this.repoRoot, destRel))) {
        entries.push({ state: 'SKIP', srcRel, reason: 'no matching glob in root .gitignore' });
        continue;
      }
      entries.push(selectedSrcs.has(srcRel) ? { state: 'ON', srcRel, destRel } : { state: 'OFF', srcRel, destRel });
    }
    return { branch, entries };
  }

  async status(): Promise<StatusResult> {
    const pairs = selectionStore.read(this.workspaceDir);
    const selection: SelectionEntry[] = pairs.map((p) => ({
      branch: p.branch,
      srcRel: p.srcRel,
      destRel: this.destRelFor(p.srcRel),
    }));
    const clashes = [...this.groupByDest(pairs).entries()]
      .filter(([, owners]) => owners.length > 1)
      .map(([destRel]) => destRel);

    return {
      repoRoot: this.repoRoot,
      selection,
      linkedFiles: manifestStore.read(this.workspaceDir),
      clashes,
    };
  }

  // Bundles every currently-linked selection entry into one new branch — see
  // core/consolidate.ts. Filtering on linkedFiles (not just selection) means
  // an entry that never resolved a destination clash at link time is already
  // excluded here, same as it's excluded from what actually landed on disk.
  async consolidate(newBranch: string): Promise<{ events: WorkspaceEvent[] }> {
    const status = await this.status();
    const linkedSet = new Set(status.linkedFiles);
    const linkedEntries = status.selection.filter((e) => linkedSet.has(e.destRel));

    if (!linkedEntries.length) {
      const hint = status.selection.length ? 'selected files are not linked yet — run link first' : 'nothing selected';
      return { events: [{ type: 'WARN', text: `nothing to consolidate (${hint})` }] };
    }

    return consolidateLinked(this.workspaceDir, linkedEntries, newBranch, { dryRun: this.dryRun, force: this.force });
  }

  async listBranches(): Promise<string[]> {
    return dedupeBranchNames(await listAllBranchRefs(this.workspaceDir));
  }

  // Resolves gitignore patterns for the given dest paths and appends
  // whichever are missing to the target repo's root .gitignore.
  async fixGitignore(destRels: string[]): Promise<{ added: string[] }> {
    return ensurePatterns(this.repoRoot, destRels.map(patternFor), this.dryRun);
  }
}
