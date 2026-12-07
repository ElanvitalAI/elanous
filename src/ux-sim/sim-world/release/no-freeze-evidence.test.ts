import { expect, test } from 'bun:test';
import { historicalEvidenceFailure, type HistoricalNoFreezeEvidence } from './no-freeze-evidence.js';

test('requires separate cut, publication and main landing records inside the 0.4.5 window', () => {
  const cutSha = 'a'.repeat(40);
  const evidence: HistoricalNoFreezeEvidence = {
    cut: { version: '0.4.5', at: '2026-12-04T19:00:00Z', sha: cutSha, source: 'fixture:cut' },
    publication: { version: '0.4.5', at: '2026-12-04T21:00:00Z', sha: cutSha, source: 'fixture:tag' },
    landing: { base: 'main', mergedAt: '2026-12-04T20:17:10Z', sha: 'b'.repeat(40), source: 'fixture:pr' },
  };
  expect(historicalEvidenceFailure(evidence)).toBeNull();
  expect(historicalEvidenceFailure(null)).toMatch(/missing/i);
  expect(historicalEvidenceFailure({ ...evidence, publication: { ...evidence.publication, sha: evidence.landing.sha } })).toMatch(/SHA/);
  expect(historicalEvidenceFailure({ ...evidence, landing: { ...evidence.landing, mergedAt: evidence.cut.at } })).toMatch(/window/);
  expect(historicalEvidenceFailure({ ...evidence, landing: { ...evidence.landing, source: evidence.cut.source } })).toMatch(/sources/);
});
