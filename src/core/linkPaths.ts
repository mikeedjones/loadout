// Maps a source path under a branch's repo/ dir to its destination path
// relative to the target repo root, applying a rename mapping. Pure string
// transform — no filesystem access, so Node's path.relative/path.resolve
// (used by the callers that do touch the filesystem) don't need a bespoke
// reimplementation here.
//
// A `<...>`-bracketed key (e.g. "<AGENTS>") is a directory placeholder,
// replaced everywhere it appears in the path. Any other key is treated as a
// trailing filename — replaced only when the path ends with it exactly, so
// e.g. "AGENTS.md" renames a trailing AGENTS.md but leaves AGENTS.md.bak (or
// a file that merely contains "AGENTS.md" as a substring earlier in the
// name, like NOT_AGENTS.md) untouched by that particular rule. Rules run in
// object-insertion order, each on the previous rule's output. An empty
// mapping is a no-op — paths pass through unchanged.
const DIR_PLACEHOLDER_RE = /^<[^>]+>$/;

export function destRelFor(srcRel: string, rename: Record<string, string>): string {
  let destRel = srcRel;
  for (const [from, to] of Object.entries(rename)) {
    if (DIR_PLACEHOLDER_RE.test(from)) {
      destRel = destRel.split(from).join(to);
    } else if (destRel.endsWith(from)) {
      destRel = destRel.slice(0, -from.length) + to;
    }
  }
  return destRel;
}
