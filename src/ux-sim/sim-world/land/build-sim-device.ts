import { mkdtempSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { dispatchOnce, fileDeskStore, finish, parseJobKinds, submit } from '../../../kit/gate-desk/index.js';
import type { SimWorldScenario } from '../types.js';
import { judgeCellInput, type ChecklistItem } from '../../../release-loop/checklist.js';

const kinds = parseJobKinds(readFileSync(resolve(import.meta.dir, '../../../../graphs/policies/job-kinds.yaml'), 'utf8'));
const host = 'shared-gate';
const start = 1_700_000_000_000;

const sharedHostFixture: SimWorldScenario['run'] = async (ctx) => {
    const store = fileDeskStore(mkdtempSync(join(ctx.universeRoot, 'shared-gate-')));
    for (let pr = 1; pr <= 3; pr++) {
      submit(store, kinds, { kind: 'pregate-light', by: 'SIM', params: { pr: String(pr), head: 'a'.repeat(40) } }, start);
      submit(store, kinds, { kind: 'pr-facts', by: 'SIM', params: { pr: String(pr + 10), head: 'b'.repeat(40), old: 'none', policy: 'sim' } }, start);
    }
    // Both lanes see the same physical gate-remote pool, not two independent 2-slot pools.
    const tick = (nowMs: number) => dispatchOnce(store, kinds, {
      nowMs, runnerHost: 'sim-runner', alive: () => true, kill: () => {}, launch: () => 1,
      room: () => [{ host, free: 2, slotCap: 2 }], registryHosts: () => new Set([host]),
    });
    const first = tick(start + 1);
    const full = tick(start + 2);
    const running = store.list().filter((job) => job.status === 'running');
    const queued = store.list().filter((job) => job.status === 'queued');
    if (running[0]) finish(store, running[0].key, running[0].attempt, { rc: 0 }, start + 3);
    const refilled = tick(start + 4);
    const actual = {
      first: first.launched.map(({ kind, host: placed }) => ({ kind, host: placed })),
      full: full.launched.length,
      running: running.length,
      queued: queued.length,
      refilled: refilled.launched.length,
      finalRunning: store.list().filter((job) => job.status === 'running').length,
    };
    ctx.recorder.event('gate.desk.shared-host', actual);
    const ok = actual.first.length === 2 && new Set(actual.first.map((job) => job.kind)).size === 2
      && actual.first.every((job) => job.host === host) && actual.full === 0
      && actual.running === 2 && actual.queued === 4 && actual.refilled === 1 && actual.finalRunning === 2;
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify(actual) };
};

const incompleteRows: SimWorldScenario['run'] = async () => {
  const proof = { kind: 'sim', ref: 'land/AUTO-CELL-WRITES-ITS-ROWS', status: 'new' } as const;
  const cell = { id: 'EXAMPLE', title: 'Example', status: 'yellow', updatedAt: '', updatedBy: 'sim', contract: {
    contract: 'goal-contract@1', core: [{ id: 'C1', claim: 'Example works', security4: 'none', proof }], edges: [],
  } } as ChecklistItem;
  const missingEdge = judgeCellInput(cell).noRows;
  const edge = { id: 'E1', case: 'Example fails safely', expect: 'pinned', proof } as const;
  const missingEvent = judgeCellInput({ ...cell, contract: { ...cell.contract!, edges: [edge] } }).noRows;
  const complete = judgeCellInput({ ...cell, contract: { ...cell.contract!, edges: [edge], universe: [{ id: 'U1', universe: 'test', event: 'Example runs', proof }] } }).noRows;
  return missingEdge === true && missingEvent === true && complete === undefined
    ? { ok: true } : { ok: false, diff: `incomplete rows: ${JSON.stringify({ missingEdge, missingEvent, complete })}` };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'BUILD-SIM-DEVICE', title: 'One physical gate host shared by pregate and PR facts', run: sharedHostFixture },
  { id: 'AUTO-CELL-INCOMPLETE-ROWS', title: 'Incomplete completion rows wait at the judge', run: incompleteRows },
  { id: 'GATE-DESK-DISPATCH-ZERO', title: 'E1: both lanes share the two physical slots and refill after completion', run: sharedHostFixture },
];
