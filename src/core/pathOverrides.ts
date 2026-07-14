// Bulk per-skill destination rules for one repo source (see
// RepoSource.pathOverrides in types.ts). Deliberately plain string
// prefix/exact matching rather than a full glob engine — the real use case
// is "everything under this skill's folder", which a directory-prefix match
// already covers without adding a dependency.

import { PathOverride } from './types';

export function matchPathOverride(overrides: PathOverride[] | undefined, srcRel: string): string | undefined {
  if (!overrides) return undefined;
  for (const o of overrides) {
    const dir = o.match.replace(/\/$/, '');
    if (srcRel === o.match || srcRel.startsWith(`${dir}/`)) {
      return o.destPrefix;
    }
  }
  return undefined;
}
