// Shared data shapes for the loadout core, consumed by both the CLI
// (src/cli.ts) and the extension (src/extension.ts). No `vscode` import here
// on purpose — this module tree has to work standalone from a terminal.

export interface SelectionEntry {
  source: string;
  branch: string;
  srcRel: string;
  destRel: string;
  destOverride?: string;
}

export interface StatusResult {
  repoRoot: string;
  selection: SelectionEntry[];
  linkedFiles: string[];
  clashes: string[];
}

// A row from `list <source> <branch>` — kept distinct from WorkspaceEvent
// because a list row's SKIP ("this file has no gitignore pattern, so it's
// never selectable") and a sync's SKIP ("this selected file couldn't be
// linked this time") answer different questions, even though bash printed
// both as the same text marker.
export type ListEntry =
  | { state: 'ON'; srcRel: string; destRel: string; destOverride?: string }
  | { state: 'OFF'; srcRel: string; destRel: string }
  | { state: 'SKIP'; srcRel: string; destRel: string; reason: string };

export interface ListResult {
  branch: string;
  entries: ListEntry[];
}

// One step of a source's srcRel -> destRel transform — see
// linkPaths.ts#applyPathRules. `match` is a JS regex pattern (no delimiters,
// always applied with the `g` flag); `replace` is the replacement string and
// may reference capture groups ($1, $2, ...). Rules run in array order, each
// on the previous rule's output — a source-wide prefix is just the first
// rule (e.g. { match: '^', replace: 'backend/' }), and a later rule can
// still override anything an earlier one did by matching its output.
export interface PathRule {
  match: string;
  replace: string;
}

// Persisted, per-source narrowing of which branches this source ever shows
// (Browse branches, branch quick-picks) — distinct from the global,
// session-only substring filter in state.ts#branchFilter, which applies
// equally to every source and resets each session. `include`/`exclude` are
// JS regex patterns (no delimiters, always applied with the `g` flag): when
// `include` is set, only branches matching at least one pattern are kept;
// `exclude` is then applied on top, dropping any branch matching any of its
// patterns.
export interface BranchFilter {
  include?: string[];
  exclude?: string[];
}

// One configured skills repo: its own tooling-repo checkout, linked into a
// subpath of the shared target repo. Several of these can point at the same
// repoRoot at once (see CoreOptions) — pathRules is what lets them land in
// different places instead of colliding.
export interface RepoSource {
  name: string;
  workspaceDir: string;
  remoteUrl?: string; // set when `repo` was a git URL, cloned into workspaceDir
  sourcePath?: string; // subdir within each branch holding content; default 'repo' for zero-config sources, '' for loadout.repos entries
  pathRules?: PathRule[]; // srcRel -> destRel transform; default [{'<AGENTS>' -> '.claude'}, {trailing 'AGENTS.md' -> 'CLAUDE.md'}]; [] mirrors paths unchanged
  branchFilter?: BranchFilter; // narrows which of this source's branches are ever listed
}

export interface CoreOptions {
  repoRoot: string;
  sources: RepoSource[];
  dryRun?: boolean;
  force?: boolean;
}

// Emitted while switching/enabling/disabling/linking/cleaning. Carries
// structured data instead of the marker-line text bash printed, so callers
// can act on the fields directly rather than re-parsing a string.
export type WorkspaceEvent =
  | { type: 'LINK'; destRel: string; target: string }
  | { type: 'OK'; destRel: string }
  | { type: 'UNLINK'; destRel: string }
  | { type: 'SKIP'; destRel: string; code: 'NOT_GITIGNORED' | 'DEST_EXISTS' | 'OUTSIDE_ROOT'; reason: string }
  | { type: 'WARN'; text: string }
  | { type: 'CONFLICT'; destRel: string; owners: { source: string; branch: string; srcRel: string }[] }
  | { type: 'WORKTREE'; branch: string; relPath: string }
  | { type: 'UNWORKTREE'; branch: string }
  | { type: 'CONSOLIDATE'; branch: string; fileCount: number }
  | { type: 'DRY'; text: string }
  | { type: 'INFO'; text: string };

export class RepoRootNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RepoRootNotFoundError';
  }
}

export class WorktreeAddError extends Error {
  constructor(public readonly branch: string, public readonly stderr: string) {
    super(`failed to create worktree for branch '${branch}': ${stderr}`);
    this.name = 'WorktreeAddError';
  }
}

export class BranchExistsError extends Error {
  constructor(public readonly branch: string) {
    super(`branch '${branch}' already exists (use -f to overwrite)`);
    this.name = 'BranchExistsError';
  }
}
