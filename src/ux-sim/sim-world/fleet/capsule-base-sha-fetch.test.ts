import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { baseShaFetchScene } from './capsule-base-sha-fetch.js';

test('capsule fetches an absent base once and names an unavailable base', async () => {
  const root = mkdtempSync(join(tmpdir(), 'capsule-base-fetch-'));
  try { expect(await baseShaFetchScene(root)).toEqual({ launched: true, correctHead: true, successFetches: 1, contractHead: true, contractFetches: 1, snapshotReady: true, snapshotError: '', snapshotSuccessFetches: 1, snapshotFetches: 1, snapshotNamedRefusal: true, missingFetches: 1, namedRefusal: true, refusal: '' }); }
  finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);
