import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { failures, recordFailure, submitFailure } from '../../../kit/failure-inbox/index.js';
import type { SimWorldScenario } from '../types.js';

export async function immuneClassificationProof() {
  const root = mkdtempSync(join(tmpdir(), 'immune-classify-'));
  try {
    const samples = [
      ['write failed: ENOSPC', 'disk'],
      ['write failed: No space left on device', 'disk'],
      ['write failed: EDQUOT', 'disk'],
      ['login failed: invalid_grant', 'brain-login'],
      ['login failed: refresh_token_expired', 'brain-login'],
      ['connect failed: EHOSTUNREACH', 'host'],
      ['connect failed: No route to host', 'host'],
    ] as const;
    const rows = [];
    for (const [line, kind] of samples) {
      // A typed failure receipt enters the actual inbox runner and its existing HEAL handoff.
      const intake = await submitFailure(line, { ref: 'sim-target', kind: 'other' }, root, 1);
      const row = intake.kind === 'other' ? intake
        : await submitFailure(line, { ref: 'sim-target', cls: 'synthetic', kind: 'other' }, root, 1);
      rows.push({ kind: row.kind, owner: row.owner, status: row.status, expected: kind });
    }
    const unknown = recordFailure('unexplained failure', { ref: 'sim-target' }, root, 1);
    const all = failures(root);
    return {
      total: all.length, other: all.filter(row => row.kind === 'other').length,
      routed: rows.every(row => row.kind === row.expected && row.owner === 'HEAL' && row.status === 'routed'),
      unknownPreserved: all.find(row => row.id === unknown)?.kind === 'other',
    };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'GOAL-IMMUNE-OTHER-FAILURE-CLASSIFY-PROOF',
  title: 'Recognized infrastructure failures leave other and reach the existing HEAL owner',
  async run(ctx) {
    const actual = await immuneClassificationProof();
    ctx.recorder.event('immune.other-ratio', { ...actual, before: 1, after: actual.other / actual.total });
    return actual.total === 8 && actual.other === 1 && actual.routed && actual.unknownPreserved
      ? { ok: true } : { ok: false, reason: 'classification-or-handoff-mismatch', diff: JSON.stringify(actual) };
  },
}];
