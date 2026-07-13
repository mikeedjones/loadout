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

  describe('setDestOverride', () => {
    it('sets destOverride on the matching pair, leaving others untouched', () => {
      const pairs = [
        { branch: 'branchA', srcRel: 'a.md' },
        { branch: 'branchB', srcRel: 'a.md' },
      ];
      const updated = selectionStore.setDestOverride(pairs, 'branchA', 'a.md', 'custom/CLAUDE.md');
      assert.deepEqual(updated, [
        { branch: 'branchA', srcRel: 'a.md', destOverride: 'custom/CLAUDE.md' },
        { branch: 'branchB', srcRel: 'a.md' },
      ]);
    });

    it('clears destOverride when passed undefined', () => {
      const pairs = [{ branch: 'branchA', srcRel: 'a.md', destOverride: 'custom/CLAUDE.md' }];
      assert.deepEqual(selectionStore.setDestOverride(pairs, 'branchA', 'a.md', undefined), [
        { branch: 'branchA', srcRel: 'a.md' },
      ]);
    });

    it('is a no-op when the (branch, srcRel) is not currently selected', () => {
      const pairs = [{ branch: 'branchA', srcRel: 'a.md' }];
      assert.deepEqual(selectionStore.setDestOverride(pairs, 'branchB', 'z.md', 'x'), pairs);
    });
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

  it('round-trips a destOverride as a 3rd tab-separated column', () => {
    selectionStore.write(dir, [{ branch: 'branchA', srcRel: 'a.md', destOverride: 'custom/CLAUDE.md' }]);
    assert.equal(fs.readFileSync(selectionStore.selectionFilePath(dir), 'utf8'), 'branchA\ta.md\tcustom/CLAUDE.md\n');
    assert.deepEqual(selectionStore.read(dir), [
      { branch: 'branchA', srcRel: 'a.md', destOverride: 'custom/CLAUDE.md' },
    ]);
  });

  it('reads a plain 2-column line (no destOverride) fine alongside 3-column ones', () => {
    fs.writeFileSync(selectionStore.selectionFilePath(dir), 'branchA\ta.md\nbranchB\tb.md\tcustom/CLAUDE.md\n');
    assert.deepEqual(selectionStore.read(dir), [
      { branch: 'branchA', srcRel: 'a.md' },
      { branch: 'branchB', srcRel: 'b.md', destOverride: 'custom/CLAUDE.md' },
    ]);
  });
});
