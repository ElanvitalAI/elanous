import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

test('the loop ledger reader imports its log target type from the dependency-free contract', () => {
  const contract = readFileSync(new URL('./logs-contract.ts', import.meta.url), 'utf8');
  const reader = readFileSync(new URL('../loops/orchestrator/finish-rate.ts', import.meta.url), 'utf8');

  expect(contract).not.toMatch(/^\s*(?:import\b|export\b[^\n]*\bfrom\s)/m);
  expect(reader).toMatch(/import type \{ LogTarget \} from ['"]\.\.\/\.\.\/cli\/logs-contract\.js['"]/);
});
