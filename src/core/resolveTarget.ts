// No vscode import here on purpose — this module is unit-tested and used
// standalone from the CLI. It holds the pure priority-chain logic for
// deciding which directories back each configured repo source
// (workspaceDir per source) and the target project repo (repoRoot); the
// vscode-facing wrapper that reads configuration/workspace folders lives in
// extension.ts.

import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

import { BranchFilter, PathRule, RepoSource } from './types';

// The raw shape of one `loadout.repos` settings entry.
export interface RawRepoConfig {
  name: string;
  repo: string; // a local path (absolute, or relative to folders[0]) or a git URL to clone
  sourcePath?: string;
  pathRules?: PathRule[];
  branchFilter?: BranchFilter;
}

// True if `v` is an array of plain { match: string; replace: string }
// objects — the shape `pathRules` must have to be usable by
// linkPaths.ts#applyPathRules.
function isPathRuleArray(v: unknown): v is PathRule[] {
  return (
    Array.isArray(v) &&
    v.every((r) => !!r && typeof r === 'object' && typeof (r as any).match === 'string' && typeof (r as any).replace === 'string')
  );
}

// True if `v` is a plain { include?: string[]; exclude?: string[] } object —
// the shape `branchFilter` must have to be usable by
// branchNames.ts#applyBranchFilter.
function isBranchFilter(v: unknown): v is BranchFilter {
  const isStringArrayOrUndefined = (x: unknown): boolean => x === undefined || (Array.isArray(x) && x.every((s) => typeof s === 'string'));
  return (
    !!v &&
    typeof v === 'object' &&
    isStringArrayOrUndefined((v as any).include) &&
    isStringArrayOrUndefined((v as any).exclude)
  );
}

// Normalizes one `loadout.repos` settings array (raw, unvalidated JSON) into
// RawRepoConfig[], dropping entries missing the required name/repo strings.
// The vscode-facing wrapper that reads the setting lives in extension.ts.
export function parseCfgRepos(raw: unknown[]): RawRepoConfig[] {
  return raw
    .filter(
      (r): r is Record<string, unknown> =>
        !!r && typeof (r as any).name === 'string' && typeof (r as any).repo === 'string'
    )
    .map((r) => ({
      name: r.name as string,
      repo: r.repo as string,
      sourcePath: typeof r.sourcePath === 'string' ? r.sourcePath : undefined,
      pathRules: isPathRuleArray(r.pathRules) ? (r.pathRules as PathRule[]) : undefined,
      branchFilter: isBranchFilter(r.branchFilter) ? (r.branchFilter as BranchFilter) : undefined,
    }));
}

// True if `value` looks like a git URL to clone rather than a local path:
// either a scheme (https://, ssh://, git://, ...) or SCP-like syntax
// (user@host:path, e.g. git@github.com:org/repo.git). A Windows-style
// `C:\foo` path doesn't match either — no `//` after the colon, no `@`.
const URL_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//;
const SCP_LIKE_RE = /^[^\s/]+@[^\s:]+:.+/;

export function looksLikeRemoteUrl(value: string): boolean {
  return URL_SCHEME_RE.test(value) || SCP_LIKE_RE.test(value);
}

// Deterministic, filesystem-safe directory name for a url-backed source's
// clone destination. The readable prefix (scheme/user@/`.git` stripped, non-
// alnum runs collapsed) aids skimmability in the cache dir; the sha256(url)
// suffix guarantees the same url always maps to the same directory (so a
// clone is never repeated) while different urls essentially never collide
// even when their readable prefixes coincide.
export function slugForCloneUrl(url: string): string {
  const hash = crypto.createHash('sha256').update(url).digest('hex').slice(0, 12);
  const readable = url
    .trim()
    .replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, '')
    .replace(/^[^@/\s]+@/, '')
    .replace(/\.git$/i, '')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return `${readable || 'repo'}-${hash}`;
}

export interface Target {
  repoRoot: string | undefined;
  sources: RepoSource[];
  error?: string; // set when sources couldn't be resolved from a valid config (e.g. duplicate names)
}

export interface ResolveTargetInput {
  cfgRepos: RawRepoConfig[]; // loadout.repos; when non-empty, takes over from auto-detection entirely
  folders: string[]; // open workspace folder paths, in order
  cloneCacheDir?: string; // where url-backed sources get cloned; omitted by the CLI and plain-path-only tests
}

