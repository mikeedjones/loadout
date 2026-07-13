import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as manifestStore from './manifestStore';

describe('manifestStore', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'manifest-store-test-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('read returns [] when the file does not exist', () => {
    assert.deepEqual(manifestStore.read(dir), []);
  });

  it('write then read round-trips', () => {
    manifestStore.write(dir, ['CLAUDE.md', 'frontend/CLAUDE.md']);
    assert.deepEqual(manifestStore.read(dir), ['CLAUDE.md', 'frontend/CLAUDE.md']);
  });

  it('clear empties an existing manifest without deleting it', () => {
    manifestStore.write(dir, ['CLAUDE.md']);
    manifestStore.clear(dir);
    assert.equal(fs.existsSync(manifestStore.manifestFilePath(dir)), true);
    assert.deepEqual(manifestStore.read(dir), []);
  });

  it('write is a no-op under dry-run', () => {
    manifestStore.write(dir, ['CLAUDE.md'], true);
    assert.equal(fs.existsSync(manifestStore.manifestFilePath(dir)), false);
  });
});
