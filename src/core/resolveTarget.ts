// No vscode import here on purpose — this module is unit-tested and used
// standalone from the CLI. It holds the pure priority-chain logic for
// deciding which directories back each configured repo source
// (workspaceDir per source) and the target project repo (repoRoot); the
// vscode-facing wrapper that reads configuration/workspace folders lives in
// extension.ts.

import * as fs from 'fs';
import * as path from 'path';

import { looksLikeToolingRepo } from './detect';
import { PathOverride, RepoSource } from './types';

// The raw shape of one `loadout.repos` settings entry.
export interface RawRepoConfig {
  name: string;
  workspaceRoot: string;
  destPrefix?: string;
  agentsDir?: string;
  agentsMdFile?: string;
  pathOverrides?: PathOverride[];
}

// Normalizes one `loadout.repos` settings array (raw, unvalidated JSON) into
// RawRepoConfig[], dropping entries missing the required name/workspaceRoot
// strings. The vscode-facing wrapper that reads the setting lives in
// extension.ts.
export function parseCfgRepos(raw: unknown[]): RawRepoConfig[] {
  return raw
    .filter(
      (r): r is Record<string, unknown> =>
        !!r && typeof (r as any).name === 'string' && typeof (r as any).workspaceRoot === 'string'
    )
    .map((r) => ({
      name: r.name as string,
      workspaceRoot: r.workspaceRoot as string,
      destPrefix: typeof r.destPrefix === 'string' ? r.destPrefix : undefined,
      agentsDir: typeof r.agentsDir === 'string' ? r.agentsDir : undefined,
      agentsMdFile: typeof r.agentsMdFile === 'string' ? r.agentsMdFile : undefined,
      pathOverrides: Array.isArray(r.pathOverrides) ? (r.pathOverrides as PathOverride[]) : undefined,
    }));
}

export interface Target {
  repoRoot: string | undefined;
  sources: RepoSource[];
  error?: string; // set when sources couldn't be resolved from a valid config (e.g. duplicate names)
}

export interface ResolveTargetInput {
  cfgRepo: string; // already trimmed; '' if unset
  cfgWorkspace: string; // already trimmed; '' if unset — legacy single-repo fallback
  cfgRepos: RawRepoConfig[]; // loadout.repos; when non-empty, takes over from cfgWorkspace/auto-detection entirely
  folders: string[]; // open workspace folder paths, in order
}

// What varies per-user is:
//   - sources: one or more tooling-repo checkouts (each a git repo with a
//     repo/ dir on each of its branches), each landing under its own
//     destPrefix
//   - repoRoot: the (single, shared) target project repo the symlinks land in
// repoRoot resolution is unaffected by whether `loadout.repos` is
// configured: it's still resolved by looking at the open workspace folders,
// checking (in priority order):
//   1. cfgRepo, if set
//   2. the containing folder of a nested `<folder>/loadout` git repo — the
//      common layout, where you open your actual project folder and (a)
//      tooling repo is checked out as a subfolder inside it
//   3. folders[0]
export async function resolveTarget(input: ResolveTargetInput): Promise<Target> {
  const { cfgRepo, cfgWorkspace, cfgRepos, folders } = input;

  const roots: string[] = [];
  if (cfgRepo) roots.push(cfgRepo);
  roots.push(...folders);

  // Legacy single-source detection chain, unchanged — also what derives
  // repoRootFromNesting, which repoRoot depends on regardless of whether
  // `loadout.repos` ends up being used for sources.
  let workspaceDir: string | undefined = cfgWorkspace || undefined;
  let repoRootFromNesting: string | undefined;
  if (!workspaceDir) {
    for (const r of roots) {
      const nested = path.join(r, 'loadout');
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

  if (cfgRepos.length) {
    const seen = new Set<string>();
    for (const r of cfgRepos) {
      if (seen.has(r.name)) {
        return { repoRoot, sources: [], error: `duplicate loadout.repos name: "${r.name}"` };
      }
      seen.add(r.name);
    }
    const sources: RepoSource[] = cfgRepos.map((r) => ({
      name: r.name,
      workspaceDir: path.isAbsolute(r.workspaceRoot)
        ? r.workspaceRoot
        : path.resolve(folders[0] || process.cwd(), r.workspaceRoot),
      destPrefix: r.destPrefix,
      agentsDir: r.agentsDir,
      agentsMdFile: r.agentsMdFile,
      pathOverrides: r.pathOverrides,
    }));
    return { repoRoot, sources };
  }

  // Zero-config fallback: exactly today's single-repo behavior, wrapped as
  // one implicit source.
  const sources: RepoSource[] = workspaceDir ? [{ name: path.basename(workspaceDir) || 'default', workspaceDir }] : [];
  return { repoRoot, sources };
}
