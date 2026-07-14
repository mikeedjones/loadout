// LoadoutCore: the orchestrator. Every branch's files are read from an
// on-demand git worktree, so files from any number of branches (and any
// number of configured repo sources) can be linked in side by side. Which
// files are linked is tracked as an explicit selection, independent of any
// one branch's checkout.
//
// A core instance can span several repo "sources" — each its own tooling
// checkout with its own selection/manifest files — all landing under one
// shared repoRoot. destPrefix/pathOverrides/per-file destOverride (see
// destRelFor below) are what let several sources coexist without colliding.
//
// If two selected files (from any source/branch) remap to the same
// destination — e.g. two sources each land at the same subpath, or two
// branches each have their own root AGENTS.md — that's a clash: neither is
// linked (no silently-picked winner). Only files whose remapped destination
// matches a glob in the target repo's *root* .gitignore are linked, so the
// symlinks never show up in the target repo's git status.

import * as fs from 'fs';
import * as path from 'path';

import { consolidateLinked } from './consolidate';
import { destRelFor as baseDestRelFor } from './linkPaths';
import { createSymlink, isOurLink, pruneEmptyDirs } from './linker';
import * as manifestStore from './manifestStore';
import { dedupeBranchNames } from './branchNames';
import { ignoredByRootGitignore, patternFor, ensurePatterns } from './gitignore';
import { matchPathOverride } from './pathOverrides';
import * as selectionStore from './selectionStore';
import {
  CoreOptions,
  ListEntry,
  ListResult,
  RepoRootNotFoundError,
  RepoSource,
  SelectionEntry,
  StatusResult,
  WorkspaceEvent,
} from './types';
import { listAllBranchRefs } from './gitPlumbing';
import { branchFiles, ensureWorktree, pruneWorktrees, worktreePathFor } from './worktrees';

const DEFAULT_RENAME: Record<string, string> = { '<AGENTS>': '.claude', 'AGENTS.md': 'CLAUDE.md' };

// A selection pair read from one source's own selection file, tagged with
// which source it came from — the shape every cross-source operation
// (clash detection, syncing) works over.
interface SourcedPair {
  source: string;
  branch: string;
  srcRel: string;
  destOverride?: string;
}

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

// Joins a destPrefix (from a source's own default, a pathOverride, or '')
// in front of a computed destRel. Trims stray slashes rather than rejecting
// them outright — the traversal guard is resolveInsideRoot below, which runs
// on the final joined path regardless of which layer produced it.
function joinDestRel(prefix: string, base: string): string {
  const trimmed = prefix.replace(/^\/+/, '').replace(/\/+$/, '');
  return trimmed ? `${trimmed}/${base}` : base;
}

// Resolves `rel` against `root` and returns the resolved absolute path only
// if it lands strictly inside `root` (never equal to it — these are always
// files, never the root itself). `srcRel` comes straight from `git ls-tree`
// output, and `destRel` is a literal string transform of it (see
// linkPaths.ts, pathOverrides.ts, and destOverride) — none of those layers
// strip or reject '..' segments, so a hand-crafted git tree entry or a
// careless override could otherwise make syncSelection read from or write
// to somewhere outside the intended worktree/repo directory.
function resolveInsideRoot(root: string, rel: string): string | undefined {
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(resolvedRoot, rel);
  return resolved.startsWith(resolvedRoot + path.sep) ? resolved : undefined;
}

export class LoadoutCore {
  readonly repoRoot: string;
  readonly sources: RepoSource[];
  private readonly sourcesByName: Map<string, RepoSource>;
  private readonly dryRun: boolean;
  private readonly force: boolean;

  constructor(opts: CoreOptions) {
    if (!path.isAbsolute(opts.repoRoot)) {
      throw new RepoRootNotFoundError(`target repo must be an absolute path: ${opts.repoRoot}`);
    }
    if (!fs.existsSync(opts.repoRoot) || !fs.statSync(opts.repoRoot).isDirectory()) {
      throw new RepoRootNotFoundError(`target repo not found: ${opts.repoRoot}`);
    }
    if (!opts.sources.length) {
      throw new Error('at least one repo source is required');
    }
    const seen = new Set<string>();
    for (const s of opts.sources) {
      if (seen.has(s.name)) throw new Error(`duplicate repo source name: ${s.name}`);
      seen.add(s.name);
    }

    this.repoRoot = path.resolve(opts.repoRoot);
    this.sources = opts.sources;
    this.sourcesByName = new Map(opts.sources.map((s) => [s.name, s]));
    this.dryRun = opts.dryRun ?? false;
    this.force = opts.force ?? false;
  }

