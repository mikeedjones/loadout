import assert from 'node:assert/strict';
import { matchPathOverride } from './pathOverrides';

describe('matchPathOverride', () => {
  it('returns undefined when there are no overrides', () => {
    assert.equal(matchPathOverride(undefined, 'skills/foo/SKILL.md'), undefined);
    assert.equal(matchPathOverride([], 'skills/foo/SKILL.md'), undefined);
  });

  it('matches an exact srcRel', () => {
    const overrides = [{ match: 'AGENTS.md', destPrefix: 'root-override' }];
    assert.equal(matchPathOverride(overrides, 'AGENTS.md'), 'root-override');
    assert.equal(matchPathOverride(overrides, 'other/AGENTS.md'), undefined);
  });

  it('matches anything under a directory prefix', () => {
    const overrides = [{ match: 'skills/foo', destPrefix: 'custom/foo' }];
    assert.equal(matchPathOverride(overrides, 'skills/foo/SKILL.md'), 'custom/foo');
    assert.equal(matchPathOverride(overrides, 'skills/foo/resources/img.png'), 'custom/foo');
    assert.equal(matchPathOverride(overrides, 'skills/foobar/SKILL.md'), undefined, 'not a real path segment match');
    assert.equal(matchPathOverride(overrides, 'skills/other/SKILL.md'), undefined);
  });

  it('tolerates a trailing slash on match', () => {
    const overrides = [{ match: 'skills/foo/', destPrefix: 'custom/foo' }];
    assert.equal(matchPathOverride(overrides, 'skills/foo/SKILL.md'), 'custom/foo');
  });

  it('the first matching entry wins', () => {
    const overrides = [
      { match: 'skills/foo', destPrefix: 'first' },
      { match: 'skills/foo', destPrefix: 'second' },
    ];
    assert.equal(matchPathOverride(overrides, 'skills/foo/SKILL.md'), 'first');
  });

  it('falls through to undefined when nothing matches', () => {
    const overrides = [{ match: 'skills/foo', destPrefix: 'custom/foo' }];
    assert.equal(matchPathOverride(overrides, 'skills/bar/SKILL.md'), undefined);
  });
});
