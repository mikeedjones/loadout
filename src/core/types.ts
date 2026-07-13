// Shared data shapes for the llm-workspace core, consumed by both the CLI
// (src/cli.ts) and the extension (src/extension.ts). No `vscode` import here
// on purpose — this module tree has to work standalone from a terminal.

export interface SelectionEntry {
  branch: string;
  srcRel: string;
  destRel: string;
}

export interface StatusResult {
  repoRoot: string;
  selection: SelectionEntry[];
  linkedFiles: string[];
  clashes: string[];
}

// A row from `list <branch>` — kept distinct from WorkspaceEvent because a
// list row's SKIP ("this file has no gitignore pattern, so it's never
// selectable") and a sync's SKIP ("this selected file couldn't be linked
// this time") answer different questions, even though bash printed both as
// the same text marker.
export type ListEntry =
  | { state: 'ON'; srcRel: string; destRel: string }
  | { state: 'OFF'; srcRel: string; destRel: string }
  | { state: 'SKIP'; srcRel: string; reason: string };

export interface ListResult {
  branch: string;
  entries: ListEntry[];
}

export interface CoreOptions {
  workspaceDir: string;
  repoRoot: string;
  dryRun?: boolean;
  force?: boolean;
  agentsDir?: string; // default '.claude'
  agentsMdFile?: string; // default 'CLAUDE.md'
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
  | { type: 'CONFLICT'; destRel: string; owners: { branch: string; srcRel: string }[] }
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
