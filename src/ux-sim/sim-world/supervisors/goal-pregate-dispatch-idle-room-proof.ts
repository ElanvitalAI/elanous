import { mkdirSync, readFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { pregateKpiRow, submit, type DispatchReport } from '../../../kit/gate-desk/index.js';
import { deskRoot, liveDeskStore, loadJobKinds, type liveSameHeadGreen, type ScaleTickReport } from '../../../kit/gate-desk/live.js';
import { gateDeskScaleWith } from '../../../loop-agent/v3/kind-runners.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import { recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

export async function replay(root: string, tscSlots: number, cap: number | null = null, hooks: { onRoom?(): void; sameHead?: typeof liveSameHeadGreen } = {}) {
  mkdirSync(root, { recursive: true });
  const previous = process.env.ELANOUS_STATE_DIR;
  const oldLedger = process.env.RESOURCE_FACTS_LEDGER;
  try {
    process.env.ELANOUS_STATE_DIR = root;
    const ledgerPath = process.env.RESOURCE_FACTS_LEDGER = resourceLedgerPath(root);
    const nowMs = Date.UTC(2026, 11, 20);
    const host = 'desk-sim';
    const registered = writeHost({ op: 'add', host, health: 'ready', by: 'GUARDIAN', reason: 'isolated desk room' }, { ledgerPath, now: new Date(nowMs) });
    // #48868: live placement consumes measured readiness and capacity, not registry health alone.
    const at = new Date(nowMs).toISOString();
    const readiness = { verdict: 'ready' as const, at, failed: [], repoLagH: 0, probeHealthRevision: registered.after?.registryHealthRevision,
      passed: ['base', 'gate_role', 'gate_runtime', 'gate_mirror', 'pty_spawn', 'data_disk'] };
    recordWorldEvents([{ event: 'world-actor', at, by: 'GUARDIAN', actor: {
      id: `host:${host}`, kind: 'host', mode: 'owner', registered: true, host,
      meta: { tags: ['role:gate'], registryHealth: 'ready', health: 'healthy',
        // Synthetic roomy host: admission does not bind the injected lane and TSC budgets.
        ncpu: 64, load1: 0, loadAt: at, memAvailGb: 256, readiness, capability: healMeasurements(readiness, null) },
    } }], ledgerPath);
    const store = liveDeskStore(root);
    const kinds = loadJobKinds();
    for (let i = 1; i <= 14; i++) {
      const { job } = submit(store, kinds, { kind: 'pregate-light', by: 'OP',
        params: { pr: String(i), head: i.toString(16).padStart(40, 'a') } }, nowMs - 100 + i);
      if (i <= 4) store.write({ ...job, status: 'running', host, startedAt: job.queuedAt, runner: { host: hostname(), pid: process.pid } });
    }
    const launched: string[] = [];
    const tick = gateDeskScaleWith({
      mailbox: () => ({}), pregateKpi: () => pregateKpiRow([], [], nowMs),
      boundary: {
        room: lane => { hooks.onRoom?.(); return lane === 'pregate' ? [{ host, free: 21, slotCap: 25, tscSlots }] : []; },
        ...(hooks.sameHead ? { sameHead: hooks.sameHead } : {}),
        laneCap: () => cap,
        launch: job => { launched.push(job.key); return process.pid; },
      },
    });
    const { summary } = await tick({ stateRoot: root, nowMs });
    const lane = (summary as ScaleTickReport).lanes.find(l => l.lane === 'pregate' && l.queued);
    const report: DispatchReport = JSON.parse(readFileSync(join(deskRoot(root), 'last-dispatch.json'), 'utf8'));
    const queued = store.list().filter(j => j.status === 'queued').map(j => j.key).sort();
    return { lane, launched, queued, running: report.running, waiting: report.waiting ?? [] };
  } finally {
    if (oldLedger === undefined) delete process.env.RESOURCE_FACTS_LEDGER;
    else process.env.RESOURCE_FACTS_LEDGER = oldLedger;
    if (previous === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = previous;
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-PREGATE-DISPATCH-IDLE-ROOM-PROOF',
  title: 'The desk tick dispatches queued pregates within host admission and TSC budgets',
  async run(ctx) {
    const full = await replay(join(ctx.universeRoot, 'full'), 21);
    const partial = await replay(join(ctx.universeRoot, 'partial'), 3);
    ctx.recorder.event('desk.pregate-dispatch', { full, partial });
    // #50292 bounds starts per host per tick even when the lane has more room.
    const admission = loadJobKinds().desk.admission!.newPerTick;
    const fullStarts = Math.min(10, admission);
    const partialStarts = Math.min(3, admission);
    if (full.lane?.queued !== 10 || full.lane.room !== 21 || full.lane.running !== 4 ||
        new Set(full.launched).size !== fullStarts || full.running !== 4 + fullStarts || full.queued.length !== 10 - fullStarts ||
        full.waiting.map(w => w.key).sort().join() !== full.queued.join() ||
        full.waiting.some(w => w.why !== 'launch tick budget') ||
        partial.launched.length !== partialStarts || partial.queued.length !== 10 - partialStarts ||
        partial.waiting.map(w => w.key).sort().join() !== partial.queued.join() ||
        partial.waiting.some(w => w.why !== (admission < 3 ? 'launch tick budget' : 'desk-sim: no tsc slots'))) // the desk names the server that refused
      return { ok: false, reason: 'desk dispatch or hold mismatch', diff: JSON.stringify({ full, partial }) };
    return { ok: true };
  },
}];
