import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

interface ScopeStopContract {
  followUp: string;
  configHubFiles: readonly string[];
  retainedKeys: readonly string[];
}

const contract: ScopeStopContract = {
  followUp: 'CFG-DEFAULT-HARNESS-GATES-R3',
  configHubFiles: ['src/user-config.ts', 'src/user-config/schema.ts', 'src/user-config/write.ts'],
  retainedKeys: [
    'harness.exposeGate',
    'harness.revertGuard.depth',
    'harness.budgetGate.minHeadroomPercent',
    'harness.budgetGate.onShortfall',
  ],
};

test('the scope-stop PR body carries the audit, follow-up scope, and verification', () => {
  const body = readFileSync(new URL('./cfg-default-harness-gates-r2-handoff.md', import.meta.url), 'utf8');

  expect(body).toContain('#42653');
  for (const heading of ['S', 'C', 'Q', 'A', '남긴 키', 'Editable-file expansion', 'Verification']) {
    expect(body).toContain(`## ${heading}\n`);
  }
  expect(body).toContain(`FU: \`${contract.followUp}\``);
  for (const path of [...contract.configHubFiles, ...contract.retainedKeys]) {
    expect(body).toContain(`\`${path}\``);
  }
  const counts = body.match(/Importers before → after: (\d+) → (\d+)/);
  expect(counts?.[1]).toBeDefined();
  expect(counts?.[2]).toBe(counts?.[1]!);
  expect(body).toMatch(/^사용자에게 무엇: .+/m);
  expect(body).toMatch(/^지도 갱신 메모: .+/m);
  expect(body.trimEnd().endsWith('Co-authored-by: fleet-batch <fleet-batch@elanous.local>')).toBe(true);
});
