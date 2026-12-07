import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

interface RetirementCandidate {
  module: string;
  coverage: string;
  disposition: 'Retired in #42661' | 'Follow-up';
}

const candidates: RetirementCandidate[] = [
  { module: 'seat-inbox-plan-ack', coverage: 'src/dashboard/input/seat-inbox-plan-ack.test.ts', disposition: 'Retired in #42661' },
  { module: 'seat-pull-choose', coverage: 'src/dashboard/input/seat-pull-choose.test.ts', disposition: 'Follow-up' },
  { module: 'state-snapshot', coverage: 'test/dashboard-state-snapshot.test.ts', disposition: 'Follow-up' },
  { module: 'dashboard-boot-fixture', coverage: 'src/dashboard/index.test.ts', disposition: 'Follow-up' },
];

test('the retirement handoff records evidence and a disposition for every candidate', () => {
  const report = readFileSync(new URL('../docs/conductor/CLASSIC-DEL-LEAF-1-2.md', import.meta.url), 'utf8');
  const rows = report.split('\n').filter((line) => line.startsWith('| `'));
  for (const { module, coverage, disposition } of candidates) {
    const row = rows.find((line) => line.startsWith('| `' + module + '` |')) ?? '';
    expect(row).toContain(coverage);
    expect(row).toContain(disposition);
  }
  expect(report).toContain('## Production importers');
  expect(report).toContain('## Focused verification');
  expect(report).toContain('## PR body');
  expect(report).toMatch(/TSC_RADIUS mode=\w+ changed=\d+ roots=\w+/);
  expect(report).toContain('2 files changed, 474 deletions(-)');
});
