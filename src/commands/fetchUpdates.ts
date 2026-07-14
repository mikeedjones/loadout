import * as vscode from 'vscode';
import { gitFetch } from '../core/gitPlumbing';
import { withProgress } from '../runOp';
import { output, reloadAll } from '../state';
import { resolveTarget } from '../target';

// Manual refresh for a remote-backed `loadout.repos` source: clones happen
// once automatically (see state.ts#reloadAll), but nothing ever auto-fetches
// afterward, so this is the only way to pull in upstream changes.
export async function cmdFetchUpdates(): Promise<void> {
  const t = await resolveTarget();
  const remoteSources = t.sources.filter((s) => s.remoteUrl);
  if (!remoteSources.length) {
    vscode.window.showInformationMessage('Loadout: no remote repos configured.');
    return;
  }

  let source = remoteSources[0];
  if (remoteSources.length > 1) {
    const pick = await vscode.window.showQuickPick(
      remoteSources.map((s) => ({ label: s.name, source: s })),
      { placeHolder: 'Fetch updates for which repo?' }
    );
    if (!pick) return;
    source = pick.source;
  }

  try {
    await withProgress(`Loadout: fetching updates for ${source.name}…`, () => gitFetch(source.workspaceDir));
    await reloadAll();
    vscode.window.showInformationMessage(`Loadout: fetched updates for ${source.name}.`);
  } catch (err: any) {
    vscode.window.showErrorMessage(`Loadout: fetch failed for ${source.name} — ${err.message}`, 'Show output')
      .then((p) => { if (p === 'Show output') output.show(true); });
  }
}
