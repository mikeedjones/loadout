// Turns core data (WorkspaceEvent[], StatusResult, ListResult) into the text
// the CLI prints, and the short summaries the extension shows in toasts. No
// `vscode` import on purpose — this is shared between the CLI and the
// extension.

import { ListResult, StatusResult, WorkspaceEvent } from './core/types';

export const USAGE = `Usage:
  llm-workspace enable  <branch> [src]  [opts]   add one file to the
                                                  selection (every file in
                                                  <branch> if [src] is
                                                  omitted), then sync
  llm-workspace disable <branch> [src]  [opts]   remove one file from the
                                                  selection (every selected
                                                  file in <branch> if [src]
                                                  is omitted), then sync
  llm-workspace link            [opts]   re-sync symlinks from the current
                                          selection
  llm-workspace list    <branch>         list a branch's files and whether
                                          each is enabled
  llm-workspace clean           [opts]   remove all links we created
  llm-workspace status                   show the current selection and
                                          linked files
  llm-workspace consolidate <branch> [opts]   bundle every currently-linked
                                          file into one new branch (a fresh
                                          orphan commit); -f overwrites an
                                          existing branch of that name
  llm-workspace init             [opts]   scaffold a new tooling repo (run
                                          from your target repo root)
  llm-workspace help

  <src> is a file path relative to a branch's repo/ dir, as shown by \`list\`.
  There is no notion of a single "current branch": files from any number of
  branches can be selected side by side via enable/disable.

Options:
  -n              dry run: print what would happen, change nothing
  -f              force: replace an existing real file/symlink at a destination
  -a NAME         rename the source "<AGENTS>" dir to NAME (default: .claude)
  -c NAME         rename source "AGENTS.md" files to NAME (default: CLAUDE.md)
  -r REPO         target repo (default: the parent of the current directory)
  -w WORKSPACE    the tooling repo, i.e. the one containing repo/
                  (default: the current directory)
  -j, --json      print exactly one JSON value to stdout, nothing else
  -g, --fix-gitignore   after syncing, add any missing gitignore patterns for
                  files that were skipped for that reason, then sync once more
  -h, --help      show this help
`;

function formatBlock(label: string, items: string[], emptyText: string): string[] {
  return items.length ? [`${label}:`, ...items.map((i) => `  ${i}`)] : [`${label}:`, `  ${emptyText}`];
}

export function formatStatus(status: StatusResult): string {
  const lines: string[] = [];
  lines.push(`repo root: ${status.repoRoot}`);
  lines.push(
    ...formatBlock(
      'selection',
      status.selection.map((e) => `${e.branch}\t${e.srcRel}\t${e.destRel}`),
      '(none)'
    )
  );
  lines.push(...formatBlock('linked files', status.linkedFiles, '(none recorded)'));
  lines.push(...formatBlock('clashes', status.clashes, '(none)'));
  return `${lines.join('\n')}\n`;
}

export function formatListResult(list: ListResult): string {
  const lines = list.entries.map((e) =>
    e.state === 'SKIP' ? `SKIP\t${e.srcRel}\t${e.reason}` : `${e.state}\t${e.srcRel}\t${e.destRel}`
  );
  return lines.length ? `${lines.join('\n')}\n` : '';
}

export interface FormattedLine {
  stream: 'stdout' | 'stderr';
  text: string;
}

// Progress (things that happened, or would happen) goes to stdout;
// diagnostics (things the user should look at) go to stderr.
export function formatEventLine(e: WorkspaceEvent): FormattedLine {
  switch (e.type) {
    case 'LINK':
      return { stream: 'stdout', text: `LINK ${e.destRel} -> ${e.target}` };
    case 'OK':
      return { stream: 'stdout', text: `OK   ${e.destRel}` };
    case 'UNLINK':
      return { stream: 'stdout', text: `UNLINK ${e.destRel}` };
    case 'WORKTREE':
      return { stream: 'stdout', text: `WORKTREE ${e.branch} -> ${e.relPath}` };
    case 'UNWORKTREE':
      return { stream: 'stdout', text: `UNWORKTREE ${e.branch}` };
    case 'CONSOLIDATE':
      return { stream: 'stdout', text: `CONSOLIDATE ${e.branch} (${e.fileCount} file${e.fileCount === 1 ? '' : 's'})` };
    case 'DRY':
      return { stream: 'stdout', text: `DRY  ${e.text}` };
    case 'INFO':
      return { stream: 'stdout', text: e.text };
    case 'SKIP':
      return { stream: 'stderr', text: `SKIP ${e.destRel} (${e.reason})` };
    case 'WARN':
      return { stream: 'stderr', text: `WARN ${e.text}` };
    case 'CONFLICT': {
      const owners = e.owners.map((o) => `${o.branch}:${o.srcRel}`).join(', ');
      return { stream: 'stderr', text: `CONFLICT ${e.destRel} (${owners})` };
    }
  }
}

// Summarises a batch of events into a short toast string, e.g.
// "3 link, 1 skip".
const SUMMARISED_TYPES = ['LINK', 'OK', 'UNLINK', 'SKIP', 'DRY'] as const;

export function summariseEvents(events: WorkspaceEvent[]): string {
  const counts: Record<(typeof SUMMARISED_TYPES)[number], number> = { LINK: 0, OK: 0, UNLINK: 0, SKIP: 0, DRY: 0 };
  for (const e of events) {
    if ((SUMMARISED_TYPES as readonly string[]).includes(e.type)) {
      counts[e.type as (typeof SUMMARISED_TYPES)[number]]++;
    }
  }
  const parts = Object.entries(counts)
    .filter(([, n]) => n > 0)
    .map(([k, n]) => `${n} ${k.toLowerCase()}`);
  return parts.length ? parts.join(', ') : 'no changes';
}

// CONFLICT (two selected files clash on the same destination) and WARN (e.g.
// a selected file that no longer exists in its branch) are the diagnostics
// that shouldn't hide inside an otherwise-cheerful "N linked" toast.
export function clashEvents(events: WorkspaceEvent[]): WorkspaceEvent[] {
  return events.filter((e) => e.type === 'CONFLICT' || e.type === 'WARN');
}
