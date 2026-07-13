import * as vscode from 'vscode';
import * as path from 'path';

import { LoadoutCore } from './core/workspace';
import { initTooling } from './core/init';
import { resolveTarget as resolveTargetCore, RawRepoConfig, Target } from './core/resolveTarget';
import { ListEntry, SelectionEntry, StatusResult, WorkspaceEvent } from './core/types';
import { clashEvents, formatEventLine, summariseEvents } from './format';

let output: vscode.OutputChannel;
let statusBarItem: vscode.StatusBarItem;
let selectionProvider: SelectionProvider;
let branchesProvider: BranchesProvider;

function logLine(line: unknown): void {
  if (line === undefined || line === null) return;
  output.appendLine(String(line).replace(/\n$/, ''));
}

// ---------------------------------------------------------------------------
// Path resolution
//
// What varies per-user is:
//   - sources: one or more tooling-repo checkouts (each a git repo with a
//     repo/ dir on each of its branches), configured via loadout.repos —
//     or, when that's empty, a single legacy source from
//     loadout.workspaceRoot / auto-detection
//   - repoRoot: the (single, shared) target project repo the symlinks land in
// Auto-detection (when loadout.repos is empty) looks at the open workspace
// folders, checking (in priority order):
//   1. a nested `<folder>/loadout` git repo — the common layout, where
//      you open your actual project folder and the tooling repo is checked
//      out as a subfolder inside it
//   2. the tooling repo opened directly as a workspace folder, detected by
//      its defining structural convention (some branch has a root repo/ dir)
//      rather than any hardcoded project name
// ---------------------------------------------------------------------------
function getConfig(): vscode.WorkspaceConfiguration {
  return vscode.workspace.getConfiguration('loadout');
}

function readCfgRepos(): RawRepoConfig[] {
  const raw = getConfig().get<any[]>('repos') || [];
  return raw
    .filter((r) => r && typeof r.name === 'string' && typeof r.workspaceRoot === 'string')
    .map((r) => ({
      name: r.name,
      workspaceRoot: r.workspaceRoot,
      destPrefix: typeof r.destPrefix === 'string' ? r.destPrefix : undefined,
      agentsDir: typeof r.agentsDir === 'string' ? r.agentsDir : undefined,
      agentsMdFile: typeof r.agentsMdFile === 'string' ? r.agentsMdFile : undefined,
      pathOverrides: Array.isArray(r.pathOverrides) ? r.pathOverrides : undefined,
    }));
}

async function resolveTarget(): Promise<Target> {
  const cfg = getConfig();
  return resolveTargetCore({
    cfgRepo: (cfg.get<string>('repoRoot') || '').trim(),
    cfgWorkspace: (cfg.get<string>('workspaceRoot') || '').trim(),
    cfgRepos: readCfgRepos(),
    folders: (vscode.workspace.workspaceFolders || []).map((f) => f.uri.fsPath),
  });
}

function getCore(t: Target, opts: { dryRun?: boolean; force?: boolean } = {}): LoadoutCore | undefined {
  if (!t.repoRoot || !t.sources.length) return undefined;
  try {
    return new LoadoutCore({ repoRoot: t.repoRoot, sources: t.sources, ...opts });
  } catch {
    return undefined;
  }
}

const NOT_FOUND_HINT = 'Open the loadout tooling repo, or set loadout.workspaceRoot / loadout.repos.';

// ---------------------------------------------------------------------------
// Running core operations. Replaces the old subprocess-spawning `runScript`:
// the core runs in-process, and every WorkspaceEvent it returns is logged to
// the output channel the same way the script's stdout/stderr used to be.
// ---------------------------------------------------------------------------
interface OpResult {
  events: WorkspaceEvent[];
  failed: boolean;
  errorMessage?: string;
  notFound?: boolean;
}

