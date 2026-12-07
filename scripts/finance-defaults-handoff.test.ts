import { expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';

interface BlockedFinanceHandoff {
  status: 'Blocked';
  verification: 'Pending';
  followUp: string;
  scope: { configuration: string[]; readers: string[] };
}

const contract: BlockedFinanceHandoff = {
  status: 'Blocked',
  verification: 'Pending',
  followUp: 'FU: Supply the parent candidate file list and add missing existing configuration and finance-reader paths before implementation.',
  scope: {
    configuration: ['src/user-config.ts', 'src/user-config/types.ts', 'src/user-config/write.ts'],
    readers: [
      'src/dispatch/dig-goal-armer.ts',
      'src/dispatch/replay-goal-armer.ts',
      'src/nexus/index.ts',
      'src/domains/dashboard-data.ts',
      'src/domains/kg-extract.ts',
      'src/domains/kg-consolidate.ts',
      'src/nexus/api/trade-proposal.ts',
    ],
  },
};

test('Finance handoff records the blocked scope and the paths to supply before implementation', () => {
  const report = readFileSync(new URL('./finance-defaults-handoff.md', import.meta.url), 'utf8');
  expect(report).toContain('# CFG-DEFAULT-FINANCE-R2-2 (0.4.7)');
  expect(report).toContain('Parent CFG-DEFAULT-FINANCE-R2. Depends on CFG-DEFAULT-FINANCE-R2-1 (#42663).');
  expect(report).toContain('[R2-1 scope audit](finance-defaults-scope.md)');
  expect(report).toContain(`Status: ${contract.status}`);
  expect(report).toContain(`Migration verification: ${contract.verification}`);
  expect(report).toContain(contract.followUp);
  const headings = [...report.matchAll(/^## (.+)$/gm)].map(match => match[1]);
  expect(headings).toEqual(['S', 'C', 'Q', 'A', 'Configuration paths', 'Finance-reader paths', 'Verification']);
  for (const [heading, paths] of [
    ['Configuration paths', contract.scope.configuration],
    ['Finance-reader paths', contract.scope.readers],
  ] as const) {
    const section = report.split(`## ${heading}\n`)[1]!.split('\n## ')[0]!;
    const citedPaths = [...section.matchAll(/^- `(src\/[^\x60]+)`/gm)].map(match => match[1]);
    expect(citedPaths).toEqual(paths);
    for (const path of paths) expect(existsSync(new URL(`../${path}`, import.meta.url))).toBe(true);
  }
  expect(report).toContain('지도 갱신 메모: none');
});