// What varies per-user is:
//   - sources: one or more tooling-repo checkouts (each a git repo with a
//     repo/ dir on each of its branches), each landing wherever its own
//     pathRules put it
//   - repoRoot: the (single, shared) target project repo the symlinks land in
// repoRoot resolution is unaffected by whether `loadout.repos` is
// configured: it's still resolved by looking at the open workspace folders,
// checking (in priority order):
//   1. the containing folder of a nested `<folder>/loadout` git repo — the
//      common layout, where you open your actual project folder and a
//      tooling repo is checked out as a subfolder inside it
//   2. folders[0]
// workspaceDir (used only by the zero-config fallback below, once
// `loadout.repos` is confirmed empty) follows the same nested-folder match,
// then falls back to the first open folder with a bare `.git` — no
// content-based scan of unrelated folders, since that's unbounded in the
// number of branches an open folder happens to have.
export async function resolveTarget(input: ResolveTargetInput): Promise<Target> {
  const { cfgRepos, folders, cloneCacheDir } = input;

  // The nested-`<folder>/loadout` check is what derives repoRootFromNesting,
  // which repoRoot depends on regardless of whether `loadout.repos` ends up
  // being used for sources — so it always runs. Its result also seeds
  // workspaceDir, which nothing reads once `loadout.repos` is configured —
  // see the zero-config fallback at the bottom of this function, its only
  // consumer.
  let workspaceDir: string | undefined;
  let repoRootFromNesting: string | undefined;
  for (const r of folders) {
    const nested = path.join(r, 'loadout');
    if (fs.existsSync(path.join(nested, '.git'))) {
      workspaceDir = nested;
      repoRootFromNesting = r;
      break;
    }
  }

  const repoRoot = repoRootFromNesting || folders[0];

  if (cfgRepos.length) {
    const seen = new Set<string>();
    for (const r of cfgRepos) {
      if (seen.has(r.name)) {
        return { repoRoot, sources: [], error: `duplicate loadout.repos name: "${r.name}"` };
      }
      seen.add(r.name);
    }

    const sources: RepoSource[] = [];
    for (const r of cfgRepos) {
      const repo = r.repo.trim();
      if (!repo) {
        return { repoRoot, sources: [], error: `loadout.repos entry "${r.name}" must set repo (a local path or a git URL)` };
      }

      for (const rule of r.pathRules ?? []) {
        try {
          new RegExp(rule.match);
        } catch (err: any) {
          return {
            repoRoot,
            sources: [],
            error: `loadout.repos entry "${r.name}": invalid pathRules match "${rule.match}": ${err.message}`,
          };
        }
      }

      for (const [key, patterns] of [
        ['include', r.branchFilter?.include],
        ['exclude', r.branchFilter?.exclude],
      ] as const) {
        for (const pattern of patterns ?? []) {
          try {
            new RegExp(pattern);
          } catch (err: any) {
            return {
              repoRoot,
              sources: [],
              error: `loadout.repos entry "${r.name}": invalid branchFilter ${key} pattern "${pattern}": ${err.message}`,
            };
          }
        }
      }

      let sourceWorkspaceDir: string;
      let remoteUrl: string | undefined;
      if (looksLikeRemoteUrl(repo)) {
        if (!cloneCacheDir) {
          return {
            repoRoot,
            sources: [],
            error: `loadout.repos entry "${r.name}" uses a git URL, but no clone cache directory is available`,
          };
        }
        sourceWorkspaceDir = path.join(cloneCacheDir, slugForCloneUrl(repo));
        remoteUrl = repo;
      } else {
        sourceWorkspaceDir = path.isAbsolute(repo) ? repo : path.resolve(folders[0] || process.cwd(), repo);
      }

      sources.push({
        name: r.name,
        workspaceDir: sourceWorkspaceDir,
        ...(remoteUrl ? { remoteUrl } : {}),
        // Unlike the zero-config fallback (which assumes today's `repo/`
        // convention), an explicitly configured repo defaults to the branch
        // root — most existing repos (e.g. a plain skills repo) don't nest
        // their content under a `repo/` subdir.
        sourcePath: r.sourcePath ?? '',
        pathRules: r.pathRules,
        branchFilter: r.branchFilter,
      });
    }
    return { repoRoot, sources };
  }

  // Zero-config fallback: exactly today's single-repo behavior, wrapped as
  // one implicit source. Only reached once `loadout.repos` is confirmed
  // empty (the `if (cfgRepos.length)` block above always returns).
  if (!workspaceDir) {
    workspaceDir = folders.find((f) => fs.existsSync(path.join(f, '.git')));
  }
  workspaceDir = workspaceDir || folders[0];

  const sources: RepoSource[] = workspaceDir ? [{ name: path.basename(workspaceDir) || 'default', workspaceDir }] : [];
  return { repoRoot, sources };
}
