import assert from 'node:assert/strict';
import { dedupeBranchNames } from './branchNames';

describe('dedupeBranchNames', () => {
  it('dedupes a local branch against its own remote-tracking counterpart, dropping origin/HEAD noise', () => {
    const lines = [
      'primary',
      'task/base-fe-as-skills',
      'origin/HEAD',
      'origin',
      'origin/primary',
      'origin/task/base-fe-as-skills',
      'origin/fix/macos-realpath-portability',
      '',
    ];

    assert.deepEqual(dedupeBranchNames(lines), [
      'primary',
      'task/base-fe-as-skills',
      'fix/macos-realpath-portability',
    ]);
  });

  it('preserves first-seen order and ignores blank lines', () => {
    assert.deepEqual(dedupeBranchNames(['', 'b', '', 'a', 'origin/b', '']), ['b', 'a']);
  });

  it('returns an empty array for empty input', () => {
    assert.deepEqual(dedupeBranchNames([]), []);
  });
});
