import { runSimWorldPackInProcess } from '../kernel.js';
import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseCapLedger } from '../../../kit/gate-desk/capacity.js';
import { submit } from '../../../kit/gate-desk/index.js';
import { capacityLedgerPath, liveDeskStore, liveScaleTick, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { nodeFacts } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';

const scene = 'supervisors/GOAL-DESK-NEED-IGNORES-QUEUE-PROOF';
async function replay(count: number, age: number, duration: number, active = 0, scaleSlotsMax = 8) {
  const root = mkdtempSync(join(tmpdir(), 'desk-drain-'));
  const ledger = capacityLedgerPath(root);
  const deskRows = () => existsSync(ledger) ? parseCapLedger(readFileSync(ledger, 'utf8')) : [];
  const world = spotWorld(root, { deskRows, pressure: false });
  try {
    const now = world.deps().now.getTime();
    const at = (minutes: number) => now - minutes * 60_000;
    const iso = (minutes: number) => new Date(at(minutes)).toISOString();
    const store = liveDeskStore(root);
    const kinds = loadJobKinds();
    let pr = 0;
    const enqueue = (minutes: number) => submit(store, kinds, { kind: 'pregate-light', by: 'SIM',
      params: { pr: String(++pr), head: 'a'.repeat(40) } }, at(minutes)).job;
    for (const run of [duration, duration, 30]) {
      store.write({ ...enqueue(90 + run), status: 'done', startedAt: iso(90 + run), endedAt: iso(90) });
    }
    const host = 'fixture';
    for (let j = 0; j < active; j++) store.write({ ...enqueue(3), status: 'running', startedAt: iso(3), host });
    for (let j = 0; j < count; j++) enqueue(j ? Math.min(age, 3) : age);
    const tick = (minutes: number) => liveScaleTick(root, { nowMs: at(minutes), scaleSlotsMax }, {
      room: lane => lane === 'pregate' ? [{ host, free: 5 + active }] : [], laneCap: () => null,
    }).lanes.find(l => l.lane === 'pregate' && !l.jobKind)!;
    const first = tick(3);
    const lane = tick(0);
    await nodeFacts(world.deps());
    const facts = JSON.parse(readFileSync(join(world.root, 'spot-workers/facts.json'), 'utf8'));
    return { first, lane, requests: deskRows().filter(r => r.type === 'request'), workers: facts.demand?.desk?.workers ?? 0 };
  } finally { world.restoreEnv(); rmSync(root, { recursive: true, force: true }); }
}

test(scene + ' E1/E3 overdue pregate reaches guardian facts', async () => {
  const { lane, requests, workers } = await replay(16, 60, 4, 3);
  expect(lane).toMatchObject({ queued: 16, oldestAgeMin: 60, running: 3, room: 5, estMin: 4, needSlots: 8 });
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({ lane: 'pregate', kind: 'scale-up', slots: 4, reason: { needSlots: 8 } });
  expect(workers).toBe(3); // Eight slots at three per worker in guardian-spot-workers.yaml.
  expect((await replay(16, 60, 4, 3, 0)).requests).toEqual([]);
});

test(scene + ' E2 spare room and measured drain time', async () => {
  const small = await replay(2, 3, 4);
  expect(small.lane.needSlots).toBe(-3);
  expect(small.requests).toEqual([]);
  expect(small.workers).toBe(0);
  expect((await replay(10, 3, 2)).first.needSlots).toBe(-3);
  expect((await replay(10, 3, 6)).first.needSlots).toBe(1);
  expect((await replay(10, 9, 2)).first.needSlots).toBe(0);
  expect((await replay(10, 10, 2)).first.needSlots).toBe(2);
  expect((await replay(10, 3, 5, 2)).first.needSlots).toBe(-1);
  expect((await replay(10, 60, 5, 2)).first.needSlots).toBe(5);
});

test(scene + ' M1 busy capable slots cover a fresh queue without a request', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'desk-busy-'));
  const packRoot = join(import.meta.dir, '../../worlds');
  try {
    const out = await runSimWorldPackInProcess({
      world: 'ops', packRoot, only: 'DESK-ROOM-BY-KIND-TAGS', seed: 1, engine: 'both',
      expectFile: join(packRoot, 'expect/ops/desk-room-by-kind-tags.json'), expectBaseFile: null, runDir,
    });
    expect(out.rows.map(row => [row.actual, row.diffFirstLine])).toEqual([['pass', null], ['pass', null]]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});
