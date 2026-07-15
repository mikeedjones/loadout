// Wires up the extension: creates the tree views/status bar, registers every
// command, and kicks off the first refresh. Each command's implementation
// lives in its own file under ./commands; the shared state they read/refresh
// lives in ./state, and the pure decision logic behind the tree rows and
// result toasts lives in ./treeViewModel and ./reportPlan respectively.

import * as path from 'path';
import * as vscode from 'vscode';

import { cmdActionsMenu } from './commands/actionsMenu';
import { cmdClean } from './commands/clean';
import { cmdClearBranchFilter } from './commands/clearBranchFilter';
import { cmdConsolidate } from './commands/consolidate';
import { cmdDeselectAll } from './commands/deselectAll';
import { cmdDeselectAllInBranch } from './commands/deselectAllInBranch';
import { cmdFetchUpdates } from './commands/fetchUpdates';
import { cmdFilterBranches } from './commands/filterBranches';
import { cmdFixBranchGitignore } from './commands/fixBranchGitignore';
import { cmdInitialize } from './commands/initialize';
import { cmdLink } from './commands/link';
import { cmdLinkDryRun } from './commands/linkDryRun';
import { cmdLinkForce } from './commands/linkForce';
import { cmdOpenLinkedFile } from './commands/openLinkedFile';
import { cmdRefresh } from './commands/refresh';
import { cmdSelectAllInBranch } from './commands/selectAllInBranch';
import { cmdSetDestOverride } from './commands/setDestOverride';
import { cmdShowOutput } from './commands/showOutput';
import { cmdToggleFile } from './commands/toggleFile';
import { setDebugLogger } from './core/gitPlumbing';
import { initState, LoadoutTreeItem, reloadAll } from './state';
import { getConfig, initCloneCacheDir } from './target';
import { BranchesProvider } from './views/branchesProvider';
import { SelectionProvider } from './views/selectionProvider';

export function activate(context: vscode.ExtensionContext): void {
  initCloneCacheDir(path.join(context.globalStorageUri.fsPath, 'clones'));

  const output = vscode.window.createOutputChannel('Loadout');
  setDebugLogger((msg) => {
    if (getConfig().get<boolean>('debug')) output.appendLine(`[git] ${msg}`);
  });
  const selectionProvider = new SelectionProvider();
  const branchesProvider = new BranchesProvider();

  const selectionTreeView = vscode.window.createTreeView('loadout.selection', { treeDataProvider: selectionProvider });
  const branchesTreeView = vscode.window.createTreeView('loadout.branches', { treeDataProvider: branchesProvider });
  const statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  statusBarItem.command = 'loadout.actionsMenu';

  initState({ output, statusBarItem, selectionProvider, branchesProvider, branchesTreeView });

  const onToggle = (e: vscode.TreeCheckboxChangeEvent<vscode.TreeItem>) => {
    for (const [item] of e.items) cmdToggleFile(item as LoadoutTreeItem);
  };

  context.subscriptions.push(
    output,
    selectionTreeView,
    branchesTreeView,
    statusBarItem,
    vscode.commands.registerCommand('loadout.refresh', cmdRefresh),
    vscode.commands.registerCommand('loadout.link', cmdLink),
    vscode.commands.registerCommand('loadout.linkDryRun', cmdLinkDryRun),
    vscode.commands.registerCommand('loadout.linkForce', cmdLinkForce),
    vscode.commands.registerCommand('loadout.clean', cmdClean),
    vscode.commands.registerCommand('loadout.openLinkedFile', cmdOpenLinkedFile),
    vscode.commands.registerCommand('loadout.showOutput', cmdShowOutput),
    vscode.commands.registerCommand('loadout.actionsMenu', cmdActionsMenu),
    vscode.commands.registerCommand('loadout.filterBranches', cmdFilterBranches),
    vscode.commands.registerCommand('loadout.clearBranchFilter', cmdClearBranchFilter),
    vscode.commands.registerCommand('loadout.selectAllInBranch', cmdSelectAllInBranch),
    vscode.commands.registerCommand('loadout.deselectAllInBranch', cmdDeselectAllInBranch),
    vscode.commands.registerCommand('loadout.deselectAll', cmdDeselectAll),
    vscode.commands.registerCommand('loadout.consolidate', cmdConsolidate),
    vscode.commands.registerCommand('loadout.initialize', cmdInitialize),
    vscode.commands.registerCommand('loadout.setDestOverride', cmdSetDestOverride),
    vscode.commands.registerCommand('loadout.fetchUpdates', cmdFetchUpdates),
    vscode.commands.registerCommand('loadout.fixBranchGitignore', cmdFixBranchGitignore),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('loadout')) reloadAll();
    }),
    selectionTreeView.onDidChangeCheckboxState(onToggle),
    branchesTreeView.onDidChangeCheckboxState(onToggle)
  );

  reloadAll();
}

export function deactivate(): void {}
