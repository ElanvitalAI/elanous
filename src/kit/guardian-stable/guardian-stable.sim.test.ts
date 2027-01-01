// GUARDIAN-STABLE (0.4.2 P0) — E4 dual-engine (legacy · graph) × 5-seed (1–5) verification suite:
// Verifies 24h KPI 7 rows measured (0 unknown), CODE-BODY-TO-KIND 7/7 shared kinds, execution permission verdicts,
// all 6 resource faults (host · disk · network · credential-expiry · quota · cost → each 1 repair or ✋),
// all 4 mandatory failure paths (read-fail · write-fail · concurrent · restart), and persisted RUN_RECEIPT JSON.
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetGuardianDef } from '../../guardian-agent/def.js';
import {
  GUARDIAN_SEVEN_SUBS,
  GUARDIAN_SIX_FAULTS,
  runGuardianFailurePaths,
  runGuardianSixFaults,
  runGuardianStable24h,
  type GuardianSimEngine,
} from './index.js';

const roots: string[] = [];
function scratch(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
  resetGuardianDef();
});

const ENGINES: readonly GuardianSimEngine[] = ['legacy', 'graph'];
const SEEDS: readonly number[] = [1, 2, 3, 4, 5];

describe('GUARDIAN-STABLE — E4 dual-engine (legacy · graph) × 5 seeds', () => {
  test('24h virtual clock measures all 7 KPI rows (0 unknown), verifies 7/7 CODE-BODY-TO-KIND shared kinds, and enforces permissions across 2 engines × 5 seeds', () => {
    for (const engine of ENGINES) {
      for (const seed of SEEDS) {
        const root = scratch(`grd-24h-${engine}-s${seed}-`);
        const receiptPath = join(root, 'run-receipt-24h.json');
        const receipt = runGuardianStable24h({ root, seed, engine, receiptPath });
        expect(receipt.ok, `${engine}:${seed}`).toBe(true);
        expect(receipt.hours).toBe(24);
        expect(receipt.kpiMeasuredCount).toBe(7);
        expect(receipt.kpiUnknownCount).toBe(0);
        expect(receipt.kpiRows.map((k) => k.agent)).toEqual([...GUARDIAN_SEVEN_SUBS]);
        expect(receipt.kindConversion.ok).toBe(true);
        expect(receipt.kindConversion.sharedCount).toBe(7);
        expect(receipt.kindConversion.total).toBe(7);
        expect(existsSync(receiptPath)).toBe(true);
        const persisted = JSON.parse(readFileSync(receiptPath, 'utf8')) as { kpiMeasuredCount: number; kpiUnknownCount: number; ok: boolean };
        expect(persisted).toMatchObject({ kpiMeasuredCount: 7, kpiUnknownCount: 0, ok: true });
      }
    }
  }, 60_000);

  test('all 6 resource faults (host · disk · network · credential-expiry · quota · cost) yield 1 repair or ✋ with 0 auto paid-VM launches across 2 engines × 5 seeds', () => {
    for (const engine of ENGINES) {
      for (const seed of SEEDS) {
        const root = scratch(`grd-6f-${engine}-s${seed}-`);
        const receiptPath = join(root, 'run-receipt-6faults.json');
        const receipt = runGuardianSixFaults({ root, seed, engine, receiptPath });
        expect(receipt.allHandled, `${engine}:${seed} ${JSON.stringify(receipt.faults)}`).toBe(true);
        expect(receipt.autoPaidVmLaunched).toBe(0);
        expect(receipt.faults.map((f) => f.fault)).toEqual([...GUARDIAN_SIX_FAULTS]);
        for (const f of receipt.faults) {
          expect(f.repaired + f.escalated, `${engine}:${seed}:${f.fault}`).not.toBe(0);
          expect(f.outcome, `${engine}:${seed}:${f.fault}`).not.toBe('unhandled');
        }
        const costFault = receipt.faults.find((f) => f.fault === 'cost')!;
        expect(costFault.outcome).toBe('hand-raised');
        expect(costFault.permission.allowed).toBe(false);
        expect(costFault.permission.verdict).toBe('escalate-hand-raise');
        expect(existsSync(receiptPath)).toBe(true);
      }
    }
  }, 60_000);

  test('all 4 mandatory failure paths (read-fail · write-fail · concurrent · restart) and empty/large edges pass across 2 engines × 5 seeds', () => {
    for (const engine of ENGINES) {
      for (const seed of SEEDS) {
        const root = scratch(`grd-fp-${engine}-s${seed}-`);
        const receiptPath = join(root, 'run-receipt-failpaths.json');
        const receipt = runGuardianFailurePaths({ root, seed, engine, receiptPath });
        expect(receipt.ok, `${engine}:${seed} ${JSON.stringify(receipt)}`).toBe(true);
        expect(receipt.readFail.ok).toBe(true);
        expect(receipt.writeFail.ok).toBe(true);
        expect(receipt.writeFail.writeFailed).toBe(true);
        expect(receipt.writeFail.persisted).toBe(false);
        expect(receipt.concurrent.ok).toBe(true);
        expect(receipt.concurrent.faultsRecorded).toEqual([
          'host:routed-away',
          'disk:reaped',
          'credential-expiry:refreshed',
          'network:detected',
        ]);
        expect(receipt.restart.ok).toBe(true);
        expect(receipt.restart.preKpiMeasured).toBe(7);
        expect(receipt.restart.postKpiMeasured).toBe(7);
        expect(receipt.edges).toEqual({ emptyOk: true, largeOk: true, largeReaped: 4 });
        expect(existsSync(receiptPath)).toBe(true);
      }
    }
  }, 60_000);

  test('three cut pulses for the cost fault leave exactly one hand-raised request per independent run', () => {
    for (const engine of ENGINES) {
      const receipt = runGuardianSixFaults({ root: scratch(`grd-cost-cut-${engine}-`), seed: 1, engine });
      const costFault = receipt.faults.find((f) => f.fault === 'cost');
      expect(costFault).toBeDefined();
      expect(costFault?.repaired).toBe(0);
      expect(costFault?.escalated).toBe(1);
      expect(costFault?.outcome).toBe('hand-raised');
      expect(receipt.autoPaidVmLaunched).toBe(0);
    }
  }, 60_000);
});
