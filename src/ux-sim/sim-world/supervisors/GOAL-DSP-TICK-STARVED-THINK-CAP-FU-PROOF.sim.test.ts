import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runLockedTick } from '../../../kit/tick-lock/locked-tick.js';
import { createBody } from '../../../loop-agent/bodies/hand-steward.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentPorts } from '../../../loop-agent/runtime.js';
import { tickLoadPolicy } from '../../../loops/tick-load.js';
import { tickDeps } from '../../../loops/trigger-cli.js';
import { loadRunTimeoutPolicy } from '../../../loops/trigger-launch.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, requestFire, tickTriggers } from '../../../loops/trigger-registry.js';

const cleanup: (() => void)[] = [];
afterEach(() => { for (const close of cleanup.splice(0)) close(); });

function scene() {
  const root = mkdtempSync(join(tmpdir(), 'dsp-share-'));
  const repo = resolve(import.meta.dir, '../../../..');
  const db = openTriggerRegistry(root);
  cleanup.push(() => { db.close(); rmSync(root, { recursive: true, force: true }); });
  const now = new Date('2027-01-04T01:00:00Z');
  const dsp = readTriggerDecl('graphs/triggers/dsp-agent.yaml', repo);
  const ordinary = readTriggerDecl('graphs/triggers/pr-triage.yaml', repo);
  const card = loadCard('dsp');
  const memory = fileAgentMemory(root, card.id, card.supervisor);
  const ports: AgentPorts = { memory, post: () => 1, beat() {}, speak() {}, llm: null };
  const body = createBody({ stateRoot: root, card }, {
    readHands: () => [], readCells: () => ({ version: '0.4.21', cells: [] }),
    readHints: () => ({}), readCensus: () => null, hint() {}, unhint: () => false,
    modelFor: () => { throw new Error('no hands'); }, post: () => 1, wake: () => 'woken',
  });
  let pid = 1000;
  const deps = tickDeps({ now: () => now, postCard: async () => 'card', hqGate: null, isolate: null,
    launcher: {
      root: repo, timeouts: { ...loadRunTimeoutPolicy(), reserve: undefined, startRate: undefined, hqMax: 64 },
      load: () => ({ load1: 8, ncpu: 8 }), alive: () => true, stop: () => 'stopped',
      async start(row) {
        if (row.graphId === dsp.graphId)
          await runLockedTick(memory.root, () => tickAgent(card, body, ports, now, { clockMs: () => now.getTime() }), () => now);
        return { pid: ++pid, pidStartedAt: now.toISOString() };
      },
    } }, repo, root);
  deps.tickShort = undefined; // these loops stand for long runs: one queue
  deps.vars.seatState = root;
  deps.probes = { ...deps.probes!, now: () => now, idleSeats: async () => [], mtimeMs: () => null };
  async function fire(graphId: string) {
    registerTrigger(db, { ...(graphId === dsp.graphId ? dsp : ordinary), graphId }, { now, packageRoot: repo });
    requestFire(db, graphId, now);
    return tickTriggers(db, deps, { only: graphId });
  }
  return { deps, fire, id: dsp.graphId, now, goal: dsp.goal.path.replace('{stateRoot}', root) };
}

for (const remove of [false, true]) test('DSP at 5/5 ordinary children ' + (remove ? 'without share' : 'with share'), async () => {
  const { deps, fire, id, now, goal } = scene();
  if (remove) {
    const stages = new Map(deps.tickStages);
    expect(stages.delete(id)).toBe(true);
    deps.tickStages = stages;
  }
  for (let i = 0; i < deps.tickLimit!; i++)
    expect(await fire('ordinary-' + i)).toContainEqual(expect.objectContaining({ event: 'launched' }));
  const full = `run_concurrency.tick_spawn: ${deps.tickLimit}/${deps.tickLimit} children`;
  const events = await fire(id);
  if (remove) {
    expect(events.find(e => e.event === 'deferred')?.detail).toContain(full);
    expect(existsSync(goal)).toBe(false);
    return;
  }
  expect(events).toContainEqual(expect.objectContaining({ graphId: id, event: 'launched' }));
  expect(JSON.parse(readFileSync(goal, 'utf8'))).toMatchObject({ at: now.toISOString(), failed: [] });
  expect((await fire('overflow')).find(e => e.event === 'deferred')?.detail).toContain(full);
  now.setUTCMinutes(now.getUTCMinutes() + 1);
  const retry = await fire(id);
  expect(retry.some(e => e.event === 'launched')).toBe(false);
  expect(retry.find(e => e.event === 'deferred')?.detail).toContain('run_concurrency.dsp_share: 1/1 children');
});

test('DSP share is clamped to one distinct graph and invalid limits grant no share', () => {
  const read = (value: string) => tickLoadPolicy(() =>
    'stage_shares:\n  dsp: { graphs: [dsp-agent, dsp-agent], max_children: ' + value + ' }').stages;
  expect(read('999').get('dsp-agent')).toEqual({ name: 'dsp', max: 1 }); // source: #48642 single flight per distinct graph
  for (const value of ['-1', 'invalid']) expect(read(value).size).toBe(0);
});
