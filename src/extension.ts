import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';

import { LlmWorkspaceCore } from './core/workspace';
import { looksLikeToolingRepo } from './core/detect';
import { initTooling } from './core/init';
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
//   - workspaceDir: the tooling repo checkout (a git repo with a repo/ dir on
//     each of its branches)
//   - repoRoot:     the target project repo the symlinks land in
// Both can be overridden via settings; otherwise we look at the open
// workspace folders, checking (in priority order):
//   1. a nested `<folder>/llm-workspace` git repo — the common layout, where
//      you open your actual project folder and the tooling repo is checked
//      out as a subfolder inside it
//   2. the tooling repo opened directly as a workspace folder, detected by
//      its defining structural convention (some branch has a root repo/ dir)
//      rather than any hardcoded project name
// ---------------------------------------------------------------------------
interface Target {
  workspaceDir: string | undefined;
  repoRoot: string | undefined;
}

function getConfig(): vscode.WorkspaceConfiguration {
  return vscode.workspace.getConfiguration('llmWorkspace');
}

async function resolveTarget(): Promise<Target> {
  const cfg = getConfig();
  const cfgRepo = (cfg.get<string>('repoRoot') || '').trim();
  const cfgWorkspace = (cfg.get<string>('workspaceRoot') || '').trim();
  const folders = (vscode.workspace.workspaceFolders || []).map((f) => f.uri.fsPath);

  const roots: string[] = [];
  if (cfgRepo) roots.push(cfgRepo);
  roots.push(...folders);

  let workspaceDir: string | undefined = cfgWorkspace || undefined;
  let repoRootFromNesting: string | undefined;
  if (!workspaceDir) {
    for (const r of roots) {
      const nested = path.join(r, 'llm-workspace');
      if (fs.existsSync(path.join(nested, '.git'))) {
        workspaceDir = nested;
        repoRootFromNesting = r;
        break;
      }
    }
  }
  if (!workspaceDir) {
    for (const f of folders) {
      if (await looksLikeToolingRepo(f)) {
        workspaceDir = f;
        break;
      }
    }
  }
  if (!workspaceDir) {
    workspaceDir = folders.find((f) => fs.existsSync(path.join(f, '.git')));
  }
  workspaceDir = workspaceDir || folders[0];

  const repoRoot = cfgRepo || repoRootFromNesting || folders[0];

  return { workspaceDir, repoRoot };
}

