// Turns core data (StatusResult, ListEntry[]) into the plain row objects the
// extension's two tree views render. No `vscode` import on purpose — the
// icon/tooltip/description decisions here are real branching logic and
// should be testable without a `vscode` module; extension.ts just maps these
// rows onto vscode.TreeItem.

import * as path from 'path';
import { ListEntry, StatusResult } from './core/types';

export type SelectionRowStatus = 'linked' | 'clashing' | 'pending';

export interface SelectionRow {
  destRel: string;
  description: string;
  dest: string;
  status: SelectionRowStatus;
  tooltip: string;
  source: string;
  branch: string;
  srcRel: string;
}

export type SelectionRows =
  | { kind: 'error'; message: string }
  | { kind: 'empty' }
  | { kind: 'rows'; rows: SelectionRow[] };

// A selected file that isn't in the linked-files set failed to link — but
// that's not necessarily a clash: it could just be unsynced since a `clean`
// (which deliberately removes links without touching the selection).
// `clashes` is what actually distinguishes the two — see README: "Handling
// clashes".
export function buildSelectionRows(
  status: StatusResult & { error?: string },
  sourceNames: string[]
): SelectionRows {
  if (status.error) return { kind: 'error', message: status.error };

  const selection = status.selection || [];
  if (!selection.length) return { kind: 'empty' };

  const repoRoot = status.repoRoot || '';
  const multiSource = sourceNames.length > 1;
  const linked = new Set(status.linkedFiles || []);
  const clashing = new Set(status.clashes || []);

  const rows = selection.map((entry): SelectionRow => {
    const dest = path.join(repoRoot, entry.destRel);
    const description = multiSource
      ? `${entry.source} · ${entry.branch}:${entry.srcRel}`
      : `${entry.branch}:${entry.srcRel}`;
    const overrideNote = entry.destOverride ? '\n(custom destination)' : '';

    let rowStatus: SelectionRowStatus;
    let tooltip: string;
    if (linked.has(entry.destRel)) {
      rowStatus = 'linked';
      tooltip = `${dest}\nfrom ${entry.source}:${entry.branch}:${entry.srcRel}${overrideNote}`;
    } else if (clashing.has(entry.destRel)) {
      rowStatus = 'clashing';
      tooltip =
        `${dest}\nselected from ${entry.source}:${entry.branch}:${entry.srcRel}${overrideNote}, but not currently linked.\n` +
        'This is a clash with another selected file that maps to the same ' +
        'destination — see the Output channel for the CONFLICT line, then ' +
        'uncheck one of the two (or use Set destination… to move one).';
    } else {
      rowStatus = 'pending';
      tooltip =
        `${dest}\nselected from ${entry.source}:${entry.branch}:${entry.srcRel}${overrideNote}, but not currently linked.\n` +
        'Run Link to sync it in — this usually just means nothing has been ' +
        'synced since a Clean.';
    }

    return {
      destRel: entry.destRel,
      description,
      dest,
      status: rowStatus,
      tooltip,
      source: entry.source,
      branch: entry.branch,
      srcRel: entry.srcRel,
    };
  });

  return { kind: 'rows', rows };
}

export interface BranchFileRow {
  srcRel: string;
  destRel: string;
  checked: boolean;
  tooltip?: string;
}

export interface BranchFileRows {
  rows: BranchFileRow[];
  // destRels skipped because they aren't matched by a glob in the target
  // repo's root .gitignore — see LoadoutCore#list. Surfaced separately so
  // callers can explain the (otherwise silently empty) gap rather than just
  // dropping these entries.
  notGitignoredDestRels: string[];
}

export function buildBranchFileRows(entries: ListEntry[]): BranchFileRows {
  const rows: BranchFileRow[] = [];
  const notGitignoredDestRels: string[] = [];
  for (const entry of entries) {
    if (entry.state === 'SKIP') {
      notGitignoredDestRels.push(entry.destRel);
      continue;
    }
    rows.push({
      srcRel: entry.srcRel,
      destRel: entry.destRel,
      checked: entry.state === 'ON',
      tooltip: entry.state === 'ON' && entry.destOverride ? `custom destination: ${entry.destOverride}` : undefined,
    });
  }
  return { rows, notGitignoredDestRels };
}

export function filterBranchNames(names: string[], filter: string): string[] {
  const needle = filter.toLowerCase();
  return needle ? names.filter((name) => name.toLowerCase().includes(needle)) : names;
}
