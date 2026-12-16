// TRAIN-SOLO-TSC-ANY-CODE-ERROR (OP 12-16 · #46892): a one-car train red on the car's own TS7053 (not TS2xxx) goes through the
// green-main probe to culprit at once (the red names a file outside the car: a type ripple) — no classify-red hold, no re-ride of the same head. Compiler-option errors (TS5xxx) do not.
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runLandTrain, TRAIN_CODE_TS_ERROR, type TrainPorts } from './body.js';
import { parseLandTrainPolicy, type Car } from './plan.js';

const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../graphs/policies/land-train.yaml'), 'utf8'));
const zero = Date.UTC(2026, 11, 16, 1, 0);
const FILE = 'apps/desktop/src/atelier-canvas/canvas-seat.ts';
// Source: train.jsonl 12-16 01:08Z #46892 tsc@msb1 detail.
const sigOf = (code: string) => JSON.stringify([['tsc', 1, [`TSC_ERR ${FILE}(111,28): error ${code}: Element implicitly has an 'any' type`]]]);
// The car changes the refusal type (studio-mcp) · the red is in a file it does not touch (train.red-evidence inside 0 · outside 1).
const car: Car = { pr: 46892, head: '0bd17f10c304', files: ['src/kit/studio-mcp/commands/gen3d.ts', 'src/kit/compute-grant/providers.ts'], changedLines: 120, priorRefusals: 0, receipt: 'GREEN' };

async function solo(code: string) {
  let now = zero;
  const ledger: Record<string, unknown>[] = [];
  const ports: TrainPorts = {
    now: () => now,
    async main() { return 'main0'; },
    async build(main, cars) { return { commit: `${main} ⊕ ${cars.map((c) => c.head).join('+')}`, merged: [...cars], conflicts: [] }; },
    async check(_commit, main, cars) {
      now += 1_000;
      // main alone is green · the car on main is red on its own file
      return cars.length ? { verdict: 'red', detail: `tsc red ${code}`, signature: sigOf(code), failingFiles: [FILE] } : { verdict: 'green', detail: `main ${main} green` };
    },
    async land() { return { landed: true, detail: 'landed', mergeSha: 'm1' }; },
    ledger: (e) => ledger.push({ at: new Date(now).toISOString(), ...e }),
    predictor: () => ({ cars: {}, paths: {} }),
    freshness: {
      async inspect() { return { base: 'base', behind: 1, ageH: 1, conflict: false }; },
      async pretsc() { return { verdict: 'green', detail: 'merged green' }; },
      divert: () => {},
    },
  };
  const root = mkdtempSync(join(tmpdir(), 'train-solo-tsc-'));
  try {
    const result = await runLandTrain([car], ports, policy, { root });
    return { result, builds: ledger.filter((e) => e.event === 'train.check').length, holds: ledger.filter((e) => e.event === 'train.hold').length };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test('code diagnostics match · compiler-option errors do not', () => {
  for (const c of ['TS1005', 'TS2322', 'TS2339', 'TS4058', 'TS7053', 'TS7006', 'TS18004', 'TS18046', 'TS18048']) expect(TRAIN_CODE_TS_ERROR.test(`error ${c}:`)).toBe(true);
  for (const c of ['TS5023', 'TS5101', 'TS6053', 'TS6059', 'TS9006', 'TS18002', 'TS18003']) expect(TRAIN_CODE_TS_ERROR.test(`error ${c}:`)).toBe(false);
});

test('solo TS7053 red on a green main → culprit at once (no hold · one build)', async () => {
  const s = await solo('TS7053');
  expect(s.result.culprits.map((c) => c.pr)).toEqual([46892]);
  expect(s.holds).toBe(0);
  expect(s.builds).toBe(1);
  expect(s.result.landed).toEqual([]);
});

test('TS2322 keeps the same route (regression guard)', async () => {
  const s = await solo('TS2322');
  expect(s.result.culprits.map((c) => c.pr)).toEqual([46892]);
  expect(s.holds).toBe(0);
});
