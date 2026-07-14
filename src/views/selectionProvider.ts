// Renders the "Selection" panel: one row per selected file, showing whether
// it's currently linked, clashing with another selection, or just pending a
// Link run. Row derivation itself (icon/tooltip/description) is pure and
// lives in ../treeViewModel — this class only maps those rows onto
// vscode.TreeItem.

import * as vscode from 'vscode';
import { errorTreeItem, LoadoutTreeItem, state } from '../state';
import { buildSelectionRows } from '../treeViewModel';

export class SelectionProvider implements vscode.TreeDataProvider<vscode.TreeItem> {
  private _onDidChangeTreeData = new vscode.EventEmitter<void>();
  onDidChangeTreeData: vscode.Event<void> = this._onDidChangeTreeData.event;

  refresh(): void {
    this._onDidChangeTreeData.fire();
  }

  getTreeItem(el: vscode.TreeItem): vscode.TreeItem {
    return el;
  }

  getChildren(): vscode.ProviderResult<vscode.TreeItem[]> {
    const model = buildSelectionRows(state.status, state.sourceNames);

    if (model.kind === 'error') return [errorTreeItem(model.message)];

    if (model.kind === 'empty') {
      const item = new vscode.TreeItem(
        'Nothing selected — tick files under Browse branches, or use its select-all icon on a branch.',
        vscode.TreeItemCollapsibleState.None
      );
      item.iconPath = new vscode.ThemeIcon('info');
      return [item];
    }

    return model.rows.map((row) => {
      const item = new LoadoutTreeItem(row.destRel, vscode.TreeItemCollapsibleState.None);
      item.description = row.description;
      item.checkboxState = vscode.TreeItemCheckboxState.Checked;
      item.contextValue = 'fileNode';
      item.loadout = { source: row.source, branch: row.branch, srcRel: row.srcRel };
      item.tooltip = row.tooltip;
      if (row.status === 'linked') {
        item.iconPath = new vscode.ThemeIcon('file-symlink-file');
        item.resourceUri = vscode.Uri.file(row.dest);
        item.command = { command: 'loadout.openLinkedFile', title: 'Open', arguments: [row.dest] };
      } else if (row.status === 'clashing') {
        item.iconPath = new vscode.ThemeIcon('warning', new vscode.ThemeColor('problemsWarningIcon.foreground'));
      } else {
        item.iconPath = new vscode.ThemeIcon('sync');
      }
      return item;
    });
  }
}
