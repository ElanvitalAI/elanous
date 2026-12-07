import { expect, test } from 'bun:test';
import { auditFinanceConfigRetirement } from './finance-config-retirement-audit';

test('stops retirement when a consumer outside the configuration scope still needs an edit', () => {
  const result = auditFinanceConfigRetirement([
    { path: 'src/user-config.ts', source: 'export const defaults = {};' },
    { path: 'src/domains/finance.ts', source: 'export const enabled = cfg.finance?.enabled === true;' },
  ]);

  expect(result).toEqual({
    status: 'scope-stop',
    inScopeRequiredFiles: [],
    outOfScopeRequiredFiles: ['src/domains/finance.ts'],
  });
});

test('reports remaining in-scope work before retirement can complete', () => {
  expect(auditFinanceConfigRetirement([
    { path: 'src/user-config/types.ts', source: 'export interface FinanceConfig { enabled: boolean }' },
    { path: 'src/user-config.ts', source: 'const FINANCE_DEFAULTS = { enabled: false };' },
  ])).toEqual({
    status: 'pending',
    inScopeRequiredFiles: ['src/user-config.ts', 'src/user-config/types.ts'],
    outOfScopeRequiredFiles: [],
  });
});

test('allows retirement when the scanned sources have no finance configuration', () => {
  expect(auditFinanceConfigRetirement([
    { path: 'src/domains/finance.ts', source: '// cfg.finance.enabled\nexport const domain = "finance";' },
    { path: 'src/agent/tool-profile.ts', source: 'export const profiles = { finance: ["finance_"] };' },
  ])).toEqual({ status: 'complete', inScopeRequiredFiles: [], outOfScopeRequiredFiles: [] });
});