async function runOp(
  opts: { dryRun?: boolean; force?: boolean },
  fn: (core: LoadoutCore) => Promise<{ events: WorkspaceEvent[] }>
): Promise<OpResult> {
  const t = await resolveTarget();
  const core = getCore(t, opts);
  if (!core) {
    const msg = t.error || 'could not resolve the loadout tooling repo (a git repo with a repo/ dir on some branch).';
    logLine(`! ${msg}`);
    return {
      events: [],
      failed: true,
      notFound: true,
      errorMessage: t.error || NOT_FOUND_HINT,
    };
  }
  try {
    const { events } = await fn(core);
    for (const e of events) logLine(formatEventLine(e).text);
    return { events, failed: false };
  } catch (err: any) {
    logLine(`! ${err.message}`);
    return { events: [], failed: true, errorMessage: err.message };
  }
}

// ---------------------------------------------------------------------------
// Tree views
//
// Selection / Browse branches are two separate views (separate panels,
// stacked vertically in the sidebar) rather than nested items in one tree.
// They used to be one tree, with Selection as a node whose collapsibleState
// flipped to Expanded as soon as anything was selected — which, since that's
// recomputed on every refresh, made the whole root list visibly jump/rescroll
// every time you ticked a checkbox, shoving Browse branches out from under
// your cursor. Separate views don't have that problem: each panel's
// expand/collapse is UI chrome the user controls, not something a data
// refresh can recompute out from under them. Both read from the same shared
// `state`, refreshed together by reloadAll().
//
// Browse branches gains one optional level when more than one repo source is
// configured: root shows repo nodes, each expanding to that repo's branches;
// with exactly one source (today's common case) the root shows branches
// directly, same as before loadout.repos existed.
// ---------------------------------------------------------------------------

// vscode.TreeItem has no room for our own metadata, so we hang it off a thin
// subclass instead of stapling an ad hoc property onto a plain TreeItem.
class LoadoutTreeItem extends vscode.TreeItem {
  loadout?: { source: string; branch: string; srcRel: string };
}

type ProviderStatus = StatusResult & { error?: string };

const EMPTY_STATUS: StatusResult = { repoRoot: '', selection: [], linkedFiles: [], clashes: [] };

const state: {
  status: ProviderStatus;
  sourceNames: string[];
  branchesBySource: Map<string, string[]>;
} = {
  status: { ...EMPTY_STATUS },
  sourceNames: [],
  branchesBySource: new Map(),
};

// Shown in place of a panel's normal content when the tooling repo/target
// repo couldn't be resolved — surfaces the error directly in the sidebar
// (both remaining panels would otherwise just look blank) with one click
// through to the full message in the output channel.
function errorTreeItem(message: string): vscode.TreeItem {
  const item = new vscode.TreeItem(message, vscode.TreeItemCollapsibleState.None);
  item.iconPath = new vscode.ThemeIcon('warning');
  item.command = { command: 'loadout.showOutput', title: 'Show output' };
  return item;
}

class SelectionProvider implements vscode.TreeDataProvider<vscode.TreeItem> {
  private _onDidChangeTreeData = new vscode.EventEmitter<void>();
  onDidChangeTreeData: vscode.Event<void> = this._onDidChangeTreeData.event;

  refresh(): void {
    this._onDidChangeTreeData.fire();
  }

  getTreeItem(el: vscode.TreeItem): vscode.TreeItem {
    return el;
  }

