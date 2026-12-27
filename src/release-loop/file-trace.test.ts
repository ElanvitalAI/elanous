import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileDigest, lookupFileTrace } from './file-trace.js';
import { verifyChecksums } from '../cli/release-cli.js';

test('trace lookup preserves absence and surfaces broken records and reads', () => {
  const root = mkdtempSync(join(tmpdir(), 'file-trace-'));
  try {
    const file = join(root, 'file'); writeFileSync(file, '');
    expect(lookupFileTrace(root, file)).toEqual([]);
    const dir = join(root, 'release', '1'); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'release.json'), JSON.stringify({ fileTrace: { sourceCommit: 'commit', server: 'host', checks: { checksums: 'passed', e2e: { ran: false } }, files: [{ name: 'file', sha256: fileDigest(file) }] } }));
    expect(lookupFileTrace(root, file)).toHaveLength(1);
    expect(lookupFileTrace(root, file)).toHaveLength(1);
    writeFileSync(file, 'different'); expect(lookupFileTrace(root, file)).toEqual([]);
    writeFileSync(join(dir, 'release.json'), '{'); expect(() => lookupFileTrace(root, file)).toThrow();
    expect(() => lookupFileTrace(root, join(root, 'missing'))).toThrow();
    writeFileSync(join(root, 'SHA256SUMS'), 'broken\n'); expect(verifyChecksums(root)).not.toEqual([]);
    writeFileSync(join(root, 'SHA256SUMS'), ''); expect(verifyChecksums(root)).not.toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