  private sourceByName(name: string): RepoSource {
    const source = this.sourcesByName.get(name);
    if (!source) throw new Error(`unknown repo source: ${name}`);
    return source;
  }

  // Implements the destination-resolution precedence: an explicit per-file
  // destOverride wins outright; otherwise a matching pathOverride's prefix,
  // then the source's own destPrefix, then no prefix at all — each layered
  // in front of the source's rename mapping (an empty {} mirrors paths
  // unchanged, e.g. for a repo that doesn't use the <AGENTS> convention).
  private destRelFor(source: RepoSource, pair: { srcRel: string; destOverride?: string }): string {
    if (pair.destOverride) return pair.destOverride;
    const base = baseDestRelFor(pair.srcRel, source.rename ?? DEFAULT_RENAME);
    const prefix = matchPathOverride(source.pathOverrides, pair.srcRel) ?? source.destPrefix ?? '';
    return joinDestRel(prefix, base);
  }

  // Builds the combined cross-source view every operation (clash detection,
  // syncing, status) works from: each source's own selection file, tagged
  // with its source name. `fresh` lets a caller that just computed a
  // source's new selection in memory (enable/disable/setDestOverride/
  // disableAll) substitute that in-memory value instead of re-reading the
  // file — selectionStore.write is a no-op under dry run, so re-reading
  // unconditionally would silently drop the very change a dry run is
  // supposed to preview.
  private combinedPairs(fresh: Map<string, selectionStore.SelectionPair[]> = new Map()): SourcedPair[] {
    const pairs: SourcedPair[] = [];
    for (const source of this.sources) {
      const raw = fresh.get(source.name) ?? selectionStore.read(source.workspaceDir);
      for (const p of raw) {
        pairs.push({ source: source.name, branch: p.branch, srcRel: p.srcRel, destOverride: p.destOverride });
      }
    }
    return pairs;
  }

  // Groups selection pairs (from any source) by their remapped destination —
  // the same check both sync (to find real link conflicts) and status (to
  // report them read-only) need. Grouping the combined cross-source list is
  // what makes a clash between two different sources' files visible, not
  // just a clash within one source's own selections.
  private groupByDest(pairs: SourcedPair[]): Map<string, { source: string; branch: string; srcRel: string }[]> {
    const map = new Map<string, { source: string; branch: string; srcRel: string }[]>();
    for (const p of pairs) {
      const destRel = this.destRelFor(this.sourceByName(p.source), p);
      const owners = map.get(destRel) ?? [];
      owners.push({ source: p.source, branch: p.branch, srcRel: p.srcRel });
      map.set(destRel, owners);
    }
    return map;
  }

  // Remove every symlink recorded in any source's manifest that is still
  // ours.
  private async cleanLinks(): Promise<WorkspaceEvent[]> {
    const events: WorkspaceEvent[] = [];
    for (const source of this.sources) {
      for (const destRel of manifestStore.read(source.workspaceDir)) {
        const dest = path.join(this.repoRoot, destRel);
        if (!isOurLink(dest, source.workspaceDir)) continue;
        if (this.dryRun) {
          events.push({ type: 'DRY', text: `rm -f ${dest}` });
        } else {
          fs.rmSync(dest, { force: true });
        }
        pruneEmptyDirs(this.repoRoot, path.dirname(dest), this.dryRun);
        events.push({ type: 'UNLINK', destRel });
      }
      manifestStore.clear(source.workspaceDir, this.dryRun);
    }
    return events;
  }