function getCore(t: Target, opts: { dryRun?: boolean; force?: boolean } = {}): LlmWorkspaceCore | undefined {
  if (!t.workspaceDir || !t.repoRoot) return undefined;
  try {
    return new LlmWorkspaceCore({ workspaceDir: t.workspaceDir, repoRoot: t.repoRoot, ...opts });
  } catch {
    return undefined;
  }
}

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
  fn: (core: LlmWorkspaceCore) => Promise<{ events: WorkspaceEvent[] }>
): Promise<OpResult> {
  const t = await resolveTarget();
  const core = getCore(t, opts);
  if (!core) {
    logLine('! could not resolve the llm-workspace tooling repo (a git repo with a repo/ dir on some branch).');
    return {
      events: [],
      failed: true,
      notFound: true,
      errorMessage: 'Open the llm-workspace tooling repo, or set llmWorkspace.workspaceRoot.',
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
// ---------------------------------------------------------------------------

// vscode.TreeItem has no room for our own metadata, so we hang it off a thin
// subclass instead of stapling an ad hoc property onto a plain TreeItem.
class LlmTreeItem extends vscode.TreeItem {
  llmWorkspace?: { branch: string; srcRel: string };
}

type ProviderStatus = StatusResult & { error?: string };

const EMPTY_STATUS: StatusResult = { repoRoot: '', selection: [], linkedFiles: [], clashes: [] };

const state: { status: ProviderStatus; branches: string[] } = {
  status: { ...EMPTY_STATUS },
  branches: [],
};

// Shown in place of a panel's normal content when the tooling repo/target
// repo couldn't be resolved — surfaces the error directly in the sidebar
// (both remaining panels would otherwise just look blank) with one click
// through to the full message in the output channel.
function errorTreeItem(message: string): vscode.TreeItem {
  const item = new vscode.TreeItem(message, vscode.TreeItemCollapsibleState.None);
  item.iconPath = new vscode.ThemeIcon('warning');
  item.command = { command: 'llmWorkspace.showOutput', title: 'Show output' };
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
    // A selected file that isn't in the linked-files set failed to link —
    // but that's not necessarily a clash: it could just be unsynced since a
    // `clean` (which deliberately removes links without touching the
    // selection). `clashes` is what actually distinguishes the two — see
    // README: "Handling clashes".
    const linked = new Set(state.status.linkedFiles || []);
    const clashing = new Set(state.status.clashes || []);
    return selection.map((entry: SelectionEntry) => {
      const isLinked = linked.has(entry.destRel);
      const item = new LlmTreeItem(entry.destRel, vscode.TreeItemCollapsibleState.None);
      const dest = path.join(repoRoot, entry.destRel);
      item.description = `${entry.branch}:${entry.srcRel}`;
      item.checkboxState = vscode.TreeItemCheckboxState.Checked;
      item.llmWorkspace = { branch: entry.branch, srcRel: entry.srcRel };
      if (isLinked) {
        item.iconPath = new vscode.ThemeIcon('file-symlink-file');
        item.resourceUri = vscode.Uri.file(dest);
        item.tooltip = `${dest}\nfrom ${entry.branch}:${entry.srcRel}`;
        item.command = { command: 'llmWorkspace.openLinkedFile', title: 'Open', arguments: [dest] };
      } else if (clashing.has(entry.destRel)) {
        item.iconPath = new vscode.ThemeIcon('warning', new vscode.ThemeColor('problemsWarningIcon.foreground'));
        item.tooltip =
          `${dest}\nselected from ${entry.branch}:${entry.srcRel}, but not currently linked.\n` +
          'This is a clash with another selected file that maps to the same ' +
          'destination — see the Output channel for the CONFLICT line, then ' +
          'uncheck one of the two.';
      } else {
        item.iconPath = new vscode.ThemeIcon('sync');
        item.tooltip =
          `${dest}\nselected from ${entry.branch}:${entry.srcRel}, but not currently linked.\n` +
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
  async loadBranchFiles(branch: string): Promise<vscode.TreeItem[]> {
    const cached = this.branchFilesCache.get(branch);
    if (cached) return cached;

    const items: vscode.TreeItem[] = [];
    const core = getCore(await resolveTarget());
    if (core) {
      try {
        const { entries } = await core.list(branch);
        for (const entry of entries as ListEntry[]) {
          if (entry.state === 'SKIP') continue;
          const item = new LlmTreeItem(entry.srcRel, vscode.TreeItemCollapsibleState.None);
          item.description = entry.destRel;
          item.iconPath = new vscode.ThemeIcon('file');
          item.checkboxState =
            entry.state === 'ON' ? vscode.TreeItemCheckboxState.Checked : vscode.TreeItemCheckboxState.Unchecked;
          item.llmWorkspace = { branch, srcRel: entry.srcRel };
          items.push(item);
        }
      } catch (err: any) {
        logLine(`! ${err.message}`);
      }
    }
    this.branchFilesCache.set(branch, items);
    return items;
  }

  getTreeItem(el: vscode.TreeItem): vscode.TreeItem {
    return el;
  }

  getChildren(element?: vscode.TreeItem): vscode.ProviderResult<vscode.TreeItem[]> {
    if (element) {
      const branch = (element as LlmTreeItem).llmWorkspace?.branch;
      return branch ? this.loadBranchFiles(branch) : [];
    }
    if (state.status.error) return [errorTreeItem(state.status.error)];
    const needle = branchFilter.toLowerCase();
    const names = needle ? state.branches.filter((name) => name.toLowerCase().includes(needle)) : state.branches;
    if (needle && !names.length) {
      const item = new vscode.TreeItem(`No branches match "${branchFilter}"`, vscode.TreeItemCollapsibleState.None);
      item.iconPath = new vscode.ThemeIcon('info');
      return [item];
    }
    return names.map((name) => {
      const item = new LlmTreeItem(name, vscode.TreeItemCollapsibleState.Collapsed);
      item.iconPath = new vscode.ThemeIcon('git-branch');
      item.contextValue = 'branchNode'; // matches the view/item/context "select all" menu entry
      item.llmWorkspace = { branch: name, srcRel: '' };
      return item;
    });
  }
}

async function reloadAll(): Promise<void> {
  const t = await resolveTarget();
  const core = getCore(t);
  if (!core) {
    state.status = {
      ...EMPTY_STATUS,
      error: 'Open the llm-workspace tooling repo (a git repo with a repo/ dir on some branch), or set llmWorkspace.workspaceRoot.',
    };
    state.branches = [];
  } else {
    try {
      state.status = await core.status();
      state.branches = await core.listBranches();
    } catch (err: any) {
      state.status = { ...EMPTY_STATUS, error: err.message };
      state.branches = [];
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
    statusBarItem.text = `$(warning) llm-workspace`;
    statusBarItem.tooltip = status.error;
  } else {
    statusBarItem.text = `$(link) llm-workspace`;
    statusBarItem.tooltip = 'llm-workspace — click for actions';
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

async function fixGitignoreAndRetry(verb: string, destRels: string[], retry: (core: LlmWorkspaceCore) => Promise<{ events: WorkspaceEvent[] }>): Promise<void> {
  const res = await withProgress('LLM Workspace: adding to .gitignore…', () =>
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
      `LLM Workspace: ${res.errorMessage}`,
      'Show output'
    ).then((pick) => {
      if (pick === 'Show output') output.show(true);
    });
    return;
  }
  if (res.failed) {
    vscode.window.showErrorMessage(`LLM Workspace: ${verb} failed — ${res.errorMessage || 'see output'}`, 'Show output')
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
      `LLM Workspace: ${verb} done (${summary}) — ${notGitignored.length} ${noun} skipped (no matching .gitignore pattern).`,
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
      `LLM Workspace: ${verb} done (${summary}) — ${clashes.length} ${noun} left unlinked, see Selection.`,
      'Show output'
    ).then((p) => { if (p === 'Show output') output.show(true); });
  } else {
    vscode.window.showInformationMessage(`LLM Workspace: ${verb} done (${summary}).`);
  }
}

// Adds every file in `branch` to the selection — `enable <branch>` with no
// src — shared by the inline "select all" icon and cmdLink's empty-selection
// fallback below.
function selectAllInBranch(branch: string): Thenable<OpResult> {
  return withProgress(
    `LLM Workspace: selecting all files in ${branch}…`,
    () => runOp({}, (core) => core.enable(branch))
  );
}

async function pickBranchForSelectAll(): Promise<string | undefined> {
  const core = getCore(await resolveTarget());
  if (!core) {
    vscode.window.showErrorMessage('LLM Workspace: no branches found to select files from.');
    return undefined;
  }
  const branches = await core.listBranches();
  if (!branches.length) {
    vscode.window.showErrorMessage('LLM Workspace: no branches found to select files from.');
    return undefined;
  }
  return vscode.window.showQuickPick(branches, {
    placeHolder: 'Nothing selected yet — pick a branch to select all its files from',
  });
}

async function cmdLink(): Promise<void> {
  // Link is a no-op on an empty selection — rather than leave that silent,
  // fall back to asking which branch to select everything from.
  if (!(state.status.selection || []).length) {
    const branch = await pickBranchForSelectAll();
    if (!branch) return;
    const selectRes = await selectAllInBranch(branch);
    if (selectRes.failed) {
      await reloadAll();
      reportResult(`select all in ${branch}`, selectRes);
      return;
    }
  }
  const res = await withProgress('LLM Workspace: linking…', () => runOp({}, (core) => core.link()));
  await reloadAll();
  reportResult('link', res);
}

async function cmdLinkDryRun(): Promise<void> {
  await withProgress('LLM Workspace: dry-run link…', () => runOp({ dryRun: true }, (core) => core.link()));
  output.show(true);
}

async function cmdLinkForce(): Promise<void> {
  const pick = await vscode.window.showWarningMessage(
    'Force-link overwrites any real files at link destinations. Continue?',
    { modal: true }, 'Force link'
  );
  if (pick !== 'Force link') return;
  const res = await withProgress('LLM Workspace: force linking…', () => runOp({ force: true }, (core) => core.link()));
  await reloadAll();
  reportResult('force link', res);
}

async function cmdClean(): Promise<void> {
  const pick = await vscode.window.showWarningMessage(
    'Remove every symlink llm-workspace created? Your real files are untouched.',
    { modal: true }, 'Clean'
  );
  if (pick !== 'Clean') return;
  const res = await withProgress('LLM Workspace: cleaning…', () => runOp({}, (core) => core.clean()));
  await reloadAll();
  reportResult('clean', res);
}

async function cmdOpenLinkedFile(dest: string): Promise<void> {
  if (!dest) return;
  try {
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(dest));
    await vscode.window.showTextDocument(doc, { preview: true });
  } catch (err: any) {
    vscode.window.showErrorMessage(`LLM Workspace: could not open ${dest} — ${err.message}`);
  }
}

async function cmdActionsMenu(): Promise<void> {
  const items = [
    { label: '$(link) Link', cmd: 'llmWorkspace.link' },
    { label: '$(eye) Link (dry run)', cmd: 'llmWorkspace.linkDryRun' },
    { label: '$(trash) Clean', cmd: 'llmWorkspace.clean' },
    { label: '$(close-all) Deselect all', cmd: 'llmWorkspace.deselectAll' },
    { label: '$(git-branch) Consolidate selection into branch…', cmd: 'llmWorkspace.consolidate' },
    { label: '$(refresh) Refresh', cmd: 'llmWorkspace.refresh' },
    { label: '$(output) Show output', cmd: 'llmWorkspace.showOutput' },
  ];
  const pick = await vscode.window.showQuickPick(items, { placeHolder: 'LLM Workspace actions' });
  if (pick) vscode.commands.executeCommand(pick.cmd);
}

async function cmdToggleFile(item: LlmTreeItem): Promise<void> {
  const meta = item.llmWorkspace;
  if (!meta) return;
  const enabling = item.checkboxState === vscode.TreeItemCheckboxState.Checked;
  const action = enabling ? 'enable' : 'disable';
  const res = await withProgress(
    `LLM Workspace: ${enabling ? 'enabling' : 'disabling'} ${meta.srcRel}…`,
    () => runOp({}, (core) => (enabling ? core.enable(meta.branch, meta.srcRel) : core.disable(meta.branch, meta.srcRel)))
  );
  await reloadAll();
  reportResult(action, res);
}

// Selects every file in one branch — `enable <branch>` with no src — merged
// into whatever else is already selected. Triggered by the inline icon on a
// branch row.
async function cmdSelectAllInBranch(item: LlmTreeItem): Promise<void> {
  const branch = item?.llmWorkspace?.branch;
  if (!branch) return;
  const res = await selectAllInBranch(branch);
  await reloadAll();
  reportResult(`select all in ${branch}`, res);
}

// Deselects every currently-selected file from one branch — `disable
// <branch>` with no src — leaving other branches' selections untouched.
async function cmdDeselectAllInBranch(item: LlmTreeItem): Promise<void> {
  const branch = item?.llmWorkspace?.branch;
  if (!branch) return;
  const res = await withProgress(
    `LLM Workspace: deselecting all files in ${branch}…`,
    () => runOp({}, (core) => core.disable(branch))
  );
  await reloadAll();
  reportResult(`deselect all in ${branch}`, res);
}

// Deselects every selected file across every branch — `disable` with no
// branch — and removes every link, unlike Clean which leaves the selection
// (and so restores on the next Link) untouched. Lives on the Selection
// view's title bar since it isn't scoped to one branch.
async function cmdDeselectAll(): Promise<void> {
  if (!(state.status.selection || []).length) return;
  const pick = await vscode.window.showWarningMessage(
    'Deselect every file and remove every link llm-workspace created?',
    { modal: true }, 'Deselect all'
  );
  if (pick !== 'Deselect all') return;
  const res = await withProgress('LLM Workspace: deselecting all…', () => runOp({}, (core) => core.disableAll()));
  await reloadAll();
  reportResult('deselect all', res);
}

// Bundles every currently-linked file into one new branch — a snapshot of
// this exact combination of files/branches that can be shared or reused
// without needing to reconstruct the selection. Guards on nothing-linked up
// front so the input box isn't shown for a no-op.
async function cmdConsolidate(): Promise<void> {
  const linked = new Set(state.status.linkedFiles || []);
  if (!(state.status.selection || []).some((e) => linked.has(e.destRel))) {
    vscode.window.showWarningMessage('LLM Workspace: nothing is currently linked — select and link some files first.');
    return;
  }

  const name = await vscode.window.showInputBox({
    prompt: 'New branch name for the consolidated selection',
    placeHolder: 'e.g. my-combined-setup',
    validateInput: (v) => (v.trim() ? undefined : 'branch name required'),
  });
  if (!name) return;

  const res = await withProgress(`LLM Workspace: consolidating into ${name}…`, () => runOp({}, (core) => core.consolidate(name)));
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
      `LLM Workspace: created branch '${created.branch}' with ${created.fileCount} file(s).`
    );
    return;
  }
  const warn = res.events.find((e): e is Extract<WorkspaceEvent, { type: 'WARN' }> => e.type === 'WARN');
  vscode.window
    .showWarningMessage(`LLM Workspace: consolidate did nothing${warn ? ` — ${warn.text}` : ''}.`, 'Show output')
    .then((p) => {
      if (p === 'Show output') output.show(true);
    });
}

// Scaffolds a new tooling repo — the same steps the README used to walk
// through by hand (git init the checkout, create repo/<AGENTS>/AGENTS.md,
// gitignore the internal state files) — then refreshes the sidebar against
// the freshly-created repo.
async function cmdInitialize(): Promise<void> {
  const folders = (vscode.workspace.workspaceFolders || []).map((f) => f.uri.fsPath);
  const repoRoot = await vscode.window.showInputBox({
    prompt: 'Target repo root (where linked files will land)',
    value: folders[0] || '',
  });
  if (!repoRoot) return;

  const workspaceDir = await vscode.window.showInputBox({
    prompt: 'Tooling repo location (created if missing)',
    value: path.join(repoRoot, 'llm-workspace'),
  });
  if (!workspaceDir) return;

  try {
    const { events } = await withProgress('LLM Workspace: initializing…', () => initTooling({ workspaceDir, repoRoot }));
    for (const e of events) logLine(formatEventLine(e).text);
    await reloadAll();
    vscode.window.showInformationMessage(`LLM Workspace: initialized ${workspaceDir}.`);
  } catch (err: any) {
    vscode.window.showErrorMessage(`LLM Workspace: initialize failed — ${err.message}`, 'Show output')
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
  vscode.commands.executeCommand('setContext', 'llmWorkspace.branchFilterActive', !!branchFilter);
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
  output = vscode.window.createOutputChannel('LLM Workspace');
  selectionProvider = new SelectionProvider();
  branchesProvider = new BranchesProvider();

  const selectionTreeView = vscode.window.createTreeView('llmWorkspace.selection', { treeDataProvider: selectionProvider });
  branchesTreeView = vscode.window.createTreeView('llmWorkspace.branches', { treeDataProvider: branchesProvider });
  statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  statusBarItem.command = 'llmWorkspace.actionsMenu';

  const onToggle = (e: vscode.TreeCheckboxChangeEvent<vscode.TreeItem>) => {
    for (const [item] of e.items) cmdToggleFile(item as LlmTreeItem);
  };

  context.subscriptions.push(
    output,
    selectionTreeView,
    branchesTreeView,
    statusBarItem,
    vscode.commands.registerCommand('llmWorkspace.refresh', () => reloadAll()),
    vscode.commands.registerCommand('llmWorkspace.link', cmdLink),
    vscode.commands.registerCommand('llmWorkspace.linkDryRun', cmdLinkDryRun),
    vscode.commands.registerCommand('llmWorkspace.linkForce', cmdLinkForce),
    vscode.commands.registerCommand('llmWorkspace.clean', cmdClean),
    vscode.commands.registerCommand('llmWorkspace.openLinkedFile', cmdOpenLinkedFile),
    vscode.commands.registerCommand('llmWorkspace.showOutput', () => output.show(true)),
    vscode.commands.registerCommand('llmWorkspace.actionsMenu', cmdActionsMenu),
    vscode.commands.registerCommand('llmWorkspace.filterBranches', cmdFilterBranches),
    vscode.commands.registerCommand('llmWorkspace.clearBranchFilter', cmdClearBranchFilter),
    vscode.commands.registerCommand('llmWorkspace.selectAllInBranch', cmdSelectAllInBranch),
    vscode.commands.registerCommand('llmWorkspace.deselectAllInBranch', cmdDeselectAllInBranch),
    vscode.commands.registerCommand('llmWorkspace.deselectAll', cmdDeselectAll),
    vscode.commands.registerCommand('llmWorkspace.consolidate', cmdConsolidate),
    vscode.commands.registerCommand('llmWorkspace.initialize', cmdInitialize),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('llmWorkspace')) reloadAll();
    }),
    selectionTreeView.onDidChangeCheckboxState(onToggle),
    branchesTreeView.onDidChangeCheckboxState(onToggle)
  );

  reloadAll();
}

export function deactivate(): void {}
