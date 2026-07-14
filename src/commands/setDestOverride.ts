import * as vscode from 'vscode';
import { LoadoutTreeItem, reloadAll, state } from '../state';
import { runOp, withProgress } from '../runOp';
import { reportResult } from './shared';

// Opens an input box to set (or clear) one file's destination override,
// bypassing whatever its repo's destPrefix/pathOverrides would otherwise
// produce — the way to resolve a clash by moving one side out of the way, or
// to give one skill a bespoke destination.
export async function cmdSetDestOverride(item: LoadoutTreeItem): Promise<void> {
  const meta = item?.loadout;
  if (!meta?.srcRel) return;

  const known = (state.status.selection || []).find(
    (e) => e.source === meta.source && e.branch === meta.branch && e.srcRel === meta.srcRel
  );
  const current = known?.destRel ?? (typeof item.description === 'string' ? item.description : '');

  const value = await vscode.window.showInputBox({
    prompt: `Destination path for ${meta.srcRel} (relative to the target repo). Leave empty to reset to default.`,
    value: current,
  });
  if (value === undefined) return; // cancelled

  const destOverride = value.trim() || undefined;
  const res = await withProgress(
    `Loadout: setting destination for ${meta.srcRel}…`,
    () => runOp({}, (core) => core.setDestOverride(meta.source, meta.branch, meta.srcRel, destOverride))
  );
  await reloadAll();
  reportResult(destOverride ? 'set destination' : 'reset destination', res);
}
