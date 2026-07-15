import * as vscode from 'vscode';
import { withProgress } from '../runOp';
import { logLine, refreshStatus } from '../state';
import { getCore, resolveTarget } from '../target';

// Triggered by the "N files not gitignored" warning row in Browse branches
// (see branchesProvider.ts#loadBranchFiles) — adds whatever patterns are
// missing for that branch's skipped destinations, then refreshes so the
// files show up as selectable. Unlike fixGitignoreAndRetry (shared.ts),
// there's no link to retry here: browsing doesn't sync anything itself.
export async function cmdFixBranchGitignore(source: string, branch: string, destRels: string[]): Promise<void> {
  const core = getCore(await resolveTarget());
  if (!core) {
    vscode.window.showErrorMessage('Loadout: could not resolve the loadout tooling repo.');
    return;
  }

  const { added } = await withProgress('Loadout: adding to .gitignore…', () => core.fixGitignore(destRels));
  logLine(`added to .gitignore: ${added.join(', ')}`);
  await refreshStatus();
  vscode.window.showInformationMessage(`Loadout: added ${added.length} pattern${added.length === 1 ? '' : 's'} to .gitignore.`);
}
