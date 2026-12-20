import assert from 'node:assert/strict';
import { join } from 'node:path';
import { withElanOrgans } from '../../../kit/elan-resident/index.js';
import { fileDeskStore } from '../../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { readHandStallPolicy, type HandView } from '../../../kit/hand-stall/index.js';
import { DEFAULT_HOSTS } from '../../../kit/resource-facts/defaults.js';
import { createBody, type RedGate, type RunDoctorDeps } from '../../../loop-agent/bodies/run-doctor.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent } from '../../../loop-agent/runtime.js';
import { supervisorDef } from '../../../loop-agent/v3/supervisor.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RUN-DOCTOR-R2-R4-ON-48623-PROOF',
  title: 'Unknown descendant liveness and outstanding repairs survive the doctor tick',
  async run(ctx) {
    const root = ctx.universeRoot;
    const now = Date.parse('2026-12-20T15:00:00Z');
    let stamp = now - 90 * 60_000;
    const workers = () => new WorkerRegistryStore(join(root, 'workers.sqlite'), () => new Date(stamp));
    const db = workers();
    try {
      for (const id of ['silent', 'protected', 'live']) {
        db.registerWorker({ id, kind: 'pane-agent', owner: id, paneId: 'mission-' + id });
        db.appendEvent({ workerId: id, type: 'tool' });
        db.registerWorker({ id: id + '-child', kind: 'pane-agent', parent: id });
        db.setActualState(id + '-child', 'done');
      }
      const child = db.registerWorker({ id: 'unknown', kind: 'pane-agent', parent: 'protected-child' });
      db.registerWorker({ id: 'running', kind: 'script', parent: 'live-child', capabilities: { pid: process.pid } });
      const card = loadCard('run-doctor');
      const spec = supervisorDef(card).elan!;
      const memory = fileAgentMemory(root, card.id, card.supervisor);
      const host = DEFAULT_HOSTS[0]!.host;
      const reds: RedGate[] = [{ id: 'red', pr: 1, head: 'a'.repeat(40), at: stamp, host,
        stage: 'changed-tsc', exit: 1, mode: 'light', focused: [], failure: null }];
      const greens = new Map<number, number>();
      const views: HandView[] = [];
      let down = false;
      const post = () => 1;
      const deps: RunDoctorDeps = {
        desk: () => ({ store: fileDeskStore(join(root, 'desk')), kinds: loadJobKinds(), prs: [], workers }),
        hosts: () => [host], redGates: () => reds, greens: () => greens, failedRuns: () => [], inflight: () => false,
        diagnoses: () => [], retries: () => [], retry: () => assert.fail(), recordRetry() {}, writeDiagnosis() {}, recordRunVisit() {},
        handStall: { views: async () => views, policy: readHandStallPolicy, post, record() {},
          approve: async () => assert.fail(), recheck: async () => assert.fail() },
        elan: { unobserved: async () => down ? [{ seat: 'missing', host }] : [],
          restart: async () => assert.fail(), release: () => assert.fail() },
      };
      let polls = 0;
      const tick = async (t: number) => {
        stamp = t;
        const body = withElanOrgans(createBody({ card, stateRoot: root }, deps), spec, {
          agentId: card.id, existence: card.goal, brain: model => ({ complete: async () => assert.fail(),
            pending: { complete: async () => { polls++; return { model, text: '[]' }; } } }),
        });
        const result = await tickAgent(card, body, { memory, post, beat() {}, speak() {}, llm: null }, new Date(t));
        assert.equal(result.error, undefined);
        return result.kpi;
      };
      const marks = () => memory.readState().marks!;
      const open = () => JSON.parse(marks()['doctor:open']!);
      const budget = 'elan:brain:' + new Date(now).toISOString().slice(0, 13);
      memory.writeState({ ...memory.readState(), marks: { 'elan:since': new Date(stamp).toISOString(), [budget]: String(spec.brain!.perHourMax) } });
      assert.equal(await tick(now), 0);
      assert.equal(polls, 1);
      assert.equal(marks()[budget], String(spec.brain!.perHourMax));
      assert.deepEqual(db.pendingRemoteStops().map(r => r.workerId), ['silent']);
      assert.deepEqual(JSON.parse(marks()['doctor:observations']!), [
        { item: 'mission:protected:1', descendant: 'unknown', reason: 'descendant-pid-unknown' },
      ]);
      assert.ok(open()['mission:silent:1']);
      const exited = Bun.spawn([process.execPath, '-e', 'process.exit(0)']);
      assert.equal(await exited.exited, 0);
      db.recordWorkerPid(child.id, child.generation, exited.pid);
      reds.length = 0;
      const later = now + 25 * 3_600_000;
      assert.equal(await tick(later), 0);
      assert.ok(open()['mission:silent:1']);
      assert.deepEqual(db.pendingRemoteStops().map(r => r.workerId).sort(), ['protected', 'silent']);
      db.setActualState('silent', 'done');
      greens.set(1, later);
      down = true;
      assert.equal(await tick(later + 1), null);
      assert.equal(open()['mission:silent:1'], undefined);
      down = false;
      const waits = () => JSON.parse(marks()['elan:resolve']!).open;
      assert.equal(await tick(later + 2), 1);
      assert.equal(Object.keys(waits()).length, 1);
      views.push({ seat: 'MISSING', address: host, activity: 'working', lastOutputAtMs: later + 3,
        status: { state: 'WORKING', since: later + 3 } });
      await tick(later + 3);
      assert.deepEqual(waits(), {});
      ctx.recorder.event('doctor.recovery', { polls, stops: db.pendingRemoteStops().length });
      return { ok: true };
    } finally { db.close(); }
  },
}];
