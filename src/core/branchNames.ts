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
