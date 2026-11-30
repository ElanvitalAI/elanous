import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadOpsPolicyPack, OPS_POLICY_DEFAULT_PATH } from '../../src/definitions/ops-policy.js';
import { loadDefinition } from '../../src/definitions/loader.js';
import { readMailRoutePolicy } from '../../src/kit/mail-route/policy.js';
import { effectivePolicy } from '../../src/allocation/policy.js';

describe('ops policy isolated V1', () => {
  test('YAML controls both consumers and validation rejects invalid values', () => {
    const home = mkdtempSync(join(tmpdir(), 'ops-policy-sim-'));
    const path = join(home, 'ops.yaml');
    const src = readFileSync(OPS_POLICY_DEFAULT_PATH, 'utf8');
    writeFileSync(path, src.replace('windowMinutes: 30', 'windowMinutes: 17').replace('codex: {windowCapPct: 95', 'codex: {windowCapPct: 62'));
    const old = process.env.ELANOUS_OPS_POLICY_PACK; process.env.ELANOUS_OPS_POLICY_PACK = path;
    try {
      expect(loadDefinition(path).errors).toEqual([]);

      expect(readMailRoutePolicy(join(home, 'missing.json')).windowMs).toBe(17 * 60_000);
      expect(effectivePolicy([]).providers.codex.windowCapPct).toBe(62);
      const override = join(home, 'route.json');
      writeFileSync(override, JSON.stringify({ foldedWindowMinutes: 3 }));
      expect(readMailRoutePolicy(override)).toEqual({ windowMs: 17 * 60_000, foldedWindowMs: 3 * 60_000 });
      const policyEvent = { event: 'alloc-budget-policy', by: 'OP', at: 'today', policy: { providers: { codex: { windowCapPct: 41 } } } };
      expect(effectivePolicy([policyEvent]).providers.codex.windowCapPct).toBe(41);
      writeFileSync(path, src.replace('windowMinutes: 30', 'windowMinutes: -1'));
      expect(() => loadOpsPolicyPack(path)).toThrow();
      expect(loadDefinition(path).errors).not.toEqual([]);
    } finally { if (old === undefined) delete process.env.ELANOUS_OPS_POLICY_PACK; else process.env.ELANOUS_OPS_POLICY_PACK = old; }
  });

  test('MSG-LEDGER-LOCK-CONTENTION: the pack carries the ledger lock knobs and rejects a bad one', () => {
    expect(loadOpsPolicyPack(OPS_POLICY_DEFAULT_PATH).msgLedgerLock).toEqual({ walSwitchBusyMs: 2000, writeRetries: 2, retryBaseMs: 50 });
    const home = mkdtempSync(join(tmpdir(), 'ops-policy-ledger-lock-'));
    const path = join(home, 'ops.yaml');
    writeFileSync(path, readFileSync(OPS_POLICY_DEFAULT_PATH, 'utf8').replace('writeRetries: 2', 'writeRetries: -1'));
    expect(() => loadOpsPolicyPack(path)).toThrow();
  });
});
