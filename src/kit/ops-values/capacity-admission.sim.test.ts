// CAPACITY-OPS-VALUES r2 C1 — admission proof: a ledger row on tick-spawn.yaml#max_children is the real trigger-tick admission cap
// (tickDeps → tickTriggers: the N+1-th ordinary child is deferred «N/N») · a share cap of 0 keeps the share and admits no child
// (it never falls back to ordinary admission).
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { resetOpsValuesMemo, setOpsValue } from './live.js';
import { tickDeps } from '../../loops/trigger-cli.js';
import { loadRunTimeoutPolicy } from '../../loops/trigger-launch.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, requestFire, tickTriggers } from '../../loops/trigger-registry.js';

const prevState = process.env.ELANOUS_STATE_DIR;
const cleanup: (() => void)[] = [];
afterEach(() => { for (const c of cleanup.splice(0)) c(); if (prevState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = prevState; resetOpsValuesMemo(); });

function scene() {
  const root = mkdtempSync(join(tmpdir(), 'ops-admit-'));
  process.env.ELANOUS_STATE_DIR = root; resetOpsValuesMemo();
  const repo = resolve(import.meta.dir, '../../..');
  const db = openTriggerRegistry(root);
  cleanup.push(() => { db.close(); rmSync(root, { recursive: true, force: true }); });
  const now = new Date('2026-12-21T02:00:00Z');
  const decl = readTriggerDecl('graphs/triggers/judge-butler.yaml', repo);
  let pid = 1000;
  const deps = () => ({ ...tickDeps({ now: () => now, postCard: async () => 'card',
    launcher: { root: repo, timeouts: loadRunTimeoutPolicy(), alive: () => true, stop: () => 'stopped', async start() { return { pid: ++pid, pidStartedAt: now.toISOString() }; } } }, repo, root), tickShort: undefined }); // these loops stand for long runs: one queue
  const fire = async (d: ReturnType<typeof deps>, graphId: string) => {
    registerTrigger(db, { ...decl, graphId, owner: graphId, group: graphId.toUpperCase() }, { now, packageRoot: repo }); // its own start budget
    requestFire(db, graphId, now);
    return tickTriggers(db, d, { only: graphId });
  };
  return { root, deps, fire };
}

test('ledger max_children = 4 → three own-slot shares leave 1 → the second ordinary child is deferred 1/1 (YAML says 6)', async () => {
  const { root, deps, fire } = scene();
  expect(deps().tickLimit).toBe(3);
  const r = await setOpsValue({ key: 'tick-spawn.yaml#max_children', value: '4', by: 'GUARDIAN', why: 'admission scene' }, { stateRoot: root });
  expect(r.ok).toBe(true);
  const d = deps();
  expect(d.tickLimit).toBe(1);
  expect(await fire(d, 'ordinary-0')).toContainEqual(expect.objectContaining({ event: 'launched' }));
  expect((await fire(d, 'overflow')).find(e => e.event === 'deferred')?.detail).toContain('run_concurrency.tick_spawn: 1/1 children');
});

test('ledger share cap 0 → the judge share admits no child (deferred 0/0) while ordinary children still launch', async () => {
  const { root, deps, fire } = scene();
  const r = await setOpsValue({ key: 'tick-spawn.yaml#stage_shares.judge.max_children', value: '0', by: 'GUARDIAN', why: 'pause judge lane' }, { stateRoot: root });
  expect(r.ok).toBe(true);
  const d = deps();
  expect(d.tickStages?.get('judge-butler')).toEqual({ name: 'judge', max: 0, ownCpuGroup: true }); // 출처: #61499 정책 변경
  expect((await fire(d, 'judge-butler')).find(e => e.event === 'deferred')?.detail).toContain('run_concurrency.judge_share: 0/0 children');
  expect(await fire(d, 'ordinary-0')).toContainEqual(expect.objectContaining({ event: 'launched' }));
});

test.each([[2, 1], [3, 2], [4, 3], [5, 3], [6, 3]])('max_children %i: own-slot graphs and ordinary graphs together never run more than that · %i of the three own slots exist', async (max, own) => {
  const { root, deps, fire } = scene();
  expect((await setOpsValue({ key: 'tick-spawn.yaml#max_children', value: String(max), by: 'GUARDIAN', why: 'total scene' }, { stateRoot: root })).ok).toBe(true);
  const d = deps(), ran: string[] = [];
  // The three that take their slot out of max_children first, then more ordinary graphs than there is room for. Nobody ends.
  const mine = ['op-ceo-tick', 'tc-super-agent', 'spot-checkpoint'];
  for (const id of [...mine, ...Array.from({ length: 7 }, (_, i) => 'ordinary-' + i)])
    if ((await fire(d, id)).some(e => e.event === 'launched')) ran.push(id);
  expect(mine.filter(id => d.tickStages?.has(id))).toHaveLength(own);
  expect(ran).toHaveLength(max);
});
