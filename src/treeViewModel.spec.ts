import assert from 'node:assert/strict';
import * as path from 'node:path';
import { StatusResult } from './core/types';
import { buildBranchFileRows, buildSelectionRows, filterBranchNames } from './treeViewModel';

const BASE_STATUS: StatusResult = {
  repoRoot: '/repo',
  selection: [],
  linkedFiles: [],
  clashes: [],
};

describe('buildSelectionRows', () => {
  it('reports an error state when status carries one', () => {
    const rows = buildSelectionRows({ ...BASE_STATUS, error: 'boom' }, []);
    assert.deepEqual(rows, { kind: 'error', message: 'boom' });
  });

  it('reports empty when nothing is selected', () => {
    const rows = buildSelectionRows(BASE_STATUS, ['only']);
    assert.deepEqual(rows, { kind: 'empty' });
  });

  it('marks a selected+linked file as linked, with a from-tooltip', () => {
    const status: StatusResult = {
      ...BASE_STATUS,
      selection: [{ source: 'skills', branch: 'main', srcRel: 'a.md', destRel: 'a.md' }],
      linkedFiles: ['a.md'],
    };
    const rows = buildSelectionRows(status, ['skills']);
    assert.equal(rows.kind, 'rows');
    if (rows.kind !== 'rows') return;
    assert.equal(rows.rows.length, 1);
    const row = rows.rows[0];
    assert.equal(row.status, 'linked');
    assert.equal(row.dest, path.join('/repo', 'a.md'));
    assert.equal(row.description, 'main:a.md');
    assert.equal(row.tooltip, `${row.dest}\nfrom skills:main:a.md`);
  });

  it('marks a selected-but-clashing file as clashing, with a clash tooltip', () => {
    const status: StatusResult = {
      ...BASE_STATUS,
      selection: [{ source: 'skills', branch: 'main', srcRel: 'a.md', destRel: 'a.md' }],
      clashes: ['a.md'],
    };
    const rows = buildSelectionRows(status, ['skills']);
    assert.equal(rows.kind, 'rows');
    if (rows.kind !== 'rows') return;
    assert.equal(rows.rows[0].status, 'clashing');
    assert.match(rows.rows[0].tooltip, /This is a clash with another selected file/);
  });

  it('marks a selected-but-unlinked, non-clashing file as pending', () => {
    const status: StatusResult = {
      ...BASE_STATUS,
      selection: [{ source: 'skills', branch: 'main', srcRel: 'a.md', destRel: 'a.md' }],
    };
    const rows = buildSelectionRows(status, ['skills']);
    assert.equal(rows.kind, 'rows');
    if (rows.kind !== 'rows') return;
    assert.equal(rows.rows[0].status, 'pending');
    assert.match(rows.rows[0].tooltip, /Run Link to sync it in/);
  });

  it('prefixes the description with the source name when multiple sources are configured', () => {
    const status: StatusResult = {
      ...BASE_STATUS,
      selection: [{ source: 'skills', branch: 'main', srcRel: 'a.md', destRel: 'a.md' }],
    };
    const rows = buildSelectionRows(status, ['skills', 'other']);
    assert.equal(rows.kind, 'rows');
    if (rows.kind !== 'rows') return;
    assert.equal(rows.rows[0].description, 'skills · main:a.md');
  });

  it('appends a custom-destination note to the tooltip when destOverride is set', () => {
    const status: StatusResult = {
      ...BASE_STATUS,
      selection: [{ source: 'skills', branch: 'main', srcRel: 'a.md', destRel: 'custom/a.md', destOverride: 'custom/a.md' }],
      linkedFiles: ['custom/a.md'],
    };
    const rows = buildSelectionRows(status, ['skills']);
    assert.equal(rows.kind, 'rows');
    if (rows.kind !== 'rows') return;
    assert.match(rows.rows[0].tooltip, /\(custom destination\)/);
  });
});

describe('buildBranchFileRows', () => {
  it('drops SKIP entries from rows, but surfaces their destRels', () => {
    const result = buildBranchFileRows([{ state: 'SKIP', srcRel: 'a.md', destRel: 'a.md', reason: 'not gitignored' }]);
    assert.deepEqual(result, { rows: [], notGitignoredDestRels: ['a.md'] });
  });

  it('marks ON entries checked and OFF entries unchecked', () => {
    const result = buildBranchFileRows([
      { state: 'ON', srcRel: 'a.md', destRel: 'a.md' },
      { state: 'OFF', srcRel: 'b.md', destRel: 'b.md' },
    ]);
    assert.deepEqual(result.rows, [
      { srcRel: 'a.md', destRel: 'a.md', checked: true, tooltip: undefined },
      { srcRel: 'b.md', destRel: 'b.md', checked: false, tooltip: undefined },
    ]);
    assert.deepEqual(result.notGitignoredDestRels, []);
  });

  it('sets a custom-destination tooltip only for ON entries with a destOverride', () => {
    const result = buildBranchFileRows([
      { state: 'ON', srcRel: 'a.md', destRel: 'custom/a.md', destOverride: 'custom/a.md' },
    ]);
    assert.equal(result.rows[0].tooltip, 'custom destination: custom/a.md');
  });

  it('keeps notGitignoredDestRels alongside selectable rows for a mixed branch', () => {
    const result = buildBranchFileRows([
      { state: 'ON', srcRel: 'a.md', destRel: 'a.md' },
      { state: 'SKIP', srcRel: 'b.md', destRel: 'b.md', reason: 'not gitignored' },
    ]);
    assert.equal(result.rows.length, 1);
    assert.deepEqual(result.notGitignoredDestRels, ['b.md']);
  });
});

describe('filterBranchNames', () => {
  const names = ['main', 'feature/frontend', 'feature/backend'];

  it('returns every name when the filter is empty', () => {
    assert.deepEqual(filterBranchNames(names, ''), names);
  });

  it('matches case-insensitively by substring', () => {
    assert.deepEqual(filterBranchNames(names, 'FRONT'), ['feature/frontend']);
  });

  it('returns an empty array when nothing matches', () => {
    assert.deepEqual(filterBranchNames(names, 'nope'), []);
  });
});
