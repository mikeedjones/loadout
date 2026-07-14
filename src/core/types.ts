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

// A bulk destination-prefix rule for files under one skills repo, matched
// against srcRel by exact match or directory-prefix — see pathOverrides.ts.
export interface PathOverride {
  match: string;
  destPrefix: string;
}

// One configured skills repo: its own tooling-repo checkout, linked into a
// subpath of the shared target repo. Several of these can point at the same
// repoRoot at once (see CoreOptions) — destPrefix/pathOverrides are what let
// them land in different places instead of colliding.
export interface RepoSource {
  name: string;
  workspaceDir: string;
  remoteUrl?: string; // set when `repo` was a git URL, cloned into workspaceDir
  sourcePath?: string; // subdir within each branch holding content; default 'repo' for zero-config sources, '' for loadout.repos entries
  rename?: Record<string, string>; // placeholder/filename -> replacement; default {'<AGENTS>': '.claude', 'AGENTS.md': 'CLAUDE.md'}; {} disables
  destPrefix?: string; // default ''
  pathOverrides?: PathOverride[];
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
