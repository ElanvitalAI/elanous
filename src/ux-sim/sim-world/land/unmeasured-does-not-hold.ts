// UNMEASURED-DOES-NOT-HOLD — 12-22/23, 24 h of the landing train: the types shard found 4 red cars, gave no result 117 times and had no
// host 107 times, and each of those sent a whole train back. A check that says nothing is not a red.
// Real: runLandTrain (compose, freshness, check, land), the shipped policy. Replaced: git, the hosts, the merge.
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { runLandTrain, type CheckResult, type TrainPorts } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy, type Car, type LandTrainPolicy } from '../../../land-graph/train/plan.js';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { loadLandTrainPolicyFile, trainPolicyReader } from '../../../land-graph/train/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const NO_HOST: CheckResult = { verdict: 'unmeasured', detail: 'tsc: no capable host', signature: 'tsc:no-capable-host' };
const GREEN: CheckResult = { verdict: 'green', detail: 'ok' };
const RED: CheckResult = { verdict: 'red', detail: 'tsc red', signature: JSON.stringify([['tsc', 1, ['TSC_ERR src/own/2.ts(1,1): error TS2322: x']]]), failingFiles: ['src/own/2.ts'] };
const TIMEOUT = { verdict: 'unmeasured' as const, detail: 'pre-tsc@h rc=124' };

const MAIN_TYPES: CheckResult = { verdict: 'red', detail: 'tsc red', signature: JSON.stringify([['tsc', 1, ['TSC_ERR src/api.ts(3,1): error TS2322: broken on main']]]) };
const MAIN_RATCHET: CheckResult = { verdict: 'red', detail: 'ratchet red', signature: JSON.stringify([['ratchet', 1, ['RATCHET_TEST one']]]) };

