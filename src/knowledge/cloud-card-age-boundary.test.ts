import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cloudCardReadOn, listCloudCardsOlderThanAgeLimit } from './cloud-card-age.js';

test('uses the oldest source, strict policy boundary and unknown for invalid timestamps', () => {
  const root = mkdtempSync(join(tmpdir(), 'card-boundary-'));
  try {
    const contentDir = join(root, 'content');
    mkdirSync(contentDir);
    const policyPath = join(root, 'policy.json');
    writeFileSync(policyPath, '{"maxAgeDays":30}');
    const card = (id: string, reads: string[]) => writeFileSync(join(contentDir, `${id}.json`), JSON.stringify({ id, source: `https://example.test/${id}`, sources: reads.map(read => ({ read })) }));
    card('boundary', ['2027-02-08T00:00:00Z']);
    card('oldest', ['2027-03-09T00:00:00Z', '2027-02-07T23:59:59Z']);
    card('invalid', ['2027-03-09T00:00:00Z', 'not a date']);
    const result = listCloudCardsOlderThanAgeLimit({ contentDir, policyPath, now: Date.parse('2027-03-10T00:00:00Z') });
    expect(result.map(row => row.id)).toEqual(['invalid', 'oldest']);
    expect(result[1]?.readOn).toBe('2027-02-07');
    expect(cloudCardReadOn({ sources: [{ read: '2027-03-09T00:00:00Z' }, {}] })).toBe('unknown');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
