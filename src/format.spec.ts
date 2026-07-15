import assert from 'node:assert/strict';
import {
  formatEventLine,
  formatListResult,
  formatStatus,
  clashEvents,
  summariseEvents,
} from './format';
import { ListResult, StatusResult, WorkspaceEvent } from './core/types';

describe('formatEventLine', () => {
  it('routes progress events to stdout', () => {
    assert.deepEqual(formatEventLine({ type: 'LINK', destRel: 'CLAUDE.md', target: '../a/b' }), {
      stream: 'stdout',
      text: 'LINK CLAUDE.md -> ../a/b',
    });
    assert.deepEqual(formatEventLine({ type: 'OK', destRel: 'CLAUDE.md' }), { stream: 'stdout', text: 'OK   CLAUDE.md' });
    assert.deepEqual(formatEventLine({ type: 'UNLINK', destRel: 'CLAUDE.md' }), {
      stream: 'stdout',
      text: 'UNLINK CLAUDE.md',
    });
    assert.deepEqual(formatEventLine({ type: 'WORKTREE', branch: 'branchA', relPath: 'worktrees/branchA' }), {
      stream: 'stdout',
      text: 'WORKTREE branchA -> worktrees/branchA',
    });
    assert.deepEqual(formatEventLine({ type: 'UNWORKTREE', branch: 'branchA' }), {
      stream: 'stdout',
      text: 'UNWORKTREE branchA',
    });
    assert.deepEqual(formatEventLine({ type: 'DRY', text: 'rm -f /x' }), { stream: 'stdout', text: 'DRY  rm -f /x' });
  });

  it('routes diagnostics to stderr', () => {
    assert.deepEqual(
      formatEventLine({ type: 'SKIP', destRel: 'CLAUDE.md', code: 'DEST_EXISTS', reason: 'exists; use -f to replace' }),
      { stream: 'stderr', text: 'SKIP CLAUDE.md (exists; use -f to replace)' }
    );
    assert.deepEqual(formatEventLine({ type: 'WARN', text: 'something' }), { stream: 'stderr', text: 'WARN something' });
    assert.deepEqual(
      formatEventLine({
        type: 'CONFLICT',
        destRel: 'CLAUDE.md',
        owners: [
          { source: 'main', branch: 'branchA', srcRel: 'AGENTS.md' },
          { source: 'main', branch: 'branchB', srcRel: 'AGENTS.md' },
        ],
      }),
      { stream: 'stderr', text: 'CONFLICT CLAUDE.md (main:branchA:AGENTS.md, main:branchB:AGENTS.md)' }
    );
  });
});

describe('summariseEvents', () => {
  it('counts each summarised type and reports them in order', () => {
    const events: WorkspaceEvent[] = [
      { type: 'LINK', destRel: 'a', target: 'x' },
      { type: 'LINK', destRel: 'b', target: 'y' },
      { type: 'OK', destRel: 'c' },
      { type: 'UNLINK', destRel: 'd' },
      { type: 'SKIP', destRel: 'e', code: 'DEST_EXISTS', reason: 'exists; use -f to replace' },
      { type: 'DRY', text: 'rm -f x' },
    ];
    assert.equal(summariseEvents(events), '2 link, 1 ok, 1 unlink, 1 skip, 1 dry');
  });

  it('reports "no changes" for an empty event list', () => {
    assert.equal(summariseEvents([]), 'no changes');
  });

  it('ignores WARN/CONFLICT/WORKTREE/UNWORKTREE events', () => {
    const events: WorkspaceEvent[] = [
      { type: 'CONFLICT', destRel: 'a', owners: [] },
      { type: 'WARN', text: 'x' },
      { type: 'WORKTREE', branch: 'b', relPath: 'p' },
      { type: 'LINK', destRel: 'only-this-counts', target: 'x' },
    ];
    assert.equal(summariseEvents(events), '1 link');
  });
});

