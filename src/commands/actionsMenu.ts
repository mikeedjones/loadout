import * as vscode from 'vscode';

export async function cmdActionsMenu(): Promise<void> {
  const items = [
    { label: '$(link) Link', cmd: 'loadout.link' },
    { label: '$(eye) Link (dry run)', cmd: 'loadout.linkDryRun' },
    { label: '$(trash) Clean', cmd: 'loadout.clean' },
    { label: '$(close-all) Deselect all', cmd: 'loadout.deselectAll' },
    { label: '$(git-branch) Consolidate selection into branch…', cmd: 'loadout.consolidate' },
    { label: '$(refresh) Refresh', cmd: 'loadout.refresh' },
    { label: '$(cloud-download) Fetch updates…', cmd: 'loadout.fetchUpdates' },
    { label: '$(output) Show output', cmd: 'loadout.showOutput' },
  ];
  const pick = await vscode.window.showQuickPick(items, { placeHolder: 'Loadout actions' });
  if (pick) vscode.commands.executeCommand(pick.cmd);
}
