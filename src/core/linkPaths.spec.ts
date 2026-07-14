import assert from 'node:assert/strict';
import { destRelFor } from './linkPaths';

const DEFAULT_RENAME = { '<AGENTS>': '.claude', 'AGENTS.md': 'CLAUDE.md' };

describe('destRelFor', () => {
  it('renames the <AGENTS> dir and AGENTS.md filename', () => {
    assert.equal(destRelFor('<AGENTS>/skills/mr/SKILL.md', DEFAULT_RENAME), '.claude/skills/mr/SKILL.md');
    assert.equal(destRelFor('AGENTS.md', DEFAULT_RENAME), 'CLAUDE.md');
    assert.equal(destRelFor('frontend/AGENTS.md', DEFAULT_RENAME), 'frontend/CLAUDE.md');
  });

  it('renames every "<AGENTS>" occurrence, not just the first', () => {
    assert.equal(destRelFor('<AGENTS>/nested/<AGENTS>/x.md', DEFAULT_RENAME), '.claude/nested/.claude/x.md');
  });

  it('leaves a path with neither placeholder untouched', () => {
    assert.equal(destRelFor('scripts/deploy.sh', DEFAULT_RENAME), 'scripts/deploy.sh');
  });

  it('only renames a trailing AGENTS.md, not one that is merely a substring', () => {
    assert.equal(destRelFor('NOT_AGENTS.md', DEFAULT_RENAME), 'NOT_CLAUDE.md');
    assert.equal(destRelFor('AGENTS.md.bak', DEFAULT_RENAME), 'AGENTS.md.bak');
  });

  it('respects a custom rename mapping', () => {
    assert.equal(destRelFor('<AGENTS>/AGENTS.md', { '<AGENTS>': '.codex', 'AGENTS.md': 'AGENT.md' }), '.codex/AGENT.md');
  });

  it('applies an empty mapping as a no-op, mirroring the path unchanged', () => {
    assert.equal(destRelFor('<AGENTS>/AGENTS.md', {}), '<AGENTS>/AGENTS.md');
  });

  it('supports arbitrary extra placeholder/filename pairs beyond the defaults', () => {
    assert.equal(
      destRelFor('<TOOL>/README.md', { '<TOOL>': '.codex', 'README.md': 'AGENTS.md' }),
      '.codex/AGENTS.md'
    );
  });
});
