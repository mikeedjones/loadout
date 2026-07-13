import assert from 'node:assert/strict';
import { destRelFor } from './linkPaths';

describe('destRelFor', () => {
  it('renames the <AGENTS> dir and AGENTS.md filename', () => {
    assert.equal(destRelFor('<AGENTS>/skills/mr/SKILL.md', '.claude', 'CLAUDE.md'), '.claude/skills/mr/SKILL.md');
    assert.equal(destRelFor('AGENTS.md', '.claude', 'CLAUDE.md'), 'CLAUDE.md');
    assert.equal(destRelFor('frontend/AGENTS.md', '.claude', 'CLAUDE.md'), 'frontend/CLAUDE.md');
  });

  it('renames every "<AGENTS>" occurrence, not just the first', () => {
    assert.equal(destRelFor('<AGENTS>/nested/<AGENTS>/x.md', '.claude', 'CLAUDE.md'), '.claude/nested/.claude/x.md');
  });

  it('leaves a path with neither placeholder untouched', () => {
    assert.equal(destRelFor('scripts/deploy.sh', '.claude', 'CLAUDE.md'), 'scripts/deploy.sh');
  });

  it('only renames a trailing AGENTS.md, not one that is merely a substring', () => {
    assert.equal(destRelFor('NOT_AGENTS.md', '.claude', 'CLAUDE.md'), 'NOT_CLAUDE.md');
    assert.equal(destRelFor('AGENTS.md.bak', '.claude', 'CLAUDE.md'), 'AGENTS.md.bak');
  });

  it('respects custom agentsDir/agentsMdFile overrides', () => {
    assert.equal(destRelFor('<AGENTS>/AGENTS.md', '.codex', 'AGENT.md'), '.codex/AGENT.md');
  });
});
