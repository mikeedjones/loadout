import * as vscode from 'vscode';
import { LoadoutTreeItem, refreshStatus } from '../state';
import { runOp, withProgress } from '../runOp';
import { reportResult } from './shared';

// Fired by both tree views' onDidChangeCheckboxState — ticking/unticking a
// file toggles it into/out of the selection.
export async function cmdToggleFile(item: LoadoutTreeItem): Promise<void> {
  const meta = item.loadout;
  if (!meta) return;
  const enabling = item.checkboxState === vscode.TreeItemCheckboxState.Checked;
  const action = enabling ? 'enable' : 'disable';
  const res = await withProgress(
    `Loadout: ${enabling ? 'enabling' : 'disabling'} ${meta.srcRel}…`,
    () => runOp({}, (core) => (enabling ? core.enable(meta.source, meta.branch, meta.srcRel) : core.disable(meta.source, meta.branch, meta.srcRel)))
  );
  await refreshStatus();
  reportResult(action, res);
}
