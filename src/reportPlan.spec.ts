import assert from 'node:assert/strict';
import { OpResult, planConsolidateResult, planReport } from './reportPlan';

function res(overrides: Partial<OpResult>): OpResult {
  return { events: [], failed: false, ...overrides };
}

describe('planReport', () => {
  it('reports notFound when the result is notFound', () => {
    const plan = planReport('link', res({ notFound: true, errorMessage: 'no tooling repo' }));
    assert.deepEqual(plan, { kind: 'notFound', message: 'Loadout: no tooling repo' });
  });

  it('reports failed with the error message when the result failed', () => {
    const plan = planReport('link', res({ failed: true, errorMessage: 'boom' }));
    assert.deepEqual(plan, { kind: 'failed', message: 'Loadout: link failed — boom' });
  });

  it('falls back to "see output" when a failure has no error message', () => {
    const plan = planReport('link', res({ failed: true }));
    assert.deepEqual(plan, { kind: 'failed', message: 'Loadout: link failed — see output' });
  });

  it('reports a gitignore warning with the skipped destRels when any SKIP is NOT_GITIGNORED', () => {
    const plan = planReport(
      'link',
      res({
        events: [
          { type: 'LINK', destRel: 'a.md', target: '/src/a.md' },
          { type: 'SKIP', destRel: 'b.md', code: 'NOT_GITIGNORED', reason: 'no pattern' },
        ],
      })
    );
    assert.equal(plan.kind, 'gitignoreWarning');
    if (plan.kind !== 'gitignoreWarning') return;
    assert.equal(
      plan.message,
      'Loadout: link done (1 link, 1 skip) — 1 file skipped (no matching .gitignore pattern).'
    );
    assert.deepEqual(plan.skippedDestRels, ['b.md']);
  });

  it('pluralizes "files" for more than one gitignore skip', () => {
    const plan = planReport(
      'link',
      res({
        events: [
          { type: 'SKIP', destRel: 'a.md', code: 'NOT_GITIGNORED', reason: 'no pattern' },
          { type: 'SKIP', destRel: 'b.md', code: 'NOT_GITIGNORED', reason: 'no pattern' },
        ],
      })
    );
    assert.match(plan.message, /2 files skipped/);
  });

  it('reports a clash warning when there are CONFLICT/WARN events and no gitignore skips', () => {
    const plan = planReport(
      'link',
      res({
        events: [{ type: 'CONFLICT', destRel: 'a.md', owners: [{ source: 's', branch: 'main', srcRel: 'a.md' }] }],
      })
    );
    assert.deepEqual(plan, {
      kind: 'clashWarning',
      message: 'Loadout: link done (no changes) — 1 clash left unlinked, see Selection.',
    });
  });

  it('reports plain info when nothing needs surfacing', () => {
    const plan = planReport('link', res({ events: [{ type: 'LINK', destRel: 'a.md', target: '/src/a.md' }] }));
    assert.deepEqual(plan, { kind: 'info', message: 'Loadout: link done (1 link).' });
  });
});

describe('planConsolidateResult', () => {
  it('delegates to planReport for notFound', () => {
    const plan = planConsolidateResult(res({ notFound: true, errorMessage: 'no tooling repo' }), 'my-branch');
    assert.deepEqual(plan, { kind: 'notFound', message: 'Loadout: no tooling repo' });
  });

  it('delegates to planReport for failed', () => {
    const plan = planConsolidateResult(res({ failed: true, errorMessage: 'boom' }), 'my-branch');
    assert.deepEqual(plan, { kind: 'failed', message: 'Loadout: consolidate into my-branch failed — boom' });
  });

  it('reports created with the branch name and file count', () => {
    const plan = planConsolidateResult(
      res({ events: [{ type: 'CONSOLIDATE', branch: 'my-branch', fileCount: 3 }] }),
      'my-branch'
    );
    assert.deepEqual(plan, { kind: 'created', message: "Loadout: created branch 'my-branch' with 3 file(s)." });
  });

  it('reports noop with a WARN reason when nothing was created', () => {
    const plan = planConsolidateResult(res({ events: [{ type: 'WARN', text: 'nothing linked' }] }), 'my-branch');
    assert.deepEqual(plan, { kind: 'noop', message: 'Loadout: consolidate did nothing — nothing linked.' });
  });

  it('reports a bare noop when there is no WARN event either', () => {
    const plan = planConsolidateResult(res({ events: [] }), 'my-branch');
    assert.deepEqual(plan, { kind: 'noop', message: 'Loadout: consolidate did nothing.' });
  });
});
