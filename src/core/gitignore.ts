import * as fs from 'fs';
import * as path from 'path';

import * as git from './gitPlumbing';

// Is `destRel` matched by a glob in `repoRoot`'s *root* .gitignore? We let
// git do the matching (correct gitignore semantics) but only accept a match
// whose source is the root .gitignore — nested .gitignores don't count.
export async function ignoredByRootGitignore(repoRoot: string, destRel: string): Promise<boolean> {
  const result = await git.checkIgnoreV(repoRoot, destRel);
  return result.ignored && result.source === '.gitignore';
}

// An exact, always-anchoring gitignore pattern for one dest path.
export function patternFor(destRel: string): string {
  return `/${destRel}`;
}

function gitignorePath(repoRoot: string): string {
  return path.join(repoRoot, '.gitignore');
}

// Appends whatever patterns aren't already present (exact line match) to the
// target repo's root .gitignore, deduping and leaving existing lines
// untouched. Atomic temp-file + rename, matching the other store modules'
// write style.
export async function ensurePatterns(
  repoRoot: string,
  patterns: string[],
  dryRun?: boolean
): Promise<{ added: string[] }> {
  const file = gitignorePath(repoRoot);
  const existingContent = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const existingLines = new Set(existingContent.split('\n').map((l) => l.trim()));
  const toAdd = [...new Set(patterns)].filter((p) => !existingLines.has(p));
  if (!toAdd.length) return { added: [] };
  if (dryRun) return { added: toAdd };

  const needsSep = existingContent.length > 0 && !existingContent.endsWith('\n');
  const newContent = existingContent + (needsSep ? '\n' : '') + toAdd.join('\n') + '\n';
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, newContent);
  fs.renameSync(tmp, file);
  return { added: toAdd };
}
