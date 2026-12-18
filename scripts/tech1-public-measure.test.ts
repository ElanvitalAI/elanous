import { expect, test } from 'bun:test';
import { measuresFromRunEvents } from '../src/self-implement/off-diff-evidence.js';

function measure(json: unknown) {
  return Bun.spawnSync(['bun', 'scripts/tech1-public-measure.ts', 'diff.measures'], {
    stdin: Buffer.from(JSON.stringify(json)), stdout: 'pipe', stderr: 'pipe',
  });
}

test('the public metric reads all seven counts from live receipt results and omits private text', () => {
  const summary = [
    'RESULT: stray', 'EVIDENCE: private || command', 'RESULT: ' + 'x'.repeat(600),
    'EVIDENCE: no command', 'EVIDENCE: || check', 'EVIDENCE: another || command',
  ].join('\n');
  const live = measuresFromRunEvents([{ type: 'receipt', receipt: { summary } }]);
  const run = measure(live);
  expect(run.exitCode).toBe(0);
  expect(JSON.parse(run.stdout.toString())).toEqual({
    items: 2, discardedMissingVerify: 1, discardedEmptyClaim: 1, missingResult: 3,
    orphanResult: 1, anchoredEvidence: 4, truncatedResult: 1,
  });
  const changed = measure({ ...live, items: [], discardedMissingVerify: 5, discardedEmptyClaim: 6,
    missingResult: 7, orphanResult: 8, anchoredEvidence: 11, truncatedResult: 0, private: 'hidden' });
  expect(JSON.parse(changed.stdout.toString())).toEqual({
    items: 0, discardedMissingVerify: 5, discardedEmptyClaim: 6, missingResult: 7,
    orphanResult: 8, anchoredEvidence: 11, truncatedResult: 0,
  });
});

test('an incomplete result cannot publish missing counts as zero', () => {
  const run = measure({ items: [] });
  expect(run.exitCode).not.toBe(0);
  expect(run.stdout.toString()).toBe('');
  expect(run.stderr.toString()).toContain('Invalid live results: discardedMissingVerify');
});
