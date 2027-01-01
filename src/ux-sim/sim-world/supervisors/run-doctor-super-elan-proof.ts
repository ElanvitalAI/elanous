import { hostname } from 'node:os';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { actsPath, readActs } from '../../../kit/elan-organ/act-doors.js';
import { dispatchOnce, fileDeskStore, submit } from '../../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { readHandStallPolicy } from '../../../kit/hand-stall/index.js';
import { DEFAULT_HOSTS } from '../../../kit/resource-facts/defaults.js';
import { createBody, liveDeps, type RedGate, type RunDoctorDeps } from '../../../loop-agent/bodies/run-doctor.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent } from '../../../loop-agent/runtime.js';
import type { SimWorldScenario } from '../types.js';

export const id = 'GOAL-RUN-DOCTOR-SUPER-ELAN-PROOF';
export async function exercise(root: string) {
  mkdirSync(root, { recursive: true });
  const now = Date.parse('2026-12-20T15:00:00Z');
  const old = now - 90 * 60_000;
  const card = loadCard('run-doctor');
  const memory = fileAgentMemory(root, card.id, card.supervisor);
  const store = fileDeskStore(join(root, 'desk'), () => now);
  const kinds = loadJobKinds();
  const hosts = DEFAULT_HOSTS.filter(h => h.roles.includes('gate')).map(h => h.host);
  const [source, other, hq] = hosts as [string, string, string];
  const reds: RedGate[] = Array.from({ length: 10 }, (_, i) => ({
    id: String(i), at: old + i, pr: i + 1, head: String(i).repeat(40), host: source, mode: 'light', focused: [],
    stage: i === 7 ? 'unclassified' : 'changed-tsc', exit: i === 7 ? 1 : 124, failure: i === 8 ? 'Windows' : null,
  }));
  // Two server faults (PR 9 and PR 98): both go to the failure inbox under their server.
  reds.push({ ...reds[8]!, id: 'windows-too', pr: 98, head: 'd'.repeat(40), at: old + 9 });
  const prs = reds.map(g => ({ number: g.pr!, headRefOid: g.head, files: [{ path: g.pr === 10 ? 'src/auth/token.ts' : 'src/work.ts' }] }));
  // RUN-DOCTOR-RULES-ACT-WHEN-LATE: PR 99 is no longer open, so its RED gets neither a retry nor an owner card.
  reds.push({ ...reds[0]!, id: 'closed', pr: 99, head: 'c'.repeat(40), at: old - 1 });
  // A second receipt in the same observation predates any retry.
  reds.push({ ...reds[0]!, id: 'duplicate', at: old + 10 });
  const exited = Bun.spawn([process.execPath, '-e', 'process.exit(0)']);
  await exited.exited;
  const jobs = Array.from({ length: 12 }, (_, i) => {
    const { job } = submit(store, kinds, { kind: 'pregate-light', by: card.address, params: { pr: String(i + 100), head: reds[0]!.head } }, old);
    store.write({ ...job, status: 'running', host: hostname(), runner: { host: hostname(), pid: exited.pid }, ...(i === 10 ? { updatedAt: new Date(now).toISOString() } : {}),
      ...(i === 11 ? { remoteRun: { id: 'detached', delta: null } } : {}) });
    return job.key;
  });
  const faults = Array.from({ length: 5 }, (_, i) => ({ graphId: `loop-${i}`, window: 'w', owner: 'TC', at: old + i,
    attempt: 1, runId: null, error: 'Transport interrupted', tail: '', node: null }));
  const views = faults.map((_, i) => ({ seat: `HAND-${i}`, address: `${source}:w/t/p${i}`, activity: 'idle' as const, hand: { id: i, owner: 'DSP', sinceMs: old } }));
  memory.writeState({ ...memory.readState(), marks: Object.fromEntries(views.map(v => [`stall:${v.seat}:decision:${old}:deadline-card`, new Date(old).toISOString()])) });
  const mail: string[] = [], repairs: { kind?: string; evidence?: string }[] = [];
  const post = (_: string, to: string) => mail.push(to);
  const faultsOf = (kind: string) => repairs.filter(r => r.kind === kind).map(r => r.evidence!.split(' ')[0]);
  const live = liveDeps(root);
  let launches = 0;
  const authority = join(root, 'authority.yaml');
  const policy = readFileSync(join(import.meta.dir, '../../../../graphs/policies/coordinator-authority.yaml'), 'utf8');
  writeFileSync(authority, policy.replace('run-retry-other-host: { mode: act', 'run-retry-other-host: { mode: prescribe'));
  const deps: RunDoctorDeps = {
    openRepair: (_line, r) => { repairs.push(r); },
    desk: () => ({ store, kinds, prs, authority }), redGates: () => reds, greens: () => new Map(), failedRuns: () => [],
    hosts: () => hosts, inflight: () => false, diagnoses: live.diagnoses, writeDiagnosis: live.writeDiagnosis, recordRunVisit: live.recordRunVisit,
    retries: live.retries, recordRetry: live.recordRetry, retry: () => assert.fail('direct launch'),
    loops: { caseRoot: root, faults: () => ({ total: faults.length, faults, status: {} }), railAt: () => null,
      retry: () => ({ ok: ++launches > 0, line: 'armed' }), post },
    handStall: { policy: readHandStallPolicy, views: async () => views, post, record() {},
      approve: async () => assert.fail(), recheck: async () => assert.fail() },
  };
  const tick = (t: number) => tickAgent(card, createBody({ card, stateRoot: root }, deps), { memory, post, beat() {}, speak() {}, llm: null }, new Date(t));
  const rows = () => readActs(actsPath(root, card.id)).filter(r => r.ok);
  const first = await tick(now);
  assert.equal(first.error, undefined);
  assert.equal(rows().length, 24, JSON.stringify(first));
  assert.equal(store.list().filter(j => j.status === 'queued').length, 0);
  assert.equal(launches, 5);
  assert.equal(mail.filter(m => m === 'DSP').length, 5);
  assert.deepEqual([...new Set(mail)], ['DSP']);
  assert.deepEqual([faultsOf('pr'), faultsOf('host').sort()], [['8-777777777777'], ['10-999999999999', '9-888888888888', '98-dddddddddddd']]);
  assert.deepEqual(jobs.map(k => store.read(k)?.status), [...Array(10).fill('cancelled'), 'running', 'running']);
  writeFileSync(authority, policy.replaceAll('per_hour_ceiling: 40', 'per_hour_ceiling: 2'));
  await tick(now + 1);
  assert.deepEqual(live.retries().map(r => r.key), ['1-000000000000', '2-111111111111']);
  writeFileSync(authority, policy);
  await tick(now + 2);
  await tick(now + 3);
  assert.equal(repairs.length, 4);
  assert.equal(rows().length, 31);
  assert.equal(new Set(rows().map(r => r.item)).size, 31);
  const dispatch = (room: string[]) => dispatchOnce(store, kinds, { nowMs: now + 60_000, runnerHost: hq, alive: () => true, kill() {},
    room: () => room.map(host => ({ host, free: 20, hq: host === hq })), launch: () => 55 });
  assert.equal(dispatch([source, hq]).launched.length, 0);
  const placed = dispatch([source, other, hq]).launched;
  assert.ok(placed.length > 0 && placed.every(j => j.host === other));
  reds.push({ ...reds[0]!, id: 'again', at: now + 4, host: other });
  await tick(now + 5);
  await tick(now + 6);
  assert.equal(faultsOf('host').at(-1), '1-000000000000'); // red again on another server
  assert.equal(repairs.length, 5);
  assert.equal(live.retries().length, 7);
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'Thirty stalled items through the live doctor and desk',
  async run(ctx) {
    await exercise(join(ctx.universeRoot, id));
    ctx.recorder.event(id, { engine: ctx.engine });
    return { ok: true };
  },
}];