  getChildren(): vscode.ProviderResult<vscode.TreeItem[]> {
    if (state.status.error) return [errorTreeItem(state.status.error)];

    const selection = state.status.selection || [];
    if (!selection.length) {
      const item = new vscode.TreeItem(
        'Nothing selected — tick files under Browse branches, or use its select-all icon on a branch.',
        vscode.TreeItemCollapsibleState.None
      );
      item.iconPath = new vscode.ThemeIcon('info');
      return [item];
    }

    const repoRoot = state.status.repoRoot || '';
    const multiSource = state.sourceNames.length > 1;
    // A selected file that isn't in the linked-files set failed to link —
    // but that's not necessarily a clash: it could just be unsynced since a
    // `clean` (which deliberately removes links without touching the
    // selection). `clashes` is what actually distinguishes the two — see
    // README: "Handling clashes".
    const linked = new Set(state.status.linkedFiles || []);
    const clashing = new Set(state.status.clashes || []);
    return selection.map((entry: SelectionEntry) => {
      const isLinked = linked.has(entry.destRel);
      const item = new LoadoutTreeItem(entry.destRel, vscode.TreeItemCollapsibleState.None);
      const dest = path.join(repoRoot, entry.destRel);
      item.description = multiSource
        ? `${entry.source} · ${entry.branch}:${entry.srcRel}`
        : `${entry.branch}:${entry.srcRel}`;
      item.checkboxState = vscode.TreeItemCheckboxState.Checked;
      item.contextValue = 'fileNode';
      item.loadout = { source: entry.source, branch: entry.branch, srcRel: entry.srcRel };
      const overrideNote = entry.destOverride ? '\n(custom destination)' : '';
      if (isLinked) {
        item.iconPath = new vscode.ThemeIcon('file-symlink-file');
        item.resourceUri = vscode.Uri.file(dest);
        item.tooltip = `${dest}\nfrom ${entry.source}:${entry.branch}:${entry.srcRel}${overrideNote}`;
        item.command = { command: 'loadout.openLinkedFile', title: 'Open', arguments: [dest] };
      } else if (clashing.has(entry.destRel)) {
        item.iconPath = new vscode.ThemeIcon('warning', new vscode.ThemeColor('problemsWarningIcon.foreground'));
        item.tooltip =
          `${dest}\nselected from ${entry.source}:${entry.branch}:${entry.srcRel}${overrideNote}, but not currently linked.\n` +
          'This is a clash with another selected file that maps to the same ' +
          'destination — see the Output channel for the CONFLICT line, then ' +
          'uncheck one of the two (or use Set destination… to move one).';
      } else {
        item.iconPath = new vscode.ThemeIcon('sync');
        item.tooltip =
          `${dest}\nselected from ${entry.source}:${entry.branch}:${entry.srcRel}${overrideNote}, but not currently linked.\n` +
          'Run Link to sync it in — this usually just means nothing has been ' +
          'synced since a Clean.';
      }
      return item;
    });
  }
}

class BranchesProvider implements vscode.TreeDataProvider<vscode.TreeItem> {
  private _onDidChangeTreeData = new vscode.EventEmitter<void>();
  onDidChangeTreeData: vscode.Event<void> = this._onDidChangeTreeData.event;

  branchFilesCache: Map<string, vscode.TreeItem[]> = new Map();

  refresh(): void {
    this.branchFilesCache = new Map();
    this._onDidChangeTreeData.fire();
  }

