// Helpers shared by several command handlers: turning an OpResult into the
// right toast (backed by the pure decision logic in ../reportPlan), the
// gitignore-fix retry flow one of those toasts can trigger, and the two
// "which branch's files" prompts used by link.ts's empty-selection fallback
// and the inline "select all" tree icon (selectAllInBranch.ts).

import * as vscode from 'vscode';
import { LoadoutCore } from '../core/workspace';
import { WorkspaceEvent } from '../core/types';
import { OpResult, planConsolidateResult, planReport } from '../reportPlan';
import { runOp, withProgress } from '../runOp';
import { logLine, output, refreshStatus } from '../state';
import { getCore, resolveTarget } from '../target';

export function reportResult(verb: string, res: OpResult): void {
  const plan = planReport(verb, res);
  switch (plan.kind) {
    case 'notFound':
    case 'failed':
      vscode.window.showErrorMessage(plan.message, 'Show output').then((p) => {
        if (p === 'Show output') output.show(true);
      });
      return;
    case 'gitignoreWarning':
      vscode.window.showWarningMessage(plan.message, 'Add to .gitignore & retry', 'Show output').then((pick) => {
        if (pick === 'Show output') { output.show(true); return; }
        if (pick === 'Add to .gitignore & retry') {
          fixGitignoreAndRetry(verb, plan.skippedDestRels, (core) => core.link());
        }
      });
      return;
    case 'clashWarning':
      vscode.window.showWarningMessage(plan.message, 'Show output').then((p) => {
        if (p === 'Show output') output.show(true);
      });
      return;
    case 'info':
      vscode.window.showInformationMessage(plan.message);
      return;
  }
}

export function reportConsolidateResult(res: OpResult, branch: string): void {
  const plan = planConsolidateResult(res, branch);
  switch (plan.kind) {
    case 'notFound':
    case 'failed':
      reportResult(`consolidate into ${branch}`, res);
      return;
    case 'created':
      vscode.window.showInformationMessage(plan.message);
      return;
    case 'noop':
      vscode.window.showWarningMessage(plan.message, 'Show output').then((p) => {
        if (p === 'Show output') output.show(true);
      });
      return;
  }
}

export async function fixGitignoreAndRetry(
  verb: string,
  destRels: string[],
  retry: (core: LoadoutCore) => Promise<{ events: WorkspaceEvent[] }>
): Promise<void> {
  const res = await withProgress('Loadout: adding to .gitignore…', () =>
    runOp({}, async (core) => {
      const { added } = await core.fixGitignore(destRels);
      logLine(`added to .gitignore: ${added.join(', ')}`);
      return retry(core);
    })
  );
  await refreshStatus();
  reportResult(verb, res);
}

// Adds every file in `branch` (of `source`) to the selection — `enable
// <source> <branch>` with no src — shared by the inline "select all" icon
// (selectAllInBranch.ts) and link.ts's empty-selection fallback.
export function selectAllInBranch(source: string, branch: string): Thenable<OpResult> {
  return withProgress(
    `Loadout: selecting all files in ${branch}…`,
    () => runOp({}, (core) => core.enable(source, branch))
  );
}

// The empty-selection fallback for Link: asks which repo (if more than one
// is configured) and then which branch to select everything from.
export async function pickBranchForSelectAll(): Promise<{ source: string; branch: string } | undefined> {
  const core = getCore(await resolveTarget());
  if (!core) {
    vscode.window.showErrorMessage('Loadout: no branches found to select files from.');
    return undefined;
  }

  let source: string;
  if (core.sources.length > 1) {
    const pick = await vscode.window.showQuickPick(
      core.sources.map((s) => s.name),
      { placeHolder: 'Nothing selected yet — pick a repo to select files from' }
    );
    if (!pick) return undefined;
    source = pick;
  } else {
    source = core.sources[0].name;
  }

  const branches = await core.listBranches(source);
  if (!branches.length) {
    vscode.window.showErrorMessage('Loadout: no branches found to select files from.');
    return undefined;
  }
  const branch = await vscode.window.showQuickPick(branches, {
    placeHolder: 'Nothing selected yet — pick a branch to select all its files from',
  });
  return branch ? { source, branch } : undefined;
}
