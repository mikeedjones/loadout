// Runs one LoadoutCore operation end-to-end: resolves the target, logs every
// WorkspaceEvent it produces to the output channel, and turns success/failure
// into the plain OpResult that ./reportPlan's planReport/planConsolidateResult
// decide how to report. Replaces the old subprocess-spawning `runScript` —
// the core now runs in-process.

import * as vscode from 'vscode';
import { LoadoutCore } from './core/workspace';
import { WorkspaceEvent } from './core/types';
import { formatEventLine } from './format';
import { OpResult } from './reportPlan';
import { logLine } from './state';
import { getCore, resolveTarget } from './target';

const NOT_FOUND_HINT = 'Open the loadout tooling repo, or set loadout.workspaceRoot / loadout.repos.';

export async function runOp(
  opts: { dryRun?: boolean; force?: boolean },
  fn: (core: LoadoutCore) => Promise<{ events: WorkspaceEvent[] }>
): Promise<OpResult> {
  const t = await resolveTarget();
  const core = getCore(t, opts);
  if (!core) {
    const msg = t.error || 'could not resolve the loadout tooling repo (a git repo with a repo/ dir on some branch).';
    logLine(`! ${msg}`);
    return {
      events: [],
      failed: true,
      notFound: true,
      errorMessage: t.error || NOT_FOUND_HINT,
    };
  }
  try {
    const { events } = await fn(core);
    for (const e of events) logLine(formatEventLine(e).text);
    return { events, failed: false };
  } catch (err: any) {
    logLine(`! ${err.message}`);
    return { events: [], failed: true, errorMessage: err.message };
  }
}

export function withProgress<T>(title: string, task: () => Promise<T>): Thenable<T> {
  return vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title, cancellable: false },
    task
  );
}
