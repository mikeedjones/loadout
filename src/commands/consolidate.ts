import * as vscode from 'vscode';
import { reloadAll, state } from '../state';
import { runOp, withProgress } from '../runOp';
import { reportConsolidateResult } from './shared';

// Bundles every currently-linked file from one repo into one new branch of
// that repo's tooling checkout — a snapshot of this exact combination of
// files that can be shared or reused without needing to reconstruct the
// selection. Guards on nothing-linked up front so the input box isn't shown
// for a no-op; asks which repo when more than one has linked files.
export async function cmdConsolidate(): Promise<void> {
  const linked = new Set(state.status.linkedFiles || []);
  const linkedSources = [
    ...new Set((state.status.selection || []).filter((e) => linked.has(e.destRel)).map((e) => e.source)),
  ];
  if (!linkedSources.length) {
    vscode.window.showWarningMessage('Loadout: nothing is currently linked — select and link some files first.');
    return;
  }

  let source: string;
  if (linkedSources.length > 1) {
    const pick = await vscode.window.showQuickPick(linkedSources, { placeHolder: 'Which repo to consolidate?' });
    if (!pick) return;
    source = pick;
  } else {
    source = linkedSources[0];
  }

  const name = await vscode.window.showInputBox({
    prompt: 'New branch name for the consolidated selection',
    placeHolder: 'e.g. my-combined-setup',
    validateInput: (v) => (v.trim() ? undefined : 'branch name required'),
  });
  if (!name) return;

  const res = await withProgress(`Loadout: consolidating into ${name}…`, () => runOp({}, (core) => core.consolidate(source, name)));
  await reloadAll();
  reportConsolidateResult(res, name);
}
