import * as vscode from 'vscode';
import { refreshStatus, state } from '../state';
import { runOp, withProgress } from '../runOp';
import { reportResult } from './shared';

// Deselects every selected file across every source/branch — and removes
// every link, unlike Clean which leaves the selection (and so restores on
// the next Link) untouched. Lives on the Selection view's title bar since it
// isn't scoped to one branch.
export async function cmdDeselectAll(): Promise<void> {
  if (!(state.status.selection || []).length) return;
  const pick = await vscode.window.showWarningMessage(
    'Deselect every file and remove every link loadout created?',
    { modal: true }, 'Deselect all'
  );
  if (pick !== 'Deselect all') return;
  const res = await withProgress('Loadout: deselecting all…', () => runOp({}, (core) => core.disableAll()));
  await refreshStatus();
  reportResult('deselect all', res);
}
