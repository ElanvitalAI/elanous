import { mkdirSync, readFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { pregateKpiRow, submit, type DispatchReport } from '../../../kit/gate-desk/index.js';
import { deskRoot, liveDeskStore, loadJobKinds, type ScaleTickReport } from '../../../kit/gate-desk/live.js';
import { gateDeskScaleWith } from '../../../loop-agent/v3/kind-runners.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

export async function replay(root: string, tscSlots: number, cap: number | null = null) {
  mkdirSync(root, { recursive: true });
  const previous = process.env.ELANOUS_STATE_DIR;
  const oldLedger = process.env.RESOURCE_FACTS_LEDGER;
  try {
    process.env.ELANOUS_STATE_DIR = root;
    const ledgerPath = process.env.RESOURCE_FACTS_LEDGER = resourceLedgerPath(root);
    const nowMs = Date.UTC(2026, 11, 20);
    const host = 'desk-sim';
    writeHost({ op: 'add', host, health: 'ready', by: 'GUARDIAN', reason: 'isolated desk room' }, { ledgerPath, now: new Date(nowMs) });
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
        room: lane => lane === 'pregate' ? [{ host, free: 21, slotCap: 25, tscSlots }] : [],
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
  title: 'The desk tick dispatches ten queued pregates with 21 free slots and four running',
  async run(ctx) {
    const full = await replay(join(ctx.universeRoot, 'full'), 21);
    const partial = await replay(join(ctx.universeRoot, 'partial'), 3);
    ctx.recorder.event('desk.pregate-dispatch', { full, partial });
    if (full.lane?.queued !== 10 || full.lane.room !== 21 || full.lane.running !== 4 ||
        new Set(full.launched).size !== 10 || full.running !== 14 || full.queued.length ||
        partial.launched.length !== 3 || partial.queued.length !== 7 ||
        partial.waiting.map(w => w.key).sort().join() !== partial.queued.join() ||
        partial.waiting.some(w => w.why !== 'no tsc slots'))
      return { ok: false, reason: 'desk dispatch or hold mismatch', diff: JSON.stringify({ full, partial }) };
    return { ok: true };
  },
}];
