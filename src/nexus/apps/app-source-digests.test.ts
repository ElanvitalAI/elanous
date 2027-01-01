import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createObjectStore } from '../../storage/object-store.js';
import { appSourceSnapshotFileDigests, createAppSourceSnapshot } from './app-source-snapshot.js';

test('verified snapshot exposes digests rather than contents for version diffs', () => {
  const root = mkdtempSync(join(tmpdir(), 'source-digests-'));
  try {
    const sourceRoot = join(root, 'source'); mkdirSync(sourceRoot);
    writeFileSync(join(sourceRoot, 'page.ts'), 'example');
    const objectStore = createObjectStore({ provider: 'local', localDir: join(root, 'objects'), bucket: '', publicBucket: '', prefix: '' });
    const snapshot = createAppSourceSnapshot({ appSlug: 'notes', deploymentId: 'v1', sourceRoot, objectStore, record: () => {} });
    const input = { appSlug: 'notes', deploymentId: 'v1', fingerprint: snapshot.fingerprint, objectStore };
    expect(appSourceSnapshotFileDigests(input)).toEqual({ 'page.ts': createHash('sha256').update('example').digest('hex') });
    expect(() => appSourceSnapshotFileDigests({ ...input, fingerprint: 'a'.repeat(64) })).toThrow();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
