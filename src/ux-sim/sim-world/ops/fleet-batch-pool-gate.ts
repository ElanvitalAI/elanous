// FLEET-BATCH-POOL-GATE — fleet batch with an agy:* brain caps capsules at fleet-pool accounts.concurrency.agy × pace factor; the rest wait
// Drives the REAL batch runner (runFleetBatch) over a fake capsule fleet, with the payer gate the CLI builds for --brain agy:*
// (batchBrainPayer → fleet-pool accounts.concurrency × pace factor). Expected numbers are literals, never read back from the product.
import { accountGateSlots, batchBrainPayer, runFleetBatch, type BatchAccountGate, type FleetBatchPolicy, type RunFleetBatchInput } from '../../../worker/fleet-batch.js';
import { loadFleetPoolPolicy } from '../../../worker/fleet-pool.js';
import type { SimWorldScenario } from '../types.js';

// a roomy host: RAM/CPU give far more than 12 slots, so only the payer gate can bind
const POLICY: FleetBatchPolicy = { capsuleRssMb: 450, testPeakMb: 3100, osReserveMb: 4096, cpuPerCapsule: 1, pollMs: 1, goalTimeoutMin: 90, refuseLocalOnHq: true };
const HOST = { hostname: 'sim-host', totalRamMb: 512 * 1024, freeRamMb: 512 * 1024, cpus: 64, load1: 0 };

function fakeFleet() {
  let n = 0; let running = 0; let peak = 0;
  const live = new Map<string, number>();
  const fleet: RunFleetBatchInput['fleet'] = {
    async spawn() { const id = `capsule:${++n}`; live.set(id, 3); running += 1; peak = Math.max(peak, running); return { ok: true, workerId: id, driver: 'child-harness', selection: null }; },
    async collect(id) {
      const left = live.get(id)! - 1; live.set(id, left);
      if (left > 0) return { workerId: id, state: 'working', final: false, result: null, tail: null, cleanup: null };
      running -= 1;
      return { workerId: id, state: 'done', final: true, result: { ok: true, summary: 'ok' }, tail: null, cleanup: { salvaged: [], removed: [id], left: [] } };
    },
    async stop() { return { ok: true, detail: 'stopped' }; },
  };
  return { fleet, peak: () => peak, spawned: () => n };
}

async function batch(brain: string, gateOf: (payer: string) => Omit<BatchAccountGate, 'payer'>) {
  const goals = Array.from({ length: 12 }, (_, i) => ({ id: `g${i + 1}`, goal: `goal ${i + 1}`, brain }));
  const payer = batchBrainPayer(brain);
  const accountGate = payer ? { payer, ...gateOf(payer) } : null;
  const f = fakeFleet();
  const lines: string[] = [];
  const r = await runFleetBatch({ goals, kind: 'child-harness', fleet: f.fleet, host: HOST, policy: POLICY, sleep: async () => {}, accountGate, onProgress: (l) => lines.push(l) });
  const waiting = lines.filter((l) => l.startsWith('[waiting]')).map((l) => l.split(' ')[1]);
  return { peak: f.peak(), spawned: f.spawned(), maxConcurrent: r.maxConcurrent, done: r.envelopes.filter((e) => e.state === 'done').length, waiting, lines, envelopes: r.envelopes };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FLEET-BATCH-POOL-GATE',
    title: "fleet batch with an agy:* brain caps capsules at fleet-pool accounts.concurrency.agy × pace factor; the rest wait",
    async run(ctx) {
      const fail = (diff: string) => ({ ok: false, diff, reason: diff });
      // the ledger the CLI reads: graphs/policies/fleet-pool/accounts.yaml accounts.concurrency.agy (AGY-CONCURRENCY-MEASURED · 12-10)
      const agy = loadFleetPoolPolicy().accountConcurrency.agy;
      if (agy !== 48) return fail(`fleet-pool accounts.concurrency.agy = ${agy}, expected 48`);
      if (batchBrainPayer('agy:gemini-3-pro') !== 'agy' || batchBrainPayer('claude:opus') !== null || batchBrainPayer(undefined) !== null)
        return fail('batchBrainPayer: agy:* → agy · others → null');
      if (accountGateSlots({ payer: 'agy', concurrency: 48, factor: 0.5 }) !== 24) return fail('48 × 0.5 must admit 24');

      // C1: concurrency 8 × factor 1 → at most 8 capsules at once; g9..g12 shown waiting; all 12 still run
      const a = await batch('agy:gemini-3-pro', () => ({ concurrency: 8, factor: 1 }));
      ctx.recorder.event('pool-gate', { case: '8x1', peak: a.peak, waiting: a.waiting });
      if (a.peak !== 8 || a.maxConcurrent !== 8) return fail(`8 × 1: peak ${a.peak} / maxConcurrent ${a.maxConcurrent}, expected 8`);
      if (JSON.stringify(a.waiting) !== JSON.stringify(['g9', 'g10', 'g11', 'g12'])) return fail(`8 × 1: waiting ${JSON.stringify(a.waiting)}`);
      if (!a.lines.some((l) => l === '[waiting] g9 · account agy paced (8/8 live · factor 1)')) return fail(`8 × 1: waiting line ${JSON.stringify(a.lines.filter((l) => l.startsWith('[waiting]')))}`);
      if (a.done !== 12 || a.spawned !== 12) return fail(`8 × 1: done ${a.done} spawned ${a.spawned}, expected 12`);

      // C1: pace factor 0.5 (hot) → 4 at once, 8 waiting
      const b = await batch('agy:gemini-3-pro', () => ({ concurrency: 8, factor: 0.5 }));
      ctx.recorder.event('pool-gate', { case: '8x0.5', peak: b.peak, waiting: b.waiting });
      if (b.peak !== 4 || b.waiting.length !== 8 || b.done !== 12) return fail(`8 × 0.5: peak ${b.peak} waiting ${b.waiting.length} done ${b.done}, expected 4 · 8 · 12`);

      // C1: factor 0 (at cap) → no capsule starts; every goal is refused with the account reason
      const c = await batch('agy:gemini-3-pro', () => ({ concurrency: 8, factor: 0 }));
      if (c.spawned !== 0 || !c.envelopes.every((e) => e.state === 'refused' && e.summary === 'account agy paced (0/0 live · factor 0)'))
        return fail(`8 × 0: spawned ${c.spawned} · ${JSON.stringify(c.envelopes.map((e) => [e.state, e.summary])[0])}`);

      // E1: a non-agy brain is not payer-gated — all 12 at once, nothing waiting (as on main)
      const d = await batch('claude:opus', () => ({ concurrency: 8, factor: 1 }));
      ctx.recorder.event('pool-gate', { case: 'claude', peak: d.peak, waiting: d.waiting });
      if (d.peak !== 12 || d.waiting.length !== 0 || d.done !== 12) return fail(`claude: peak ${d.peak} waiting ${d.waiting.length} done ${d.done}, expected 12 · 0 · 12`);

      ctx.recorder.event('simkit.metric', { tasks: 4, completed: 4 });
      return { ok: true };
    },
  },
];
