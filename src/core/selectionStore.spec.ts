import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as selectionStore from './selectionStore';

describe('selectionStore array ops', () => {
  it('add appends and sorts, deduping an exact repeat', () => {
    let pairs = selectionStore.add([], 'branchB', 'z.md');
    pairs = selectionStore.add(pairs, 'branchA', 'a.md');
    pairs = selectionStore.add(pairs, 'branchB', 'z.md');
    assert.deepEqual(pairs, [
      { branch: 'branchA', srcRel: 'a.md' },
      { branch: 'branchB', srcRel: 'z.md' },
    ]);
  });

  it('remove drops only the matching (branch, srcRel) pair', () => {
    const pairs = [
      { branch: 'branchA', srcRel: 'a.md' },
      { branch: 'branchB', srcRel: 'a.md' },
    ];
    assert.deepEqual(selectionStore.remove(pairs, 'branchA', 'a.md'), [{ branch: 'branchB', srcRel: 'a.md' }]);
  });
});

describe('selectionStore read/write', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'selection-store-test-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('read returns [] when the file does not exist', () => {
    assert.deepEqual(selectionStore.read(dir), []);
  });

  it('write then read round-trips, sorted and deduped', () => {
    selectionStore.write(dir, [
      { branch: 'branchB', srcRel: 'z.md' },
      { branch: 'branchA', srcRel: 'a.md' },
      { branch: 'branchA', srcRel: 'a.md' },
    ]);
    assert.deepEqual(selectionStore.read(dir), [
      { branch: 'branchA', srcRel: 'a.md' },
      { branch: 'branchB', srcRel: 'z.md' },
    ]);
  });

  it('write is a no-op under dry-run', () => {
    selectionStore.write(dir, [{ branch: 'branchA', srcRel: 'a.md' }], true);
    assert.equal(fs.existsSync(selectionStore.selectionFilePath(dir)), false);
  });

  it('write with an empty array leaves an empty (not missing) file', () => {
    selectionStore.write(dir, [{ branch: 'branchA', srcRel: 'a.md' }]);
    selectionStore.write(dir, []);
    assert.equal(fs.readFileSync(selectionStore.selectionFilePath(dir), 'utf8'), '');
    assert.deepEqual(selectionStore.read(dir), []);
  });
});
