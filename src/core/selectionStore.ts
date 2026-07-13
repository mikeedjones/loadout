// The set of (branch, srcRel) pairs that should be linked, stored one
// "branch<TAB>srcRel[<TAB>destOverride]" pair per line in an untracked
// ".loadout.selection" file, sorted and deduped. srcRel is relative to a
// branch's repo/ dir and still has the literal "<AGENTS>"/"AGENTS.md"
// placeholders — renaming is a dest-side concern (see linkPaths.ts), so the
// selection doesn't depend on the agentsDir/agentsMdFile options used at
// link time. destOverride, when present, is a full destRel (relative to the
// target repo root) that replaces whatever this pair would otherwise
// resolve to — see LoadoutCore.destRelFor.

import * as fs from 'fs';
import * as path from 'path';

export interface SelectionPair {
  branch: string;
  srcRel: string;
  destOverride?: string;
}

export function selectionFilePath(workspaceDir: string): string {
  return path.join(workspaceDir, '.loadout.selection');
}

export function read(workspaceDir: string): SelectionPair[] {
  const file = selectionFilePath(workspaceDir);
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => {
      const [branch, srcRel, destOverride] = line.split('\t');
      return destOverride ? { branch, srcRel, destOverride } : { branch, srcRel };
    })
    .filter((p): p is SelectionPair => Boolean(p.branch && p.srcRel));
}

function key(p: SelectionPair): string {
  return `${p.branch}\t${p.srcRel}`;
}

function dedupeSort(pairs: SelectionPair[]): SelectionPair[] {
  const seen = new Set<string>();
  const out: SelectionPair[] = [];
  for (const p of pairs) {
    const k = key(p);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(p);
  }
  out.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
  return out;
}

export function add(pairs: SelectionPair[], branch: string, srcRel: string): SelectionPair[] {
  return dedupeSort([...pairs, { branch, srcRel }]);
}

export function remove(pairs: SelectionPair[], branch: string, srcRel: string): SelectionPair[] {
  return pairs.filter((p) => !(p.branch === branch && p.srcRel === srcRel));
}

// Sets or clears (destOverride === undefined) the destOverride on the
// matching pair; a no-op if that (branch, srcRel) isn't currently selected —
// there's nothing to override.
export function setDestOverride(
  pairs: SelectionPair[],
  branch: string,
  srcRel: string,
  destOverride: string | undefined
): SelectionPair[] {
  return pairs.map((p) => {
    if (p.branch !== branch || p.srcRel !== srcRel) return p;
    return destOverride ? { branch, srcRel, destOverride } : { branch, srcRel };
  });
}

// Atomic temp-file + rename, mirroring the bash script's own `mktemp` + `mv`
// pattern so a crash mid-write never leaves a truncated selection file.
export function write(workspaceDir: string, pairs: SelectionPair[], dryRun?: boolean): void {
  if (dryRun) return;
  const file = selectionFilePath(workspaceDir);
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  const content = dedupeSort(pairs)
    .map((p) => (p.destOverride ? `${p.branch}\t${p.srcRel}\t${p.destOverride}` : `${p.branch}\t${p.srcRel}`))
    .join('\n');
  fs.writeFileSync(tmp, content ? `${content}\n` : '');
  fs.renameSync(tmp, file);
}