  // Write per-file symlinks for `pairs` (combined across every source),
  // rebuilding each source's own manifest, then prune any worktrees the
  // (possibly just-changed) selection no longer needs. Takes `pairs`
  // explicitly rather than re-reading every source's selection file, so a
  // dry run previews the change being made right now — not whatever was
  // last persisted (selectionStore.write is itself a no-op under dry run).
  private async syncSelection(pairs: SourcedPair[]): Promise<WorkspaceEvent[]> {
    const events: WorkspaceEvent[] = [];
    const grouped = this.groupByDest(pairs);
    const manifestEntries = new Map<string, string[]>(this.sources.map((s) => [s.name, [] as string[]]));

    for (const [destRel, owners] of grouped) {
      if (owners.length > 1) {
        events.push({ type: 'CONFLICT', destRel, owners });
        continue;
      }
      const { source: sourceName, branch, srcRel } = owners[0];
      const source = this.sourceByName(sourceName);

      // Guard against traversal before anything else touches the
      // filesystem — a hand-crafted git tree in the tooling repo, or a
      // careless destPrefix/destOverride, could contain a '..' segment that
      // survives the string-transform layers above, so the worktree/repo
      // dir is never a safe boundary to assume without checking.
      // `worktreePathFor` is deterministic (same path ensureWorktree would
      // return) so this doesn't need the worktree to exist yet.
      const srcRoot = path.join(worktreePathFor(source.workspaceDir, branch), source.sourcePath ?? 'repo');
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

      const { event: wtEvent } = await ensureWorktree(source.workspaceDir, branch, this.dryRun);
      if (wtEvent) events.push(wtEvent);

      const destDir = path.dirname(dest);
      const target = path.relative(destDir, src);

      if (fs.existsSync(srcRoot) && !fs.existsSync(src) && !isSymlink(src)) {
        events.push({ type: 'WARN', text: `${destRel} (${sourceName}:${branch}:${srcRel} not found)` });
      }

      if (isSymlinkTo(dest, target)) {
        manifestEntries.get(sourceName)!.push(destRel);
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
      manifestEntries.get(sourceName)!.push(destRel);
      events.push({ type: 'LINK', destRel, target });
    }

    for (const source of this.sources) {
      manifestStore.write(source.workspaceDir, manifestEntries.get(source.name) ?? [], this.dryRun);
    }

    for (const source of this.sources) {
      const needed = [...new Set(pairs.filter((p) => p.source === source.name).map((p) => p.branch))];
      events.push(...(await pruneWorktrees(source.workspaceDir, needed, this.dryRun)));
    }

    return events;
  }

  // Adds one file to one source's selection (every file in `branch`, merged
  // into whatever else is already selected in that source, if srcRel is
  // omitted), then resyncs against the combined selection across every
  // source — so a new selection here can surface (or resolve) a clash with
  // another source's untouched selection.
  async enable(source: string, branch: string, srcRel?: string): Promise<{ events: WorkspaceEvent[] }> {
    const src = this.sourceByName(source);
    let pairs = selectionStore.read(src.workspaceDir);
    if (srcRel) {
      pairs = selectionStore.add(pairs, branch, srcRel);
    } else {
      for (const f of await branchFiles(src.workspaceDir, branch, src.sourcePath)) {
        pairs = selectionStore.add(pairs, branch, f);
      }
    }
    selectionStore.write(src.workspaceDir, pairs, this.dryRun);

    const events: WorkspaceEvent[] = [];
    events.push(...(await this.cleanLinks()));
    events.push(...(await this.syncSelection(this.combinedPairs(new Map([[source, pairs]])))));
    return { events };
  }

  // Removes one file from one source's selection (every selected file in
  // `branch` if srcRel is omitted), then resyncs across every source.
  async disable(source: string, branch: string, srcRel?: string): Promise<{ events: WorkspaceEvent[] }> {
    const src = this.sourceByName(source);
    let pairs = selectionStore.read(src.workspaceDir);
    pairs = srcRel ? selectionStore.remove(pairs, branch, srcRel) : pairs.filter((p) => p.branch !== branch);
    selectionStore.write(src.workspaceDir, pairs, this.dryRun);

    const events: WorkspaceEvent[] = [];
    events.push(...(await this.cleanLinks()));
    events.push(...(await this.syncSelection(this.combinedPairs(new Map([[source, pairs]])))));
    return { events };
  }

  // Sets (or, when destOverride is undefined, clears) the destination
  // override for one already-selected file, then resyncs — this is how a
  // single file gets moved out of the way of a clash, or given a bespoke
  // destination that neither the source's destPrefix nor its pathOverrides
  // cover.
  async setDestOverride(
    source: string,
    branch: string,
    srcRel: string,
    destOverride: string | undefined
  ): Promise<{ events: WorkspaceEvent[] }> {
    const src = this.sourceByName(source);
    let pairs = selectionStore.read(src.workspaceDir);
    pairs = selectionStore.setDestOverride(pairs, branch, srcRel, destOverride);
    selectionStore.write(src.workspaceDir, pairs, this.dryRun);

    const events: WorkspaceEvent[] = [];
    events.push(...(await this.cleanLinks()));
    events.push(...(await this.syncSelection(this.combinedPairs(new Map([[source, pairs]])))));
    return { events };
  }

  // Empties the selection across every source at once, then syncs — removes
  // every link and prunes every worktree, unlike `clean`, which only removes
  // links and leaves the selection (and thus a subsequent `link`) untouched.
  async disableAll(): Promise<{ events: WorkspaceEvent[] }> {
    const emptied = new Map(this.sources.map((s) => [s.name, [] as selectionStore.SelectionPair[]]));
    for (const source of this.sources) {
      selectionStore.write(source.workspaceDir, [], this.dryRun);
    }

    const events: WorkspaceEvent[] = [];
    events.push(...(await this.cleanLinks()));
    events.push(...(await this.syncSelection(this.combinedPairs(emptied))));
    return { events };
  }

  async link(): Promise<{ events: WorkspaceEvent[] }> {
    const events: WorkspaceEvent[] = [];
    events.push(...(await this.cleanLinks()));
    events.push(...(await this.syncSelection(this.combinedPairs())));
    return { events };
  }

  async clean(): Promise<{ events: WorkspaceEvent[] }> {
    return { events: await this.cleanLinks() };
  }

  async list(source: string, branch: string): Promise<ListResult> {
    const src = this.sourceByName(source);
    const selected = new Map(
      selectionStore.read(src.workspaceDir).filter((p) => p.branch === branch).map((p) => [p.srcRel, p] as const)
    );

    const entries: ListEntry[] = [];
    for (const srcRel of await branchFiles(src.workspaceDir, branch, src.sourcePath)) {
      const pair = selected.get(srcRel);
      const destRel = this.destRelFor(src, pair ?? { srcRel });
      if (!(await ignoredByRootGitignore(this.repoRoot, destRel))) {
        entries.push({ state: 'SKIP', srcRel, destRel, reason: 'no matching glob in root .gitignore' });
        continue;
      }
      entries.push(pair ? { state: 'ON', srcRel, destRel, destOverride: pair.destOverride } : { state: 'OFF', srcRel, destRel });
    }
    return { branch, entries };
  }

  async status(): Promise<StatusResult> {
    const pairs = this.combinedPairs();
    const selection: SelectionEntry[] = pairs.map((p) => ({
      source: p.source,
      branch: p.branch,
      srcRel: p.srcRel,
      destRel: this.destRelFor(this.sourceByName(p.source), p),
      destOverride: p.destOverride,
    }));
    const clashes = [...this.groupByDest(pairs).entries()]
      .filter(([, owners]) => owners.length > 1)
      .map(([destRel]) => destRel);

    return {
      repoRoot: this.repoRoot,
      selection,
      linkedFiles: this.sources.flatMap((s) => manifestStore.read(s.workspaceDir)),
      clashes,
    };
  }

  // Bundles every currently-linked selection entry from one source into one
  // new branch of that source's own tooling repo — see core/consolidate.ts.
  // Filtering on linkedFiles (not just selection) means an entry that never
  // resolved a destination clash at link time is already excluded here, same
  // as it's excluded from what actually landed on disk. Consolidation stays
  // inherently single-source: it creates a branch in one git checkout.
  async consolidate(source: string, newBranch: string): Promise<{ events: WorkspaceEvent[] }> {
    const src = this.sourceByName(source);
    const status = await this.status();
    const linkedSet = new Set(status.linkedFiles);
    const linkedEntries = status.selection.filter((e) => e.source === source && linkedSet.has(e.destRel));

    if (!linkedEntries.length) {
      const hasSelection = status.selection.some((e) => e.source === source);
      const hint = hasSelection ? 'selected files are not linked yet — run link first' : 'nothing selected';
      return { events: [{ type: 'WARN', text: `nothing to consolidate (${hint})` }] };
    }

    return consolidateLinked(src.workspaceDir, linkedEntries, newBranch, {
      dryRun: this.dryRun,
      force: this.force,
      sourcePath: src.sourcePath,
    });
  }

  async listBranches(source: string): Promise<string[]> {
    const src = this.sourceByName(source);
    return dedupeBranchNames(await listAllBranchRefs(src.workspaceDir));
  }

  // Resolves gitignore patterns for the given dest paths and appends
  // whichever are missing to the target repo's root .gitignore. Shared
  // across every source since it's scoped to the (single) repoRoot.
  async fixGitignore(destRels: string[]): Promise<{ added: string[] }> {
    return ensurePatterns(this.repoRoot, destRels.map(patternFor), this.dryRun);
  }
}
