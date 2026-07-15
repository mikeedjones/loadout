import assert from 'node:assert/strict';
import { applyBranchFilter, dedupeBranchNames } from './branchNames';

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

describe('applyBranchFilter', () => {
  const names = ['main', 'release/1.0', 'release/2.0', 'feature/foo', 'dependabot/npm/bar'];

  it('passes names through unchanged when there is no filter', () => {
    assert.deepEqual(applyBranchFilter(names), names);
  });

  it('passes names through unchanged when include/exclude are both unset', () => {
    assert.deepEqual(applyBranchFilter(names, {}), names);
  });

  it('keeps only names matching an include pattern', () => {
    assert.deepEqual(applyBranchFilter(names, { include: ['^release/'] }), ['release/1.0', 'release/2.0']);
  });

  it('drops names matching an exclude pattern', () => {
    assert.deepEqual(applyBranchFilter(names, { exclude: ['^dependabot/'] }), ['main', 'release/1.0', 'release/2.0', 'feature/foo']);
  });

  it('applies exclude after include', () => {
    assert.deepEqual(
      applyBranchFilter(names, { include: ['^release/', '^main$'], exclude: ['2\\.0$'] }),
      ['main', 'release/1.0']
    );
  });

  it('an include with no matches yields an empty array', () => {
    assert.deepEqual(applyBranchFilter(names, { include: ['^nope/'] }), []);
  });
});
