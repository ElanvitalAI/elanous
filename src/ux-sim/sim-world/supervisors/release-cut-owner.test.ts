// RELEASE-CUT-TRIGGER-OWNER-E4 — E4 sim/test-universe verification for RELEASE-CUT-OWNER (seeds 1-5 x legacy/graph)
// plus required E4 receipt verification failure paths: same-head green pass, receipt read failure, HEAD mismatch, and
// focused test non-zero exit failure.
import { afterEach, beforeAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './release-cut-owner.js';

let assessGreenTriageReadiness: typeof import('../../../release-loop/green-triage.js').assessGreenTriageReadiness;
let isVerifiedSignable: typeof import('../../../release-loop/green-triage.js').isVerifiedSignable;

beforeAll(async () => {
  const mod = await import('../../../release-loop/green-triage.js');
  assessGreenTriageReadiness = mod.assessGreenTriageReadiness;
  isVerifiedSignable = mod.isVerifiedSignable;
});

const tempDirs: string[] = [];
const tempUniverse = (label: string): string => {
  const dir = mkdtempSync(join(tmpdir(), `release-cut-owner-e4-${label}-`));
  tempDirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('RELEASE-CUT-OWNER scene id is literal and registered green in baseline', () => {
  expect(simWorldScenarios.map(s => s.id)).toEqual(['RELEASE-CUT-OWNER']);
  const table = readSimWorldExpectTable(join(import.meta.dir, '../../worlds/sim-world-expect.json'));
  expect(table.entries['supervisors/RELEASE-CUT-OWNER']?.expect).toBe('green');
});

for (const seed of [1, 2, 3, 4, 5]) {
  test(`RELEASE-CUT-OWNER · seed ${seed} × legacy/graph green with replay equality`, async () => {
    const evs: Record<string, unknown[]> = { legacy: [], graph: [] };
    for (const engine of ['legacy', 'graph'] as const) {
      const universeRoot = tempUniverse(`s${seed}-${engine}`);
      const ctx = {
        world: 'supervisors',
        scenarioId: 'RELEASE-CUT-OWNER',
        seed,
        engine,
        universeRoot,
        recorder: { event: (k: string, d: unknown) => { evs[engine]!.push({ k, d }); } },
        random: seeded(seed),
        device: () => { throw new Error('no device'); },
      } as unknown as SimWorldScenarioContext;
      const outcome = await simWorldScenarios[0]!.run(ctx);
      expect(outcome).toEqual({ ok: true });
    }
    expect(evs.graph).toEqual(evs.legacy);
  }, 30_000); // 출처: 내부 문서 `CONDUCTOR` — seed별 양 엔진(legacy/graph) 실 git release-cut 시뮬 상한
}

test('RELEASE-CUT-TRIGGER-OWNER-E4 receipt verification: same-head pass vs read-error, head-mismatch, and focused nonzero failure', () => {
  const head = '68009d4c5b0ac4b93bfac6405684264f836cfbda';
  const receiptPath = 'PREGATE-GREEN/40915-68009d4c5b0a-sim-host-a/receipt.json';

  // 1) Normal: exact same-head receipt + focused exit 0 -> verified-pass (PASS)
  const normal = assessGreenTriageReadiness({
    evidence: `pr:40915 HEAD ${head} focused exit=0`,
    receiptPath,
    probe: {
      state: 'parsed',
      expectedHead: head,
      receiptHead: head,
      grade: 'L2',
      focusedCount: 4,
      focusedExit: 0,
    },
  });
  expect(normal.readiness).toBe('verified-pass');
  expect(isVerifiedSignable(normal.readiness)).toBe(true);

  // 2) Failure path: receipt read failure injected -> unverified (NOT PASS, explicit reason line)
  const readFailure = assessGreenTriageReadiness({
    evidence: `pr:40915 HEAD ${head}`,
    receiptPath,
    probe: {
      state: 'read-error',
      expectedHead: head,
      error: 'ENOENT: injected receipt read failure',
    },
  });
  expect(readFailure.readiness).toBe('unverified');
  expect(isVerifiedSignable(readFailure.readiness)).toBe(false);
  expect(readFailure.detail).toContain('receipt read error');

  // 3) Failure path: HEAD mismatch injected -> head-mismatch (NOT PASS, explicit reason line)
  const headMismatch = assessGreenTriageReadiness({
    evidence: `pr:40915 HEAD ${head}`,
    receiptPath,
    probe: {
      state: 'parsed',
      expectedHead: head,
      receiptHead: '0000000000000000000000000000000000000000',
      grade: 'L2',
      focusedCount: 4,
      focusedExit: 0,
    },
  });
  expect(headMismatch.readiness).toBe('head-mismatch');
  expect(isVerifiedSignable(headMismatch.readiness)).toBe(false);
  expect(headMismatch.detail).toContain('!==');

  // 4) Failure path: focused test failure (non-zero exit 1) injected -> independent-fail (NOT PASS)
  const focusedFail = assessGreenTriageReadiness({
    evidence: `pr:40915 HEAD ${head}`,
    receiptPath,
    probe: {
      state: 'parsed',
      expectedHead: head,
      receiptHead: head,
      grade: 'L2',
      focusedCount: 4,
      focusedExit: 1,
    },
  });
  expect(focusedFail.readiness).toBe('independent-fail');
  expect(isVerifiedSignable(focusedFail.readiness)).toBe(false);
  expect(focusedFail.detail).toContain('focused exit 1');
});
