// Maps a source path under a branch's source dir to its destination path
// relative to the target repo root, by applying an ordered list of regex
// match/replace rules. Pure string transform — no filesystem access, so
// Node's path.relative/path.resolve (used by the callers that do touch the
// filesystem) don't need a bespoke reimplementation here.
//
// Rules run in array order, each on the previous rule's output, starting
// from srcRel — so a later rule can override anything an earlier one did
// (e.g. relocate one specific subtree after a source-wide prefix rule has
// already run) by matching its output and substituting via capture groups.
// An empty rule list is a no-op — paths pass through unchanged.
import { PathRule } from './types';

export function applyPathRules(srcRel: string, rules: PathRule[]): string {
  let result = srcRel;
  for (const rule of rules) {
    result = result.replace(new RegExp(rule.match, 'g'), rule.replace);
  }
  return result;
}
