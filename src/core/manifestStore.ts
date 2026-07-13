// Records the destRels of every symlink the tool created, so `clean` can
// remove exactly those links reliably even after a file is disabled or a
// branch's content changes. Untracked, one destRel per line.

import * as fs from 'fs';
import * as path from 'path';

export function manifestFilePath(workspaceDir: string): string {
  return path.join(workspaceDir, '.llm-workspace.manifest');
}

export function read(workspaceDir: string): string[] {
  const file = manifestFilePath(workspaceDir);
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim().length > 0);
}

// Atomic temp-file + rename, matching selectionStore's write style.
export function write(workspaceDir: string, destRels: string[], dryRun?: boolean): void {
  if (dryRun) return;
  const file = manifestFilePath(workspaceDir);
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  const content = destRels.join('\n');
  fs.writeFileSync(tmp, content ? `${content}\n` : '');
  fs.renameSync(tmp, file);
}

export function clear(workspaceDir: string, dryRun?: boolean): void {
  write(workspaceDir, [], dryRun);
}
