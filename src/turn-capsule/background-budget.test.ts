import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BACKGROUND_BUDGET, parseBackgroundBudget } from './background-budget.js';
import { CAPSULE_SYNC_CAP_MS, SHELL_SYNC_CAP_MS } from './contract.js';
import { DEFAULT_BACKGROUND_AFTER_MS } from '../shell-runner/types.js';

const ROOT = join(import.meta.dir, '..', '..');
const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8');
/** The four former clocks (WORKER-UNIFY §2-1 · §7) plus the contract that names the budget. */
const CLOCK_FILES = [
  'src/turn-capsule/shell-capsule.ts', 'src/skills/tools/agent.ts', 'src/turn-capsule/call-lifecycle.ts',
  'src/shell-runner/registry.ts', 'src/shell-runner/types.ts', 'src/turn-capsule/contract.ts',
];

describe('SHELL-CLOCK-ONE — one background-detach budget', () => {
  test('the contract constants and the registry default are the policy values', () => {
    expect(CAPSULE_SYNC_CAP_MS).toBe(BACKGROUND_BUDGET.defaultMs);
    expect(SHELL_SYNC_CAP_MS).toBe(BACKGROUND_BUDGET.shellMs);
    expect(DEFAULT_BACKGROUND_AFTER_MS).toBe(BACKGROUND_BUDGET.shellMs);
  });

  test('no clock file assigns a numeric detach threshold of its own', () => {
    const own = /\b(?:const|let)\s+\w*(?:SYNC_CAP|BACKGROUND_AFTER|DETACH)\w*\s*(?::[^=]+)?=\s*[\d(]/u;
    for (const file of CLOCK_FILES) {
      const lines = read(file).split('\n').filter((line) => own.test(line));
      expect({ file, lines }).toEqual({ file, lines: [] });
    }
  });

  test('a malformed policy is refused, not defaulted', () => {
    expect(() => parseBackgroundBudget({ budget_ms: { default: 0, shell: 1 } })).toThrow('budget_ms.default');
    expect(() => parseBackgroundBudget({ budget_ms: { default: 1 } })).toThrow('budget_ms.shell');
    expect(() => parseBackgroundBudget(undefined)).toThrow();
  });

  test('legacy fallback ledger: each row names a live symbol and has not expired', () => {
    const today = new Date().toISOString().slice(0, 10);
    expect(BACKGROUND_BUDGET.legacyFallbacks).not.toEqual([]);
    for (const row of BACKGROUND_BUDGET.legacyFallbacks) {
      expect(row.expires).toMatch(/^\d{4}-\d{2}-\d{2}$/u);
      expect(row.reason.trim()).not.toBe('');
      expect(existsSync(join(ROOT, row.path))).toBe(true);
      // Stale: the symbol is gone → delete the row.
      expect({ row: row.path, symbol: read(row.path).includes(row.symbol) }).toEqual({ row: row.path, symbol: true });
      // Expired: delete the legacy path, or renew the row with a new reason.
      expect({ row: `${row.path}#${row.symbol}`, expired: row.expires < today }).toEqual({ row: `${row.path}#${row.symbol}`, expired: false });
    }
  });

  test('§2-9: the Next TUI chat child RunShell goes through the capsule', () => {
    const src = read('src/repl/index.ts');
    const at = src.indexOf("dispatchByName.set('RunShell'");
    expect(at).toBeGreaterThan(-1);
    const body = src.slice(at, src.indexOf('dispatchByName.set(', at + 1));
    expect(body).toContain('runShellMod.dispatchRunShellCapsule(');
    expect(body).not.toContain('runShellMod.dispatchRunShell(');
  });
});
