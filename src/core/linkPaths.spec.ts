import assert from 'node:assert/strict';
import { applyPathRules } from './linkPaths';

const DEFAULT_PATH_RULES = [
  { match: '<AGENTS>', replace: '.claude' },
  { match: 'AGENTS\\.md$', replace: 'CLAUDE.md' },
];

describe('applyPathRules', () => {
  it('renames the <AGENTS> dir and AGENTS.md filename', () => {
    assert.equal(applyPathRules('<AGENTS>/skills/mr/SKILL.md', DEFAULT_PATH_RULES), '.claude/skills/mr/SKILL.md');
    assert.equal(applyPathRules('AGENTS.md', DEFAULT_PATH_RULES), 'CLAUDE.md');
    assert.equal(applyPathRules('frontend/AGENTS.md', DEFAULT_PATH_RULES), 'frontend/CLAUDE.md');
  });

  it('renames every "<AGENTS>" occurrence, not just the first', () => {
    assert.equal(applyPathRules('<AGENTS>/nested/<AGENTS>/x.md', DEFAULT_PATH_RULES), '.claude/nested/.claude/x.md');
  });

  it('leaves a path matching no rule untouched', () => {
    assert.equal(applyPathRules('scripts/deploy.sh', DEFAULT_PATH_RULES), 'scripts/deploy.sh');
  });

  it('only renames a trailing AGENTS.md, not one that is merely a substring', () => {
    assert.equal(applyPathRules('NOT_AGENTS.md', DEFAULT_PATH_RULES), 'NOT_CLAUDE.md');
    assert.equal(applyPathRules('AGENTS.md.bak', DEFAULT_PATH_RULES), 'AGENTS.md.bak');
  });

  it('respects a custom rule set', () => {
    assert.equal(
      applyPathRules('<AGENTS>/AGENTS.md', [
        { match: '<AGENTS>', replace: '.codex' },
        { match: 'AGENTS\\.md$', replace: 'AGENT.md' },
      ]),
      '.codex/AGENT.md'
    );
  });

  it('applies an empty rule list as a no-op, mirroring the path unchanged', () => {
    assert.equal(applyPathRules('<AGENTS>/AGENTS.md', []), '<AGENTS>/AGENTS.md');
  });

  it('supports arbitrary extra rules beyond the defaults', () => {
    assert.equal(
      applyPathRules('<TOOL>/README.md', [
        { match: '<TOOL>', replace: '.codex' },
        { match: 'README\\.md$', replace: 'AGENTS.md' },
      ]),
      '.codex/AGENTS.md'
    );
  });

  it('applies rules in order, each on the previous rule\'s output — a later rule can override an earlier prefix', () => {
    assert.equal(
      applyPathRules('skills/special/SKILL.md', [
        { match: '^', replace: 'backend/' },
        { match: '^backend/skills/special(/.*)?$', replace: 'custom-dest$1' },
      ]),
      'custom-dest/SKILL.md'
    );
  });

  it('supports capture-group replacement for relocating a whole subtree', () => {
    assert.equal(
      applyPathRules('skills/my-skill/resources/img.png', [
        { match: '^skills/my-skill/(.*)$', replace: 'somewhere/else/$1' },
      ]),
      'somewhere/else/resources/img.png'
    );
  });
});
