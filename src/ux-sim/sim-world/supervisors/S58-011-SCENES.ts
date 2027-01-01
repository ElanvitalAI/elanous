import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { actsPath, readActs } from '../../../kit/elan-organ/act-doors.js';
import { readCases } from '../../../kit/case-ledger/index.js';
import { fileDeskStore } from '../../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { createBody, liveDeps, type RunDoctorDeps } from '../../../loop-agent/bodies/run-doctor.js';
import { loadCard } from '../../../loop-agent/card.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent } from '../../../loop-agent/runtime.js';
import type { SimWorldScenario } from '../types.js';

const start = Date.parse('2026-11-27T13:30:00Z');
const minute = 60_000;
const ids = ['retry-diagnosis-receipt', 'inflight-retry-resumes', 'loop-deputy-retry'] as const;

// Each scenario receives a separate test universe.
function world(root: string) {
  const card = loadCard('run-doctor');
  const graphId = basename(root); // the failing loop is synthetic: it carries the name of its own scene
  const memory = fileAgentMemory(root, card.id, card.supervisor);
  const store = fileDeskStore(join(root, 'desk'), () => start);
  const kinds = loadJobKinds();
  const live = liveDeps(root);
  const head = 'a'.repeat(40);
  const red = { id: 'timeout', head, pr: 1, host: 'source', at: start, stage: 'changed-tsc', exit: 124,
    failure: null, mode: 'light', focused: [] };
  let active = false, failing = false, failedAt = start, run = 1;
  let state = 'exception';
  const launches: string[] = [], posts: string[] = [];
  const deps: RunDoctorDeps = {
    desk: () => ({ store, kinds, prs: [{ number: 1, headRefOid: head, files: [{ path: 'src/work.ts' }] }] }),
    redGates: () => [], greens: () => new Map(), failedRuns: () => [], hosts: () => [], inflight: () => active,
    diagnoses: live.diagnoses, writeDiagnosis: live.writeDiagnosis, recordRunVisit: live.recordRunVisit,
    retries: live.retries, recordRetry: live.recordRetry, retry: () => ({ ok: false, line: 'Unexpected direct retry' }),
    loops: { caseRoot: root,
      faults: () => ({ total: 1, faults: failing && state === 'exception' ? [{ graphId, owner: 'OP', window: 'window',
        at: failedAt, attempt: 2, runId: `run-${run}`, error: null, node: 'tick', tail: 'same failure' }] : [], status: { [graphId]: state } }),
      railAt: () => null,
      retry: (g, w) => { launches.push(`${g}@${w}`); state = 'retry-wait'; return { ok: true, line: 'Rearmed' }; },
      post: (_key, to) => { posts.push(to); return posts.length; },
    },
  };
  const tick = async (m: number) => {
    const report = await tickAgent(card, createBody({ card, stateRoot: root }, deps),
      { memory, post: () => null, beat() {}, speak() {}, llm: null }, new Date(start + m * minute));
    assert.equal(report.error, undefined, 'Doctor tick failed');
  };
  return { root, card, store, live, deps, red, tick, launches, posts,
    inflight(value: boolean) { active = value; },
    loop() { failing = true; },
    settle(m: number) { if (state === 'retry-wait') { state = 'exception'; failedAt = start + m * minute; run++; } },
  };
}

async function diagnosis(root: string) {
  const w = world(root); w.deps.redGates = () => [w.red];
  assert.equal(w.live.diagnoses().length, 0);
  await w.tick(6);
  assert.equal(w.live.retries().length, 1, 'Expected one desk retry');
  assert.equal(w.store.list().filter(j => j.kind === 'pregate-light' && j.status === 'queued').length, 1, 'Expected a queued desk job');
  const path = join(agentHome(root, w.card.id), 'diagnoses.jsonl');
  let rows: Array<{ id: string; cls: string; kind: string; rx: string }> = [];
  try { rows = readFileSync(path, 'utf8').trim().split('\n').map(line => JSON.parse(line)); } catch { /* missing receipt */ }
  const row = rows.find(r => r.id === 'red:timeout');
  assert.equal(row?.cls, 'changed-tsc-timeout@source', 'Expected timeout classification in the diagnosis receipt');
  assert.equal(row?.kind, 'infra');
  assert.ok(row?.rx.includes('다른 호스트'), 'Expected the alternate-host prescription');
}

async function inflight(root: string) {
  const w = world(root); w.deps.redGates = () => [w.red]; w.inflight(true);
  await w.tick(6);
  assert.equal(w.live.retries().length, 0, 'A running gate must wait');
  assert.equal(readActs(actsPath(root, w.card.id)).filter(r => r.door === 'run-retry-other-host').length, 0, 'Waiting must not be recorded as a refusal');
  w.inflight(false); await w.tick(7);
  assert.equal(w.live.retries().length, 1, 'Expected a retry on the next tick');
  assert.deepEqual(readActs(actsPath(root, w.card.id)).filter(r => r.door === 'run-retry-other-host').map(r => r.ok), [true]);
}

async function deputy(root: string) {
  const w = world(root); w.loop();
  await w.tick(6); w.settle(7);
  await w.tick(37); w.settle(38);
  await w.tick(68);
  assert.equal(readCases(root, 'loop-exception')[0]?.state, 'escalated');
  assert.equal(w.launches.length, 2, 'Expected two normalization attempts');
  assert.equal(w.posts.length, 1, 'Expected one escalation');
  await w.tick(70);
  assert.equal(w.launches.length, 3, 'Expected the registry deputy retry');
  w.settle(71); await w.tick(100);
  assert.equal(w.launches.length, 3, 'Expected the deputy interval to be respected');
  await w.tick(131);
  assert.equal(w.launches.length, 4, 'Expected a second deputy retry for the recurring failure');
  assert.equal(w.posts.length, 1, 'Expected no duplicate escalation');
}

const exercises = [diagnosis, inflight, deputy];
const scene = (id: string, indices: readonly number[]): SimWorldScenario => ({ id, title: 'Doctor repair evidence', async run(ctx) {
  try {
    for (const i of indices) await exercises[i]!(join(ctx.universeRoot, ids[i]!));
    ctx.recorder.event('doctor.repair.scenes', { scenes: indices.map(i => ids[i]) });
    return { ok: true };
  } catch (error) {
    return { ok: false, diff: error instanceof Error ? error.message : String(error) };
  }
} });
export const simWorldScenarios: readonly SimWorldScenario[] = [
  ...ids.map((id, i) => scene(id, [i])), scene('S58-011-SCENES', [0, 1, 2]),
];
