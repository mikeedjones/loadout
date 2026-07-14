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

export async function resolveTarget(): Promise<Target> {
  const cfg = getConfig();
  return resolveTargetCore({
    cfgRepo: (cfg.get<string>('repoRoot') || '').trim(),
    cfgWorkspace: (cfg.get<string>('workspaceRoot') || '').trim(),
    cfgRepos: readCfgRepos(),
    folders: (vscode.workspace.workspaceFolders || []).map((f) => f.uri.fsPath),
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
