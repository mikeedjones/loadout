// Maps a source path under a branch's repo/ dir to its destination path
// relative to the target repo root, applying the "<AGENTS>" dir rename and
// "AGENTS.md" filename rename. Pure string transform — no filesystem access,
// so Node's path.relative/path.resolve (used by the callers that do touch
// the filesystem) don't need a bespoke reimplementation here.
export function destRelFor(srcRel: string, agentsDir: string, agentsMdFile: string): string {
  let destRel = srcRel.split('<AGENTS>').join(agentsDir);
  if (destRel.endsWith('AGENTS.md')) {
    destRel = destRel.slice(0, -'AGENTS.md'.length) + agentsMdFile;
  }
  return destRel;
}
