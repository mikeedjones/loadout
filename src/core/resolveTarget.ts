// No vscode import here on purpose — this module is unit-tested and used
// standalone from the CLI. It holds the pure priority-chain logic for
// deciding which directories to use as the tooling-repo checkout
// (workspaceDir) and the target project repo (repoRoot); the vscode-facing
// wrapper that reads configuration/workspace folders lives in extension.ts.

import * as fs from 'fs';
import * as path from 'path';

import { looksLikeToolingRepo } from './detect';

export interface Target {
  workspaceDir: string | undefined;
  repoRoot: string | undefined;
}

export interface ResolveTargetInput {
  cfgRepo: string; // already trimmed; '' if unset
  cfgWorkspace: string; // already trimmed; '' if unset
  folders: string[]; // open workspace folder paths, in order
}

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
export async function resolveTarget(input: ResolveTargetInput): Promise<Target> {
  const { cfgRepo, cfgWorkspace, folders } = input;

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