describe('clashEvents', () => {
  it('pulls CONFLICT and WARN events out of a mixed batch', () => {
    const conflict: WorkspaceEvent = {
      type: 'CONFLICT',
      destRel: 'CLAUDE.md',
      owners: [
        { source: 'main', branch: 'branchA', srcRel: 'AGENTS.md' },
        { source: 'main', branch: 'fake-clash', srcRel: 'AGENTS.md' },
      ],
    };
    const warn: WorkspaceEvent = { type: 'WARN', text: 'frontend/CLAUDE.md (branchA:frontend/AGENTS.md not found)' };
    const events: WorkspaceEvent[] = [{ type: 'LINK', destRel: 'x', target: 'y' }, conflict, warn];
    assert.deepEqual(clashEvents(events), [conflict, warn]);
  });

  it('returns an empty array for an empty or clash-free batch', () => {
    assert.deepEqual(clashEvents([]), []);
    assert.deepEqual(clashEvents([{ type: 'LINK', destRel: 'x', target: 'y' }]), []);
  });
});

describe('formatStatus', () => {
  it('formats a full status blob with selection and linked files', () => {
    const status: StatusResult = {
      repoRoot: '/tmp/clonetest-repo',
      selection: [
        { source: 'main', branch: 'task/base-fe-as-skills', srcRel: '<AGENTS>/skills/mr/SKILL.md', destRel: '.claude/skills/mr/SKILL.md' },
        { source: 'main', branch: 'task/base-fe-as-skills', srcRel: 'AGENTS.md', destRel: 'CLAUDE.md' },
      ],
      linkedFiles: ['.claude/skills/mr/SKILL.md', 'CLAUDE.md'],
      clashes: [],
    };
    const text = formatStatus(status);
    assert.match(text, /repo root:\s+\/tmp\/clonetest-repo/);
    assert.match(text, /selection:\n\s+main\ttask\/base-fe-as-skills/);
    assert.match(text, /linked files:\n\s+\.claude\/skills\/mr\/SKILL\.md\n\s+CLAUDE\.md/);
    assert.match(text, /clashes:\s+\(none\)/);
  });

  it('formats an empty state with "(none)"/"(none recorded)" placeholders', () => {
    const status: StatusResult = {
      repoRoot: '/tmp/repo',
      selection: [],
      linkedFiles: [],
      clashes: [],
    };
    const text = formatStatus(status);
    assert.match(text, /selection:\s+\(none\)/);
    assert.match(text, /linked files:\s+\(none recorded\)/);
    assert.match(text, /clashes:\s+\(none\)/);
  });

  it('formats a real clash', () => {
    const status: StatusResult = {
      repoRoot: '/tmp/repo',
      selection: [],
      linkedFiles: [],
      clashes: ['CLAUDE.md'],
    };
    assert.match(formatStatus(status), /clashes:\n\s+CLAUDE\.md/);
  });
});

describe('formatListResult', () => {
  it('formats ON/OFF/SKIP rows as tab-separated lines', () => {
    const list: ListResult = {
      branch: 'branchA',
      entries: [
        { state: 'ON', srcRel: 'AGENTS.md', destRel: 'CLAUDE.md' },
        { state: 'OFF', srcRel: 'scripts/AGENTS.md', destRel: 'scripts/CLAUDE.md' },
        { state: 'SKIP', srcRel: 'notes/AGENTS.md', destRel: 'notes/CLAUDE.md', reason: 'no matching glob in root .gitignore' },
      ],
    };
    assert.equal(
      formatListResult(list),
      [
        'ON\tAGENTS.md\tCLAUDE.md',
        'OFF\tscripts/AGENTS.md\tscripts/CLAUDE.md',
        'SKIP\tnotes/AGENTS.md\tno matching glob in root .gitignore',
        '',
      ].join('\n')
    );
  });

  it('formats an empty result as an empty string', () => {
    assert.equal(formatListResult({ branch: 'branchA', entries: [] }), '');
  });
});