const list = (...all: CheckResult[]) => { let n = 0; return () => all[Math.min(n++, all.length - 1)]!; };
const once = (first: CheckResult, then: CheckResult) => { let n = 0; return () => n++ ? then : first; };
interface World { onMain?: CheckResult; prs?: number; check?: (cars: readonly number[], excluded: ReadonlySet<string>) => CheckResult; behind?: number; pretsc?: () => typeof TIMEOUT; off?: boolean; stop?: boolean; again?: boolean; moves?: boolean }
export async function train(w: World, root: string) {
  const file = loadLandTrainPolicyFile(), policy: LandTrainPolicy = parseLandTrainPolicy(file), shipped = policy.check.unmeasuredLands === true;
  if (w.off) policy.check.unmeasuredLands = false;
  let receipt = '';
  const receipts: { pr: number; unmeasured?: string }[] = [];
  const checks: { excluded: string[]; landed: number[] }[] = [];
  let now = Date.UTC(2026, 11, 22, 22, 9), main = 0, asked = 0; const rows: Record<string, unknown>[] = [], landed: number[] = [], stop = new AbortController();
  const cars: Car[] = Array.from({ length: w.prs ?? 3 }, (_, i) => ({ pr: i + 1, head: `h${i + 1}`, files: [`src/own/${i + 1}.ts`], changedLines: 9, priorRefusals: 0, receipt: 'GREEN' }));
  const ports: TrainPorts = {
    now: () => now, async main() { return `m${main}`; },
    async build(base, merged) { return { commit: `${base}+${merged.map(c => c.pr).join('+')}`, merged: [...merged], conflicts: [] }; },
    async check(_c, _m, on, opts) { asked++; checks.push({ excluded: [...opts.excluded ?? []], landed: [...landed] }); now += 1000; if (w.stop) stop.abort(); return on.length ? (w.check ?? (() => NO_HOST))(on.map(c => c.pr), opts.excluded ?? new Set()) : w.onMain ?? GREEN; },
    async land(car, on) { main++; receipt = on.unmeasured ?? ''; receipts.push({ pr: car.pr, unmeasured: on.unmeasured }); landed.push(car.pr); return { landed: true, detail: 'landed', mergeSha: `s${main}` }; },
    ledger: e => { rows.push(e); }, predictor: () => ({ cars: {}, paths: {} }),
    ...(w.moves ? { async verifyReceipt(car: Car) { return { reviewRequired: false, head: asked ? `${car.head}-new` : car.head }; } } : {}),
    ...(w.behind ? { freshness: { async inspect() { return { base: 'b', behind: w.behind!, ageH: 1, conflict: false }; }, async pretsc() { return w.pretsc!(); }, divert() {} } } : {}),
  };
  const r = await runLandTrain(cars, ports, policy, { root: mkdtempSync(join(root, 'train-')), signal: stop.signal });
  const first = landed.slice().sort().join();
  if (w.again) await runLandTrain(cars.filter(c => !landed.includes(c.pr) && !r.culprits.some(x => x.pr === c.pr)), ports, policy, { root: mkdtempSync(join(root, 'train-')), signal: stop.signal });
  const lands = rows.filter(e => e.event === 'train.unmeasured-lands');
  return { rows, receipts, checks, shipped, first, status: r.status, resultLanded: r.landed.map(c => c.pr).sort().join(), culprits: r.culprits.map(c => c.pr).join(), receipt, asked, mainTypes: rows.some(e => e.event === 'train.main-types-red'), landed: landed.sort().join(), back: [...new Set([...r.sentBack, ...r.culprits].map(s => s.pr))].sort().join(), named: [...new Set(lands.flatMap(e => e.cars as number[]))].sort().join(), what: [...new Set(lands.map(e => e.what))].join() };
}
type Ran = Awaited<ReturnType<typeof train>>;
const CASES: Record<string, { world: World; ok: (r: Ran) => boolean }> = {
  // no host for the check: all three land, and the row names them
  'NO-HOST': { world: {}, ok: r => r.landed === '1,2,3' && r.back === '' && r.named === '1,2,3' && r.what === 'check' && r.asked === 2 && r.receipt === NO_HOST.detail },
  // edge: the second host answers: nothing lands unmeasured, and a red there is a red
  'SECOND-HOST-GREEN': { world: { check: once(NO_HOST, GREEN) }, ok: r => r.landed === '1,2,3' && r.named === '' && r.receipt === '' },
  'SECOND-HOST-RED': { world: { prs: 1, check: once(NO_HOST, RED) }, ok: r => r.landed === '' && r.named === '' },
  // main itself has a type error: the check of every car shows it, and all three land
  'MAIN-TYPES-RED': { world: { onMain: MAIN_TYPES, check: () => MAIN_TYPES }, ok: r => r.landed === '1,2,3' && r.back === '' && r.mainTypes },
  // edge: main has a type error and car 2 has one of its own: only car 2 goes back
  'MAIN-TYPES-RED-AND-OWN': { world: { onMain: MAIN_TYPES, check: on => on.includes(2) ? RED : MAIN_TYPES }, ok: r => r.landed === '1,3' && r.back === '2' },
  // edge: a failing test on main is not a type error and still holds the train
  'MAIN-TEST-RED': { world: { onMain: MAIN_RATCHET, check: () => MAIN_RATCHET }, ok: r => r.landed === '' && !r.mainTypes },
  // edge: the head changed after the check, and the first host has no result for the new one: the second host's red is heard
  'LAST-LOOK-RED': { world: { prs: 1, moves: true, check: list(GREEN, NO_HOST, RED) }, ok: r => r.asked >= 3 && r.landed === '' && r.named === '' },
  // edge: a red among them goes back alone
  'RED-GOES-BACK-ALONE': { world: { check: on => on.includes(2) ? RED : GREEN }, ok: r => r.landed === '1,3' && r.back === '2' },
  // edge: after a red of the three, a missing result for a part of them clears nobody in this train; the next train takes them
  'RED-THEN-UNMEASURED': { world: { again: true, check: on => on.includes(2) ? RED : NO_HOST }, ok: r => r.first === '' && r.culprits === '2' && r.landed === '1,3' },
  // edge: the check of a car far behind main timed out
  'PRE-CHECK-TIMEOUT': { world: { behind: 500, pretsc: () => TIMEOUT, check: () => GREEN }, ok: r => r.landed === '1,2,3' && r.what === 'pre-tsc' && r.named === '1,2,3' && r.receipt === 'pre-tsc: timeout' },
  // edge: a check that is still running is waited for, not passed over
  'STILL-RUNNING': { world: { prs: 1, check: () => ({ verdict: 'unmeasured', detail: 'job queued', waiting: { 1: 'job' } }) }, ok: r => r.landed === '' && r.back === '1' && r.named === '' },
  // edge: the train was told to stop during the check
  'STOPPED': { world: { stop: true }, ok: r => r.landed === '' && r.named === '' },
  // edge: the operator put the old hold back
  'SWITCHED-OFF': { world: { off: true }, ok: r => r.landed === '' && r.back === '1,2,3' && r.named === '' },
};
export const CASE_NAMES = [...Object.keys(CASES), 'LEDGER-SWITCH'];
/** The switch as the running train reads it: an operator writes the ledger value, and the next read has it. The rest of the file stays. */
async function ledgerSwitch(root: string): Promise<string | null> {
  const stateRoot = mkdtempSync(join(root, 'switch-')), read = trainPolicyReader(stateRoot), before = read().check;
  const wrote = await setOpsValue({ key: 'land-train-check.yaml#check.unmeasured_lands', value: 'false', by: 'OP', why: 'sim' } as never, { stateRoot } as never);
  const after = read().check, boot = parseLandTrainPolicy(loadLandTrainPolicyFile(undefined, stateRoot)).check;
  return wrote.ok && before.unmeasuredLands && !after.unmeasuredLands && !boot.unmeasuredLands && JSON.stringify({ ...before, unmeasuredLands: false }) === JSON.stringify(after) ? null : JSON.stringify({ wrote, before, after });
}
export async function redOf(name: string, root: string): Promise<string | null> {
  if (name === 'LEDGER-SWITCH') return ledgerSwitch(root);
  const r = await train(CASES[name]!.world, root); return r.shipped && CASES[name]!.ok(r) ? null : JSON.stringify(r);
}
export const simWorldScenarios: readonly SimWorldScenario[] = CASE_NAMES.map(name => ({
  id: `UNMEASURED-DOES-NOT-HOLD-${name}`, title: `A check without a result does not hold the train: ${name}`,
  async run(ctx) { const red = await redOf(name, ctx.universeRoot); return red ? simWorldFailure(red) : { ok: true }; },
}));
