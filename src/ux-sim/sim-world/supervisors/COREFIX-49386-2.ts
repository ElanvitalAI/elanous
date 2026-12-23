import assert from 'node:assert/strict';
import { join } from 'node:path';
import { probe } from './COREFIX-49386-1.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-49386-2', title: 'Reject malformed Windows artifact and feed receipts',
  async run({ universeRoot }) {
    const base = { version: '0.4.23', commit: 'a'.repeat(40) };
    const sign = { ...base, windowsSigned: 'signed', signed: true, signature: 'valid', timestamped: true,
      assetsDir: join(universeRoot, 'assets'), sha256: 'b'.repeat(64) };
    const feed = { ...base, feedStatus: 'done', feedRunId: '123e4567-e89b-42d3-a456-426614174000' };
    const cases: Array<[string, Record<string, unknown>, boolean]> = [
      ['desktop-win-sign', sign, true], ['desktop-feed-publish', feed, true],
      ...[{}, '', 'relative'].map(assetsDir => ['desktop-win-sign', { ...sign, assetsDir }, false] as [string, Record<string, unknown>, boolean]),
      ...[{}, '', 'bad', 'g'.repeat(64)].map(sha256 => ['desktop-win-sign', { ...sign, sha256 }, false] as [string, Record<string, unknown>, boolean]),
      ...[{}, '', ' ', 'bad'].map(feedRunId => ['desktop-feed-publish', { ...feed, feedRunId }, false] as [string, Record<string, unknown>, boolean]),
    ];
    for (const [index, [id, receipt, valid]] of cases.entries()) {
      const { state, rows } = await probe(join(universeRoot, String(index)), id, receipt);
      assert.equal(state.steps[id]?.status, valid ? 'done' : 'failed', JSON.stringify(receipt));
      assert.equal(rows.some(row => row.kind === 'step-done' && row.step === id), valid);
    }
    return { ok: true };
  },
}];
