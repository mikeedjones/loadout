// Renders the "Browse branches" panel: repo nodes (when more than one source
// is configured) expanding to branch nodes, expanding to that branch's
// files. Row/filter derivation itself is pure and lives in ../treeViewModel
// — this class only maps those rows onto vscode.TreeItem and caches a
// branch's files until the next refresh().

import * as vscode from 'vscode';
import { ListEntry } from '../core/types';
import { branchFilter, errorTreeItem, LoadoutTreeItem, logLine, state, timed } from '../state';
import { getCore, resolveTarget } from '../target';
import { buildBranchFileRows, filterBranchNames } from '../treeViewModel';

export class BranchesProvider implements vscode.TreeDataProvider<vscode.TreeItem> {
  private _onDidChangeTreeData = new vscode.EventEmitter<void>();
  onDidChangeTreeData: vscode.Event<void> = this._onDidChangeTreeData.event;

  branchFilesCache: Map<string, vscode.TreeItem[]> = new Map();

  refresh(): void {
    this.branchFilesCache = new Map();
    this._onDidChangeTreeData.fire();
  }

  // Lists a branch's files (cached) as checkbox tree items — ON entries
  // reflect the current selection, toggling calls enable/disable. A branch
  // with files skipped for not being gitignored yet gets one extra warning
  // row explaining why (and how to fix it) instead of just looking empty —
  // see notGitignoredDestRels in ../treeViewModel.
  async loadBranchFiles(source: string, branch: string): Promise<vscode.TreeItem[]> {
    const cacheKey = `${source} ${branch}`;
    const cached = this.branchFilesCache.get(cacheKey);
    if (cached) return cached;

    let result: ReturnType<typeof buildBranchFileRows> = { rows: [], notGitignoredDestRels: [] };
    const core = getCore(await resolveTarget());
    if (core) {
      try {
        const { entries } = await timed(`core.list(${source}, ${branch})`, () => core.list(source, branch));
        result = buildBranchFileRows(entries as ListEntry[]);
      } catch (err: any) {
        logLine(`! ${err.message}`);
      }
    }

    const items: vscode.TreeItem[] = result.rows.map((row) => {
      const item = new LoadoutTreeItem(row.srcRel, vscode.TreeItemCollapsibleState.None);
      item.description = row.destRel;
      item.iconPath = new vscode.ThemeIcon('file');
      item.contextValue = 'fileNode';
      item.checkboxState = row.checked ? vscode.TreeItemCheckboxState.Checked : vscode.TreeItemCheckboxState.Unchecked;
      item.loadout = { source, branch, srcRel: row.srcRel };
      if (row.tooltip) item.tooltip = row.tooltip;
      return item;
    });

    const { notGitignoredDestRels } = result;
    if (notGitignoredDestRels.length) {
      const n = notGitignoredDestRels.length;
      const warning = new vscode.TreeItem(`${n} file${n === 1 ? '' : 's'} not gitignored`, vscode.TreeItemCollapsibleState.None);
      warning.iconPath = new vscode.ThemeIcon('warning');
      warning.tooltip =
        "These files' destinations don't match any glob in the target repo's root " +
        '.gitignore, so they can\'t be selected yet — Loadout only links files whose ' +
        'destination is already gitignored. Click to add the missing patterns.';
      warning.command = {
        command: 'loadout.fixBranchGitignore',
        title: 'Add to .gitignore',
        arguments: [source, branch, notGitignoredDestRels],
      };
      items.push(warning);
    }

    this.branchFilesCache.set(cacheKey, items);
    return items;
  }

  private branchNode(source: string, branch: string): vscode.TreeItem {
    const item = new LoadoutTreeItem(branch, vscode.TreeItemCollapsibleState.Collapsed);
    item.iconPath = new vscode.ThemeIcon('git-branch');
    item.contextValue = 'branchNode'; // matches the view/item/context "select all" menu entry
    item.loadout = { source, branch, srcRel: '' };
    return item;
  }

  private branchNodesFor(source: string): vscode.TreeItem[] {
    const branches = state.branchesBySource.get(source) || [];
    const names = filterBranchNames(branches, branchFilter);
    if (branchFilter && !names.length) {
      const item = new vscode.TreeItem(`No branches match "${branchFilter}"`, vscode.TreeItemCollapsibleState.None);
      item.iconPath = new vscode.ThemeIcon('info');
      return [item];
    }
    return names.map((name) => this.branchNode(source, name));
  }

  getTreeItem(el: vscode.TreeItem): vscode.TreeItem {
    return el;
  }

  getChildren(element?: vscode.TreeItem): vscode.ProviderResult<vscode.TreeItem[]> {
    if (element) {
      const meta = (element as LoadoutTreeItem).loadout;
      if (!meta) return [];
      // A branch node has a non-empty branch; a repo node doesn't.
      return meta.branch ? this.loadBranchFiles(meta.source, meta.branch) : this.branchNodesFor(meta.source);
    }
    if (state.status.error) return [errorTreeItem(state.status.error)];

    if (state.sourceNames.length > 1) {
      return state.sourceNames.map((name) => {
        const item = new LoadoutTreeItem(name, vscode.TreeItemCollapsibleState.Collapsed);
        item.iconPath = new vscode.ThemeIcon('repo');
        item.contextValue = 'repoNode';
        item.loadout = { source: name, branch: '', srcRel: '' };
        return item;
      });
    }

    const soleSource = state.sourceNames[0];
    return soleSource ? this.branchNodesFor(soleSource) : [];
  }
}
