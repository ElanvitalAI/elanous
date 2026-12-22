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
  const deps = () => tickDeps({ now: () => now, postCard: async () => 'card',
    launcher: { root: repo, timeouts: loadRunTimeoutPolicy(), alive: () => true, stop: () => 'stopped', async start() { return { pid: ++pid, pidStartedAt: now.toISOString() }; } } }, repo, root);
  const fire = async (d: ReturnType<typeof deps>, graphId: string) => {
    registerTrigger(db, { ...decl, graphId, owner: graphId }, { now, packageRoot: repo });
    requestFire(db, graphId, now);
    return tickTriggers(db, d, { only: graphId });
  };
  return { root, deps, fire };
}

test('ledger max_children = 4 → two own-slot shares leave 2 → the third ordinary child is deferred 2/2 (YAML says 6)', async () => {
  const { root, deps, fire } = scene();
  expect(deps().tickLimit).toBe(4);
  const r = await setOpsValue({ key: 'tick-spawn.yaml#max_children', value: '4', by: 'GUARDIAN', why: 'admission scene' }, { stateRoot: root });
  expect(r.ok).toBe(true);
  const d = deps();
  expect(d.tickLimit).toBe(2);
  for (let i = 0; i < 2; i++) expect(await fire(d, 'ordinary-' + i)).toContainEqual(expect.objectContaining({ event: 'launched' }));
  expect((await fire(d, 'overflow')).find(e => e.event === 'deferred')?.detail).toContain('run_concurrency.tick_spawn: 2/2 children');
});

test('ledger share cap 0 → the judge share admits no child (deferred 0/0) while ordinary children still launch', async () => {
  const { root, deps, fire } = scene();
  const r = await setOpsValue({ key: 'tick-spawn.yaml#stage_shares.judge.max_children', value: '0', by: 'GUARDIAN', why: 'pause judge lane' }, { stateRoot: root });
  expect(r.ok).toBe(true);
  const d = deps();
  expect(d.tickStages?.get('judge-butler')).toEqual({ name: 'judge', max: 0 });
  expect((await fire(d, 'judge-butler')).find(e => e.event === 'deferred')?.detail).toContain('run_concurrency.judge_share: 0/0 children');
  expect(await fire(d, 'ordinary-0')).toContainEqual(expect.objectContaining({ event: 'launched' }));
});
