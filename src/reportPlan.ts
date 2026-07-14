// Decides which toast (info/warning/error), message text, and follow-up data
// a command's result should surface. No `vscode` import on purpose —
// extension.ts just switches on `kind` to pick the vscode.window.show*Message
// call and wire up buttons; the branching itself lives here so it can be
// tested without a `vscode` module.

import { clashEvents, summariseEvents } from './format';
import { WorkspaceEvent } from './core/types';

export interface OpResult {
  events: WorkspaceEvent[];
  failed: boolean;
  errorMessage?: string;
  notFound?: boolean;
}

export type ReportPlan =
  | { kind: 'notFound'; message: string }
  | { kind: 'failed'; message: string }
  | { kind: 'gitignoreWarning'; message: string; skippedDestRels: string[] }
  | { kind: 'clashWarning'; message: string }
  | { kind: 'info'; message: string };

export function planReport(verb: string, res: OpResult): ReportPlan {
  if (res.notFound) {
    return { kind: 'notFound', message: `Loadout: ${res.errorMessage}` };
  }
  if (res.failed) {
    return { kind: 'failed', message: `Loadout: ${verb} failed — ${res.errorMessage || 'see output'}` };
  }

  const summary = summariseEvents(res.events);
  const notGitignored = res.events.filter(
    (e): e is Extract<WorkspaceEvent, { type: 'SKIP' }> => e.type === 'SKIP' && e.code === 'NOT_GITIGNORED'
  );
  if (notGitignored.length) {
    const noun = notGitignored.length === 1 ? 'file' : 'files';
    return {
      kind: 'gitignoreWarning',
      message: `Loadout: ${verb} done (${summary}) — ${notGitignored.length} ${noun} skipped (no matching .gitignore pattern).`,
      skippedDestRels: notGitignored.map((e) => e.destRel),
    };
  }

  const clashes = clashEvents(res.events);
  if (clashes.length) {
    const noun = clashes.length === 1 ? 'clash' : 'clashes';
    return {
      kind: 'clashWarning',
      message: `Loadout: ${verb} done (${summary}) — ${clashes.length} ${noun} left unlinked, see Selection.`,
    };
  }

  return { kind: 'info', message: `Loadout: ${verb} done (${summary}).` };
}

export type ConsolidatePlan =
  | { kind: 'notFound' | 'failed'; message: string }
  | { kind: 'created'; message: string }
  | { kind: 'noop'; message: string };

export function planConsolidateResult(res: OpResult, branch: string): ConsolidatePlan {
  if (res.notFound || res.failed) {
    const inner = planReport(`consolidate into ${branch}`, res);
    // inner.kind is guaranteed to be 'notFound' or 'failed' here, since res
    // matches one of those two guard clauses at the top of planReport.
    return inner as Extract<ReportPlan, { kind: 'notFound' | 'failed' }>;
  }

  const created = res.events.find(
    (e): e is Extract<WorkspaceEvent, { type: 'CONSOLIDATE' }> => e.type === 'CONSOLIDATE'
  );
  if (created) {
    return {
      kind: 'created',
      message: `Loadout: created branch '${created.branch}' with ${created.fileCount} file(s).`,
    };
  }

  const warn = res.events.find((e): e is Extract<WorkspaceEvent, { type: 'WARN' }> => e.type === 'WARN');
  return { kind: 'noop', message: `Loadout: consolidate did nothing${warn ? ` — ${warn.text}` : ''}.` };
}
