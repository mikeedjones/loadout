// Resolves which tooling-repo checkout(s) and target project repo the
// extension operates on, from vscode configuration and open workspace
// folders. The pure priority-chain logic lives in ./core/resolveTarget; this
// is just the vscode-facing wrapper described there.

import * as vscode from 'vscode';
import { LoadoutCore } from './core/workspace';
import { parseCfgRepos, resolveTarget as resolveTargetCore, RawRepoConfig, Target } from './core/resolveTarget';

export function getConfig(): vscode.WorkspaceConfiguration {
  return vscode.workspace.getConfiguration('loadout');
}

function readCfgRepos(): RawRepoConfig[] {
  return parseCfgRepos(getConfig().get<any[]>('repos') || []);
}

// Set once by activate() — where url-backed `loadout.repos` sources get
// cloned. Lives here (not state.ts) so this module, which already needs it
// to resolve sources, doesn't have to import state.ts (which itself imports
// getCore/resolveTarget from here) and create a cycle.
let cloneCacheDir: string;

export function initCloneCacheDir(dir: string): void {
  cloneCacheDir = dir;
}

export async function resolveTarget(): Promise<Target> {
  return resolveTargetCore({
    cfgRepos: readCfgRepos(),
    folders: (vscode.workspace.workspaceFolders || []).map((f) => f.uri.fsPath),
    cloneCacheDir,
  });
}

export function getCore(t: Target, opts: { dryRun?: boolean; force?: boolean } = {}): LoadoutCore | undefined {
  if (!t.repoRoot || !t.sources.length) return undefined;
  try {
    return new LoadoutCore({ repoRoot: t.repoRoot, sources: t.sources, ...opts });
  } catch {
    return undefined;
  }
}