  // Lists a branch's files (cached) as checkbox tree items — ON entries
  // reflect the current selection, toggling calls enable/disable.
  async loadBranchFiles(source: string, branch: string): Promise<vscode.TreeItem[]> {
    const cacheKey = `${source} ${branch}`;
    const cached = this.branchFilesCache.get(cacheKey);
    if (cached) return cached;

    const items: vscode.TreeItem[] = [];
    const core = getCore(await resolveTarget());
    if (core) {
      try {
        const { entries } = await core.list(source, branch);
        for (const entry of entries as ListEntry[]) {
          if (entry.state === 'SKIP') continue;
          const item = new LoadoutTreeItem(entry.srcRel, vscode.TreeItemCollapsibleState.None);
          item.description = entry.destRel;
          item.iconPath = new vscode.ThemeIcon('file');
          item.contextValue = 'fileNode';
          item.checkboxState =
            entry.state === 'ON' ? vscode.TreeItemCheckboxState.Checked : vscode.TreeItemCheckboxState.Unchecked;
          item.loadout = { source, branch, srcRel: entry.srcRel };
          if (entry.state === 'ON' && entry.destOverride) {
            item.tooltip = `custom destination: ${entry.destOverride}`;
          }
          items.push(item);
        }
      } catch (err: any) {
        logLine(`! ${err.message}`);
      }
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
    const needle = branchFilter.toLowerCase();
    const names = needle ? branches.filter((name) => name.toLowerCase().includes(needle)) : branches;
    if (needle && !names.length) {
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

async function reloadAll(): Promise<void> {
  const t = await resolveTarget();
  const core = getCore(t);
  if (!core) {
    state.status = {
      ...EMPTY_STATUS,
      error:
        t.error ||
        'Open the loadout tooling repo (a git repo with a repo/ dir on some branch), or set loadout.workspaceRoot / loadout.repos.',
    };
    state.sourceNames = [];
    state.branchesBySource = new Map();
  } else {
    try {
      state.status = await core.status();
      state.sourceNames = core.sources.map((s) => s.name);
      const entries = await Promise.all(
        state.sourceNames.map(async (name) => [name, await core.listBranches(name)] as const)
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
}

// ---------------------------------------------------------------------------
// Status bar
// ---------------------------------------------------------------------------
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

// ---------------------------------------------------------------------------
// Command handlers
// ---------------------------------------------------------------------------
function withProgress<T>(title: string, task: () => Promise<T>): Thenable<T> {
  return vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title, cancellable: false },
    task
  );
}

async function fixGitignoreAndRetry(verb: string, destRels: string[], retry: (core: LoadoutCore) => Promise<{ events: WorkspaceEvent[] }>): Promise<void> {
  const res = await withProgress('Loadout: adding to .gitignore…', () =>
    runOp({}, async (core) => {
      const { added } = await core.fixGitignore(destRels);
      logLine(`added to .gitignore: ${added.join(', ')}`);
      return retry(core);
    })
  );
  await reloadAll();
  reportResult(verb, res);
}

function reportResult(verb: string, res: OpResult): void {
  if (res.notFound) {
    vscode.window.showErrorMessage(
      `Loadout: ${res.errorMessage}`,
      'Show output'
    ).then((pick) => {
      if (pick === 'Show output') output.show(true);
    });
    return;
  }
  if (res.failed) {
    vscode.window.showErrorMessage(`Loadout: ${verb} failed — ${res.errorMessage || 'see output'}`, 'Show output')
      .then((p) => { if (p === 'Show output') output.show(true); });
    return;
  }

  const summary = summariseEvents(res.events);
  const notGitignored = res.events.filter(
    (e): e is Extract<WorkspaceEvent, { type: 'SKIP' }> => e.type === 'SKIP' && e.code === 'NOT_GITIGNORED'
  );
  if (notGitignored.length) {
    const noun = notGitignored.length === 1 ? 'file' : 'files';
    vscode.window.showWarningMessage(
      `Loadout: ${verb} done (${summary}) — ${notGitignored.length} ${noun} skipped (no matching .gitignore pattern).`,
      'Add to .gitignore & retry', 'Show output'
    ).then((pick) => {
      if (pick === 'Show output') { output.show(true); return; }
      if (pick === 'Add to .gitignore & retry') {
        fixGitignoreAndRetry(verb, notGitignored.map((e) => e.destRel), (core) => core.link());
      }
    });
    return;
  }

  const clashes = clashEvents(res.events);
  if (clashes.length) {
    const noun = clashes.length === 1 ? 'clash' : 'clashes';
    vscode.window.showWarningMessage(
      `Loadout: ${verb} done (${summary}) — ${clashes.length} ${noun} left unlinked, see Selection.`,
      'Show output'
    ).then((p) => { if (p === 'Show output') output.show(true); });
  } else {
    vscode.window.showInformationMessage(`Loadout: ${verb} done (${summary}).`);
  }
}

// Adds every file in `branch` (of `source`) to the selection — `enable
// <source> <branch>` with no src — shared by the inline "select all" icon
// and cmdLink's empty-selection fallback below.
function selectAllInBranch(source: string, branch: string): Thenable<OpResult> {
  return withProgress(
    `Loadout: selecting all files in ${branch}…`,
    () => runOp({}, (core) => core.enable(source, branch))
  );
}

// The empty-selection fallback for Link: asks which repo (if more than one
// is configured) and then which branch to select everything from.
async function pickBranchForSelectAll(): Promise<{ source: string; branch: string } | undefined> {
  const core = getCore(await resolveTarget());
  if (!core) {
    vscode.window.showErrorMessage('Loadout: no branches found to select files from.');
    return undefined;
  }

  let source: string;
  if (core.sources.length > 1) {
    const pick = await vscode.window.showQuickPick(
      core.sources.map((s) => s.name),
      { placeHolder: 'Nothing selected yet — pick a repo to select files from' }
    );
    if (!pick) return undefined;
    source = pick;
  } else {
    source = core.sources[0].name;
  }

  const branches = await core.listBranches(source);
  if (!branches.length) {
    vscode.window.showErrorMessage('Loadout: no branches found to select files from.');
    return undefined;
  }
  const branch = await vscode.window.showQuickPick(branches, {
    placeHolder: 'Nothing selected yet — pick a branch to select all its files from',
  });
  return branch ? { source, branch } : undefined;
}

async function cmdLink(): Promise<void> {
  // Link is a no-op on an empty selection — rather than leave that silent,
  // fall back to asking which branch to select everything from.
  if (!(state.status.selection || []).length) {
    const picked = await pickBranchForSelectAll();
    if (!picked) return;
    const selectRes = await selectAllInBranch(picked.source, picked.branch);
    if (selectRes.failed) {
      await reloadAll();
      reportResult(`select all in ${picked.branch}`, selectRes);
      return;
    }
  }
  const res = await withProgress('Loadout: linking…', () => runOp({}, (core) => core.link()));
  await reloadAll();
  reportResult('link', res);
}

async function cmdLinkDryRun(): Promise<void> {
  await withProgress('Loadout: dry-run link…', () => runOp({ dryRun: true }, (core) => core.link()));
  output.show(true);
}

async function cmdLinkForce(): Promise<void> {
  const pick = await vscode.window.showWarningMessage(
    'Force-link overwrites any real files at link destinations. Continue?',
    { modal: true }, 'Force link'
  );
  if (pick !== 'Force link') return;
  const res = await withProgress('Loadout: force linking…', () => runOp({ force: true }, (core) => core.link()));
  await reloadAll();
  reportResult('force link', res);
}

async function cmdClean(): Promise<void> {
  const pick = await vscode.window.showWarningMessage(
    'Remove every symlink loadout created? Your real files are untouched.',
    { modal: true }, 'Clean'
  );
  if (pick !== 'Clean') return;
  const res = await withProgress('Loadout: cleaning…', () => runOp({}, (core) => core.clean()));
  await reloadAll();
  reportResult('clean', res);
}

async function cmdOpenLinkedFile(dest: string): Promise<void> {
  if (!dest) return;
  try {
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(dest));
    await vscode.window.showTextDocument(doc, { preview: true });
  } catch (err: any) {
    vscode.window.showErrorMessage(`Loadout: could not open ${dest} — ${err.message}`);
  }
}

async function cmdActionsMenu(): Promise<void> {
  const items = [
    { label: '$(link) Link', cmd: 'loadout.link' },
    { label: '$(eye) Link (dry run)', cmd: 'loadout.linkDryRun' },
    { label: '$(trash) Clean', cmd: 'loadout.clean' },
    { label: '$(close-all) Deselect all', cmd: 'loadout.deselectAll' },
    { label: '$(git-branch) Consolidate selection into branch…', cmd: 'loadout.consolidate' },
    { label: '$(refresh) Refresh', cmd: 'loadout.refresh' },
    { label: '$(output) Show output', cmd: 'loadout.showOutput' },
  ];
  const pick = await vscode.window.showQuickPick(items, { placeHolder: 'Loadout actions' });
  if (pick) vscode.commands.executeCommand(pick.cmd);
}

async function cmdToggleFile(item: LoadoutTreeItem): Promise<void> {
  const meta = item.loadout;
  if (!meta) return;
  const enabling = item.checkboxState === vscode.TreeItemCheckboxState.Checked;
  const action = enabling ? 'enable' : 'disable';
  const res = await withProgress(
    `Loadout: ${enabling ? 'enabling' : 'disabling'} ${meta.srcRel}…`,
    () => runOp({}, (core) => (enabling ? core.enable(meta.source, meta.branch, meta.srcRel) : core.disable(meta.source, meta.branch, meta.srcRel)))
  );
  await reloadAll();
  reportResult(action, res);
}

// Selects every file in one branch — `enable <source> <branch>` with no
// src — merged into whatever else is already selected. Triggered by the
// inline icon on a branch row.
async function cmdSelectAllInBranch(item: LoadoutTreeItem): Promise<void> {
  const meta = item?.loadout;
  if (!meta?.branch) return;
  const res = await selectAllInBranch(meta.source, meta.branch);
  await reloadAll();
  reportResult(`select all in ${meta.branch}`, res);
}

// Deselects every currently-selected file from one branch — `disable
// <source> <branch>` with no src — leaving other branches'/sources'
// selections alone.
async function cmdDeselectAllInBranch(item: LoadoutTreeItem): Promise<void> {
  const meta = item?.loadout;
  if (!meta?.branch) return;
  const res = await withProgress(
    `Loadout: deselecting all files in ${meta.branch}…`,
    () => runOp({}, (core) => core.disable(meta.source, meta.branch))
  );
  await reloadAll();
  reportResult(`deselect all in ${meta.branch}`, res);
}

// Deselects every selected file across every source/branch — and removes
// every link, unlike Clean which leaves the selection (and so restores on
// the next Link) untouched. Lives on the Selection view's title bar since it
// isn't scoped to one branch.
async function cmdDeselectAll(): Promise<void> {
  if (!(state.status.selection || []).length) return;
  const pick = await vscode.window.showWarningMessage(
    'Deselect every file and remove every link loadout created?',
    { modal: true }, 'Deselect all'
  );
  if (pick !== 'Deselect all') return;
  const res = await withProgress('Loadout: deselecting all…', () => runOp({}, (core) => core.disableAll()));
  await reloadAll();
  reportResult('deselect all', res);
}

// Opens an input box to set (or clear) one file's destination override,
// bypassing whatever its repo's destPrefix/pathOverrides would otherwise
// produce — the way to resolve a clash by moving one side out of the way, or
// to give one skill a bespoke destination.
async function cmdSetDestOverride(item: LoadoutTreeItem): Promise<void> {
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

// Bundles every currently-linked file from one repo into one new branch of
// that repo's tooling checkout — a snapshot of this exact combination of
// files that can be shared or reused without needing to reconstruct the
// selection. Guards on nothing-linked up front so the input box isn't shown
// for a no-op; asks which repo when more than one has linked files.
async function cmdConsolidate(): Promise<void> {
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

function reportConsolidateResult(res: OpResult, branch: string): void {
  if (res.notFound || res.failed) {
    reportResult(`consolidate into ${branch}`, res);
    return;
  }
  const created = res.events.find(
    (e): e is Extract<WorkspaceEvent, { type: 'CONSOLIDATE' }> => e.type === 'CONSOLIDATE'
  );
  if (created) {
    vscode.window.showInformationMessage(
      `Loadout: created branch '${created.branch}' with ${created.fileCount} file(s).`
    );
    return;
  }
  const warn = res.events.find((e): e is Extract<WorkspaceEvent, { type: 'WARN' }> => e.type === 'WARN');
  vscode.window
    .showWarningMessage(`Loadout: consolidate did nothing${warn ? ` — ${warn.text}` : ''}.`, 'Show output')
    .then((p) => {
      if (p === 'Show output') output.show(true);
    });
}

// Scaffolds a new tooling repo — the same steps the README used to walk
// through by hand (git init the checkout, create repo/<AGENTS>/AGENTS.md,
// gitignore the internal state files) — then refreshes the sidebar against
// the freshly-created repo. If loadout.repos already has entries (multi-repo
// mode already in use), offers to add the new repo to it too — otherwise
// relies on auto-detection exactly as before loadout.repos existed.
async function cmdInitialize(): Promise<void> {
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

// ---------------------------------------------------------------------------
// Branch filter — a substring filter over the "Browse branches" root list,
// since that can get long. Not persisted; resets each session.
// ---------------------------------------------------------------------------
let branchFilter = '';
let branchesTreeView: vscode.TreeView<vscode.TreeItem>;

function setBranchFilter(value: string): void {
  branchFilter = value.trim();
  vscode.commands.executeCommand('setContext', 'loadout.branchFilterActive', !!branchFilter);
  if (branchesTreeView) {
    branchesTreeView.message = branchFilter ? `Filtering: "${branchFilter}"` : undefined;
  }
  branchesProvider.refresh();
}

async function cmdFilterBranches(): Promise<void> {
  const value = await vscode.window.showInputBox({
    prompt: 'Filter branches by name (substring, case-insensitive). Leave empty to clear.',
    placeHolder: 'e.g. frontend',
    value: branchFilter,
  });
  if (value === undefined) return; // cancelled, leave the filter as-is
  setBranchFilter(value);
}

function cmdClearBranchFilter(): void {
  setBranchFilter('');
}

// ---------------------------------------------------------------------------
// Activation
// ---------------------------------------------------------------------------
export function activate(context: vscode.ExtensionContext): void {
  output = vscode.window.createOutputChannel('Loadout');
  selectionProvider = new SelectionProvider();
  branchesProvider = new BranchesProvider();

  const selectionTreeView = vscode.window.createTreeView('loadout.selection', { treeDataProvider: selectionProvider });
  branchesTreeView = vscode.window.createTreeView('loadout.branches', { treeDataProvider: branchesProvider });
  statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  statusBarItem.command = 'loadout.actionsMenu';

  const onToggle = (e: vscode.TreeCheckboxChangeEvent<vscode.TreeItem>) => {
    for (const [item] of e.items) cmdToggleFile(item as LoadoutTreeItem);
  };

  context.subscriptions.push(
    output,
    selectionTreeView,
    branchesTreeView,
    statusBarItem,
    vscode.commands.registerCommand('loadout.refresh', () => reloadAll()),
    vscode.commands.registerCommand('loadout.link', cmdLink),
    vscode.commands.registerCommand('loadout.linkDryRun', cmdLinkDryRun),
    vscode.commands.registerCommand('loadout.linkForce', cmdLinkForce),
    vscode.commands.registerCommand('loadout.clean', cmdClean),
    vscode.commands.registerCommand('loadout.openLinkedFile', cmdOpenLinkedFile),
    vscode.commands.registerCommand('loadout.showOutput', () => output.show(true)),
    vscode.commands.registerCommand('loadout.actionsMenu', cmdActionsMenu),
    vscode.commands.registerCommand('loadout.filterBranches', cmdFilterBranches),
    vscode.commands.registerCommand('loadout.clearBranchFilter', cmdClearBranchFilter),
    vscode.commands.registerCommand('loadout.selectAllInBranch', cmdSelectAllInBranch),
    vscode.commands.registerCommand('loadout.deselectAllInBranch', cmdDeselectAllInBranch),
    vscode.commands.registerCommand('loadout.deselectAll', cmdDeselectAll),
    vscode.commands.registerCommand('loadout.consolidate', cmdConsolidate),
    vscode.commands.registerCommand('loadout.initialize', cmdInitialize),
    vscode.commands.registerCommand('loadout.setDestOverride', cmdSetDestOverride),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('loadout')) reloadAll();
    }),
    selectionTreeView.onDidChangeCheckboxState(onToggle),
    branchesTreeView.onDidChangeCheckboxState(onToggle)
  );

  reloadAll();
}

export function deactivate(): void {}
