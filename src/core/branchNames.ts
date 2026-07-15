import { BranchFilter } from './types';

// Cleans raw `git branch -a --format=%(refname:short)` output: drops the
// bare "origin" and "*/HEAD" entries, strips the "origin/" prefix, and
// dedupes a local branch against its own remote-tracking counterpart —
// preserving first-seen order.
export function dedupeBranchNames(lines: string[]): string[] {
  const seen = new Set<string>();
  const branches: string[] = [];
  for (const raw of lines) {
    let name = raw.trim();
    if (!name || name === 'origin' || /\/HEAD$/.test(name)) continue;
    name = name.replace(/^origin\//, '');
    if (name === 'HEAD' || seen.has(name)) continue;
    seen.add(name);
    branches.push(name);
  }
  return branches;
}

// Applies a source's persisted `branchFilter` (see types.ts#BranchFilter) to
// an already-deduped branch list: `include` (if set) keeps only names
// matching at least one pattern, then `exclude` drops any name matching at
// least one of its patterns. Patterns are assumed already regex-validated by
// resolveTarget.ts. No filter (or neither list set) is a no-op passthrough.
export function applyBranchFilter(names: string[], filter?: BranchFilter): string[] {
  if (!filter) return names;
  let result = names;
  if (filter.include?.length) {
    const includeRes = filter.include.map((p) => new RegExp(p));
    result = result.filter((name) => includeRes.some((re) => re.test(name)));
  }
  if (filter.exclude?.length) {
    const excludeRes = filter.exclude.map((p) => new RegExp(p));
    result = result.filter((name) => !excludeRes.some((re) => re.test(name)));
  }
  return result;
}
