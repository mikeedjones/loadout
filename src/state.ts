// Shared mutable state for the extension's two tree views and status bar —
// set once by activate() via initState(), then read by the tree providers
// and written by command handlers via reloadAll()/refreshStatus()/
// setBranchFilter(). No
// business logic here: see ./treeViewModel.ts and ./reportPlan.ts for the
// testable decision logic the views/commands build on.

import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { gitClone } from './core/gitPlumbing';
import { StatusResult } from './core/types';
import { Target } from './core/resolveTarget';
import { getConfig, getCore, resolveTarget } from './target';

export type ProviderStatus = StatusResult & { error?: string };

export const EMPTY_STATUS: StatusResult = { repoRoot: '', selection: [], linkedFiles: [], clashes: [] };

export interface AppState {
  status: ProviderStatus;
  sourceNames: string[];
  branchesBySource: Map<string, string[]>;
}

export const state: AppState = {
  status: { ...EMPTY_STATUS },
  sourceNames: [],
  branchesBySource: new Map(),
};

// vscode.TreeItem has no room for our own metadata, so we hang it off a thin
// subclass instead of stapling an ad hoc property onto a plain TreeItem.
export class LoadoutTreeItem extends vscode.TreeItem {
  loadout?: { source: string; branch: string; srcRel: string };
}

// Shown in place of a panel's normal content when the tooling repo/target
// repo couldn't be resolved — surfaces the error directly in the sidebar
// (both remaining panels would otherwise just look blank) with one click
// through to the full message in the output channel.
export function errorTreeItem(message: string): vscode.TreeItem {
  const item = new vscode.TreeItem(message, vscode.TreeItemCollapsibleState.None);
  item.iconPath = new vscode.ThemeIcon('warning');
  item.command = { command: 'loadout.showOutput', title: 'Show output' };
  return item;
}

export interface RefreshableProvider extends vscode.TreeDataProvider<vscode.TreeItem> {
  refresh(): void;
}

export let output: vscode.OutputChannel;
export let statusBarItem: vscode.StatusBarItem;
export let selectionProvider: RefreshableProvider;
export let branchesProvider: RefreshableProvider;
export let branchesTreeView: vscode.TreeView<vscode.TreeItem>;
export let branchFilter = '';

// Wires up the singletons activate() creates so the rest of the extension
// (tree providers, command handlers) can read/refresh them without every
// file threading them through as parameters.
export function initState(refs: {
  output: vscode.OutputChannel;
  statusBarItem: vscode.StatusBarItem;
  selectionProvider: RefreshableProvider;
  branchesProvider: RefreshableProvider;
  branchesTreeView: vscode.TreeView<vscode.TreeItem>;
}): void {
  output = refs.output;
  statusBarItem = refs.statusBarItem;
  selectionProvider = refs.selectionProvider;
  branchesProvider = refs.branchesProvider;
  branchesTreeView = refs.branchesTreeView;
}

export function logLine(line: unknown): void {
  if (line === undefined || line === null) return;
  output.appendLine(String(line).replace(/\n$/, ''));
}

function debugEnabled(): boolean {
  return !!getConfig().get<boolean>('debug');
}

// Times `fn` and logs it (under loadout.debug) as `[timing] label: Nms` —
// the top-level counterpart to gitPlumbing's per-subprocess logging, so a
// slow refresh/expand can be attributed to a specific operation before
// digging into which git call inside it is slow.
export async function timed<T>(label: string, fn: () => Promise<T>): Promise<T> {
  if (!debugEnabled()) return fn();
  const start = Date.now();
  try {
    return await fn();
  } finally {
    logLine(`[timing] ${label}: ${Date.now() - start}ms`);
  }
}

// Substring filter over the "Browse branches" root list, since that can get
// long. Not persisted; resets each session.
export function setBranchFilter(value: string): void {
  branchFilter = value.trim();
  vscode.commands.executeCommand('setContext', 'loadout.branchFilterActive', !!branchFilter);
  if (branchesTreeView) {
    branchesTreeView.message = branchFilter ? `Filtering: "${branchFilter}"` : undefined;
  }
  branchesProvider.refresh();
}

function updateStatusBar(status: ProviderStatus): void {
  if (!statusBarItem) return;
  if (status.error) {
    statusBarItem.text = `$(warning) loadout`;
    statusBarItem.tooltip = status.error;
  } else {
    statusBarItem.text = `$(link) loadout`;
    statusBarItem.tooltip = 'loadout — click for actions';
  }
  statusBarItem.show();
}

// Clones any remote-backed source that hasn't been cloned yet — the one-time
// setup step for a `loadout.repos` entry whose `repo` is a git URL. Never
// throws: a clone failure is folded into `t.error`/an emptied `t.sources` so
// callers (just reloadAll below) can treat it exactly like any other
// resolution error, and reloadAll's own never-throw contract holds.
async function ensureClonedSources(t: Target): Promise<void> {
  for (const s of t.sources) {
    if (!s.remoteUrl || fs.existsSync(path.join(s.workspaceDir, '.git'))) continue;
    try {
      await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: `Loadout: cloning ${s.name}…`, cancellable: false },
        () => gitClone(s.remoteUrl!, s.workspaceDir)
      );
      logLine(`cloned ${s.name} from ${s.remoteUrl}`);
    } catch (err: any) {
      t.sources = [];
      t.error = `failed to clone "${s.name}" from ${s.remoteUrl}: ${err.message || err}`;
      return;
    }
  }
}

export async function reloadAll(): Promise<void> {
  await timed('reloadAll', async () => {
    const t = await resolveTarget();
    await ensureClonedSources(t);
    const core = getCore(t);
    if (!core) {
      state.status = {
        ...EMPTY_STATUS,
        error:
          t.error ||
          'Open the loadout tooling repo (a git repo with a repo/ dir on some branch), or set loadout.repos.',
      };
      state.sourceNames = [];
      state.branchesBySource = new Map();
    } else {
      try {
        state.status = await timed('core.status()', () => core.status());
        state.sourceNames = core.sources.map((s) => s.name);
        const entries = await Promise.all(
          state.sourceNames.map(
            async (name) => [name, await timed(`core.listBranches(${name})`, () => core.listBranches(name))] as const
          )
        );
        state.branchesBySource = new Map(entries);
      } catch (err: any) {
        state.status = { ...EMPTY_STATUS, error: err.message };
        state.sourceNames = [];
        state.branchesBySource = new Map();
      }
    }
    updateStatusBar(state.status);
    selectionProvider.refresh();
    branchesProvider.refresh();
  });
}

// Lighter counterpart to reloadAll, for commands that only mutate
// selection/link state (toggle, link, clean, setDestOverride, ...) — never
// which branches exist. Re-resolving repoRoot/sources and re-status()ing is
// still needed (selection/clashes changed), but state.sourceNames and
// state.branchesBySource are left untouched, skipping a `git branch -a` per
// source that a selection-only change can't have affected. Commands that
// actually can add/remove branches (consolidate, fetchUpdates, initialize)
// still call the full reloadAll.
export async function refreshStatus(): Promise<void> {
  await timed('refreshStatus', async () => {
    const core = getCore(await resolveTarget());
    if (core) {
      try {
        state.status = await timed('core.status()', () => core.status());
      } catch (err: any) {
        state.status = { ...EMPTY_STATUS, error: err.message };
      }
    }
    updateStatusBar(state.status);
    selectionProvider.refresh();
    branchesProvider.refresh();
  });
}
