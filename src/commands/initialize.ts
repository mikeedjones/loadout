import * as path from 'path';
import * as vscode from 'vscode';
import { initTooling } from '../core/init';
import { formatEventLine } from '../format';
import { withProgress } from '../runOp';
import { logLine, output, reloadAll } from '../state';
import { getConfig } from '../target';

// Scaffolds a new tooling repo — the same steps the README used to walk
// through by hand (git init the checkout, create repo/<AGENTS>/AGENTS.md,
// gitignore the internal state files) — then refreshes the sidebar against
// the freshly-created repo. If loadout.repos already has entries (multi-repo
// mode already in use), offers to add the new repo to it too — otherwise
// relies on auto-detection exactly as before loadout.repos existed.
export async function cmdInitialize(): Promise<void> {
  const folders = (vscode.workspace.workspaceFolders || []).map((f) => f.uri.fsPath);
  const repoRoot = await vscode.window.showInputBox({
    prompt: 'Target repo root (where linked files will land)',
    value: folders[0] || '',
  });
  if (!repoRoot) return;

  const workspaceDir = await vscode.window.showInputBox({
    prompt: 'Tooling repo location (created if missing)',
    value: path.join(repoRoot, 'loadout'),
  });
  if (!workspaceDir) return;

  try {
    const { events } = await withProgress('Loadout: initializing…', () => initTooling({ workspaceDir, repoRoot }));
    for (const e of events) logLine(formatEventLine(e).text);

    const existingRepos = getConfig().get<any[]>('repos') || [];
    if (existingRepos.length) {
      const add = await vscode.window.showInformationMessage(
        `Loadout: add ${workspaceDir} to loadout.repos?`,
        'Add', 'Skip'
      );
      if (add === 'Add') {
        const name = await vscode.window.showInputBox({
          prompt: 'Name for this repo in loadout.repos',
          value: path.basename(workspaceDir),
          validateInput: (v) => (v.trim() ? undefined : 'name required'),
        });
        if (name) {
          await getConfig().update(
            'repos',
            [...existingRepos, { name, workspaceRoot: workspaceDir, destPrefix: '' }],
            vscode.ConfigurationTarget.Workspace
          );
        }
      }
    }

    await reloadAll();
    vscode.window.showInformationMessage(`Loadout: initialized ${workspaceDir}.`);
  } catch (err: any) {
    vscode.window.showErrorMessage(`Loadout: initialize failed — ${err.message}`, 'Show output')
      .then((p) => { if (p === 'Show output') output.show(true); });
  }
}
