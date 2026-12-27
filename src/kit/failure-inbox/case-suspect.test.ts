import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nameAndOpenMassCase, nameMassCase, nameMassCaseFromEvidence } from './case-suspect.js';
import { readCases } from '../case-ledger/index.js';

const firstFailureAt = '2026-12-27T12:00:00.000Z';
const evidence = (extra: Record<string, unknown> = {}) => ({ words: ['checkout', 'timeout'], firstFailureAt, servers: [{ host: 'one', build: '0.4.30' }, { host: 'two', build: '0.4.30' }], ...extra });

describe('CASE-NAMES-ITS-SUSPECT', () => {
  test('landing exactly two hours earlier that added every word names the PR', async () => {
    const got = await nameMassCase(evidence(), {
      landings: async () => [{ pr: 731, landedAt: '2026-12-27T10:00:00.000Z', wordsAdded: ['checkout', 'timeout'] }],
      installations: async () => [],
    });
    expect(got).toEqual({ name: 'PR #731', suspect: 'PR #731', searchStatus: 'complete', caseOpen: true });
  });

  test('all observed servers on one newer build name that build, while an older server does not match', () => {
    const got = nameMassCaseFromEvidence(evidence({ knownGoodBuild: '0.4.29' }), [], [
      { host: 'one', build: '0.4.30' }, { host: 'two', build: '0.4.30' },
    ]);
    expect(got.name).toBe('0.4.30');
    expect(got.suspect).toBe('0.4.30');
    expect(nameMassCaseFromEvidence(evidence({ knownGoodBuild: '0.4.29', servers: [{ host: 'one', build: '0.4.30' }, { host: 'old', build: '0.4.29' }] }), [], [
      { host: 'one', build: '0.4.30' }, { host: 'old', build: '0.4.29' },
    ]).name).toBe('no suspect');
  });

  test('no match is immediate and a timed-out search leaves the real case open and whole', async () => {
    const root = mkdtempSync(join(tmpdir(), 'case-suspect-'));
    try {
      const started = Date.now();
      const none = await nameAndOpenMassCase(root, evidence(), { landings: async () => [], installations: async () => [] });
      expect(none.name).toBe('no suspect');
      expect(Date.now() - started).toBeLessThan(250); // 출처: #59712 the search limit of this test is 10 ms
      const slow = await nameAndOpenMassCase(root, evidence({ firstFailureAt: '2026-12-27T13:00:00.000Z' }), {
        landings: () => new Promise(resolve => setTimeout(() => resolve([]), 1000)), installations: async () => [], // wait: a source slower than the limit
      }, 10);
      expect([slow.name, slow.searchStatus, slow.caseOpen, slow.case?.state]).toEqual(['unknown', 'timed-out', true, 'detected']);
      expect(readCases(root, 'failure-inbox')[0]?.state).toBe('detected');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('search rejection is failure, not no suspect or passed', async () => {
    const got = await nameMassCase(evidence(), { landings: async () => { throw new Error('broken line'); }, installations: async () => [] });
    expect(got.name).toBe('unknown');
    expect(got.searchStatus).toBe('failed');
    expect(got.name).not.toBe('no suspect');
  });
});
