// The three Elan application templates (ELAN-APPLICATIONS-IN-RELEASE): land-repair-task · hq-mover · mission — each lints, each
// dry-run plan has its literal shape, and the HQ mover's step-by-step approval cards run on the real Elan life with fake organs.
// Expectations are literals (never read back from the templates).
import { expect, test } from 'bun:test';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createSqliteGraphMemoryPort } from '../../graph-runner/memory-scopes.js';
import { WorkerRegistryStore } from '../../nexus/worker-registry/store.js';
import { createWorkerFleet, loadWorkerFleetPolicy, type FleetDriver } from '../../worker/fleet.js';
import { lintAgentDir } from '../v3/agent-yaml.js';
import { elanDryRun } from './elan-cli.js';
import { resetElanWorldCache, startElan, type ElanDeps } from './elan-life.js';
import { minimalWorld } from './world.js';
import { aggregateMissingOrgans, readMissingOrgans } from '../../kit/elan-resident/contract.js';

const REPO = resolve(import.meta.dir, '..', '..', '..');
const tpl = (name: string) => lintAgentDir(join(REPO, 'graphs', 'loop-agents', '_templates', name), { triggersDir: join(REPO, 'graphs', 'triggers') });
const HQ_STEPS = ['freeze', 'lease-transfer', 'tg-single-poller', 'codex-owner', 'service-units', 'standby-backup', 'receipt-sync', 'unfreeze', 'vm-stop', 'guardian-sign'];

test('the application templates lint as task templates (vm-burst = the guardian swarm child · GUARDIAN-FULL-ELAN)', () => {
  for (const name of ['land-repair-task', 'hq-mover', 'mission', 'vm-burst', 'dev-mission']) {
    const r = tpl(name);
    expect(r.errors).toEqual([]);
    expect(r.compiled?.mode).toBe('task');
  }
});

test('hq-mover dry-run: heavy · 10 step units · an approval card before every step · judge last', async () => {
  const r = await elanDryRun('hq-mover', { goal: 'handback: cloud HQ → office HQ (사무실 복귀)', doneWhen: [], item: [] });
  expect(r.ok).toBe(true);
  expect(r.lines[1]!.startsWith('weight heavy (10 units ≥ heavy_items_min 4)')).toBe(true);
  expect(r.lines[3]).toBe(`units 10: ${HQ_STEPS.join(' · ')}`);
  expect(r.lines[4]).toBe('recipes handback · needs from,to,guardian,guardian_public_key · judges step-receipt');
  const steps = r.lines.slice(5);
  expect(steps.length).toBe(21);
  expect(steps.filter(l => l.includes('approval card «')).length).toBe(10);
  expect(steps[0]).toBe('   1. ask-freeze — approval card «R0·R0b 쓰기 동결 — 옛 본부 서비스 멈춤 확인 뒤 WRITE-FREEZE»');
  expect(steps[1]).toBe('   2. freeze — work freeze');
  expect(steps[20]).toBe('  21. judge — done-when judge');
});

test('vm-burst dry-run: 5 step units · no approval card (the money decision was the guardian\'s budget-checked rung ③) · judge last', async () => {
  const r = await elanDryRun('vm-burst', { goal: 'burst host-a lease L-host-a-20261203T0300 ttl 120m for host:host-b', doneWhen: [], item: [] });
  expect(r.ok).toBe(true);
  expect(r.lines[3]).toBe('units 5: lease-active · host-ready · hand-onboard · ttl-stop · receipt');
  expect(r.lines[4]).toBe('recipes burst · needs host,lease,ttl · judges burst-receipt');
  expect(r.lines.filter(l => l.includes('approval card «'))).toEqual([]);
  expect(r.lines.at(-1)).toBe('   6. judge — done-when judge');
});

test('mission dry-run: a short goal is a feather · a shell recipe is normal on its own terminal · many attachments are heavy', async () => {
  const feather = await elanDryRun('mission', { goal: 'README 요약 한 줄', doneWhen: ['probe:evidence-row'], item: [] });
  expect(feather.lines[1]!.startsWith('weight feather (4 words · 1 unit · no pack recipe) · organ max subagent')).toBe(true);
  const normal = await elanDryRun('mission', { goal: 'clone the repo and run its check, attach the log', doneWhen: ['probe:evidence-row'], item: [] });
  expect(normal.lines[1]!.startsWith('weight normal (pack recipe clone-check) · organ max hand')).toBe(true);
  expect(normal.lines[0]!.endsWith('(start hand)')).toBe(true);
  const heavy = await elanDryRun('mission', { goal: 'summarize each', doneWhen: ['probe:evidence-row'], item: ['a1', 'a2', 'a3', 'a4', 'a5'] });
  expect(heavy.lines[1]!.startsWith('weight heavy (5 units ≥ heavy_items_min 5) · organ max hand · parallel 2')).toBe(true);
  const none = await elanDryRun('mission', { goal: 'x', doneWhen: [], item: [] });
  expect(none.ok).toBe(false);
});

function rig(answer: (node: string) => 'approved' | 'rejected' | null, organFails = false, firstOrganMin = 0) {
  resetElanWorldCache();
  const dir = mkdtempSync(join(tmpdir(), 'elan-hq-mover-'));
  let clock = Date.parse('2026-12-03T05:00:00.000Z');
  const now = () => new Date(clock);
  const store = new WorkerRegistryStore(join(dir, 'worker-registry.sqlite'), now);
  const spawned: string[] = [];
  const pending: { at: number; fire: () => void }[] = [];
  const guardian = generateKeyPairSync('ed25519');
  const make = (id: string): FleetDriver => ({
    id,
    async spawn(input, _p, emit) {
      const n = spawned.push(`${id}:${(input.goal ?? '').split('\n')[0]}`);
      const payload = (input.goal ?? '').split('\n').find(line => line.startsWith('guardian signing payload: '))?.slice('guardian signing payload: '.length);
      const summary = payload ? `signature: ${sign(null, Buffer.from(payload), guardian.privateKey).toString('base64')}` : 'receipt: step ok · undo: step undo';
      const fire = () => emit({ kind: 'result', ok: !organFails, summary: organFails ? 'organ failed' : summary });
      if (n === 1 && firstOrganMin > 0) pending.push({ at: clock + firstOrganMin * 60_000, fire }); // a slow organ: still working until then
      else setTimeout(fire, 0);
      return { ref: `${id}-${n}`, registryId: `organ:${id}-${n}`, adopt: false };
    },
    async collect() { return {}; },
    async stop(ref) { return `stopped ${ref}`; },
  });
  const fleet = createWorkerFleet({ store, policy: loadWorkerFleetPolicy(), drivers: ['subagent', 'hand', 'child-harness', 'ta'].map(make) });
  const t = tpl('hq-mover').compiled!;
  const asked: string[] = [];
  const deps: ElanDeps = {
    template: t, fleet, worldGuide: null,
    // the host is a world boundary: a synthetic idle host, never this machine's load (loaded test hosts refused every organ: «cpu: 0 slots»)
    minimalWorld: () => {
      const w = minimalWorld({ stateRoot: join(dir, 'pc'), localOrgan: 'hand', cwd: join(dir, 'repo'), universe: 'sim', envKeep: ['PATH'] });
      // the places the mover's pack needs are world answers too (a minimal world names none → «unobservable: world locations»)
      return { ...w, host: { hostname: 'sim-host', totalRamMb: 65_536, freeRamMb: 65_536, cpus: 16, load1: 0 },
        locations: { ...w.locations, from: 'sim-hq-a', to: 'sim-hq-b', guardian: 'sim-guardian', guardian_public_key: guardian.publicKey.export({ type: 'spki', format: 'pem' }).toString() } };
    },
    memoryPort: (w) => createSqliteGraphMemoryPort({ root: w.memory.root, identity: { memberId: w.memory.tenant, universe: 'sim', provenance: 'sim' }, now }),
    secrets: () => null, skills: () => null, env: { PATH: '/bin' }, now,
    sleep: async (ms) => { clock += ms; for (const p of pending.splice(0)) (clock >= p.at ? p.fire() : pending.push(p)); await new Promise(r => setTimeout(r, 1)); }, log: () => undefined, holder: 'test',
    approval: { ask: async (c) => { asked.push(c.node); return answer(c.node); } },
  };
  return { deps, spawned, asked, stateRoot: join(dir, 'pc'), close: () => { store.close(); rmSync(dir, { recursive: true, force: true }); } };
}

test('hq-mover life: every card approved → 10 steps in order, one organ each, done', async () => {
  const R = rig(() => 'approved');
  try {
    const h = await startElan({ goal: 'handback: cloud HQ → office HQ', owner: 'OP' }, R.deps);
    if ('refused' in h) throw new Error(h.refused);
    const r = await h.done;
    expect(r.verdict).toBe('done');
    expect(r.weights[0]!.weight).toBe('heavy'); // 10 units · steps down to normal once fewer than 4 are left
    expect(r.weight).toBe('normal');
    expect(R.asked).toEqual(HQ_STEPS.map(s => `ask-${s}`));
    expect(R.spawned.map(s => s.split(' — ')[1])).toEqual(HQ_STEPS);
    expect(R.spawned.every(s => s.startsWith('hand:'))).toBe(true);
    expect(r.needsApproval).toEqual([]);
    expect(readMissingOrgans(R.stateRoot)).toEqual([]);
  } finally { R.close(); }
});

test('failed task organ appears in the shared missing-organ list', async () => {
  const R = rig(() => 'approved', true);
  try {
    const h = await startElan({ goal: 'handback: cloud HQ → office HQ', owner: 'OP' }, R.deps);
    if ('refused' in h) throw new Error(h.refused);
    const result = await h.done;
    expect(result.verdict).toBe('failed');
    expect(aggregateMissingOrgans(readMissingOrgans(R.stateRoot)).map(({ agent, organ, kpis, count, sources }) => ({ agent, organ, kpis, count, sources }))).toEqual([
      { agent: 'task:hq-mover', organ: 'task-run', kpis: ['task_failure'], count: 1, sources: ['task'] },
    ]);
  } finally { R.close(); }
});

test('a missing-organ write failure is logged without masking the failed task result', async () => {
  const R = rig(() => 'rejected');
  const events: string[] = [];
  mkdirSync(R.stateRoot, { recursive: true });
  writeFileSync(join(R.stateRoot, 'elan'), 'not a directory');
  try {
    const h = await startElan({ goal: 'handback: cloud HQ → office HQ', owner: 'OP' }, { ...R.deps, log: (event) => { events.push(event); } });
    if ('refused' in h) throw new Error(h.refused);
    expect((await h.done).verdict).toBe('failed');
    expect(events.includes('elan.missing-organ.write-failed')).toBe(true);
  } finally { R.close(); }
});

test('hq-mover life: no answer on the 2nd card → stops there with that card · rejected → failed with the reason', async () => {
  const A = rig((n) => (n === 'ask-freeze' ? 'approved' : null));
  try {
    const h = await startElan({ goal: 'handback: cloud HQ → office HQ', owner: 'OP' }, A.deps);
    if ('refused' in h) throw new Error(h.refused);
    const r = await h.done;
    expect(r.verdict).toBe('failed');
    expect(r.needsApproval).toEqual(['R1~R3 임대 이전 — eln hq handback --apply (주인 없는 순간 있음)']);
    expect(r.reason).toBe('needs approval: R1~R3 임대 이전 — eln hq handback --apply (주인 없는 순간 있음)');
    expect(A.spawned.length).toBe(1);
  } finally { A.close(); }
  const B = rig(() => 'rejected');
  try {
    const h = await startElan({ goal: 'handback: cloud HQ → office HQ', owner: 'OP' }, B.deps);
    if ('refused' in h) throw new Error(h.refused);
    const r = await h.done;
    expect(r.verdict).toBe('failed');
    expect(r.reason).toBe('rejected: R0·R0b 쓰기 동결 — 옛 본부 서비스 멈춤 확인 뒤 WRITE-FREEZE');
    expect(B.spawned.length).toBe(0);
    expect(aggregateMissingOrgans(readMissingOrgans(B.stateRoot)).map(({ agent, organ, kpis, count, why, sources }) => ({ agent, organ, kpis, count, why, sources }))).toEqual([
      { agent: 'task:hq-mover', organ: 'task-run', kpis: ['task_failure'], count: 1,
        why: 'rejected: R0·R0b 쓰기 동결 — 옛 본부 서비스 멈춤 확인 뒤 WRITE-FREEZE', sources: ['task'] },
    ]);
  } finally { B.close(); }
});

test('dev-mission dry-run: the body is the harness graph (ta-journey · run-doctor) then the done-when judge (ELAN-MISSION-VIA-HARNESS-GRAPH)', async () => {
  const r = await elanDryRun('dev-mission', { goal: 'fix the off-by-one in the release cut window', doneWhen: ['probe:mission-done'], item: [] });
  expect(r.ok).toBe(true);
  expect(r.lines[4]).toBe('recipes small-fix · needs repo,gate,train · judges mission-done,pr-ready');
  expect(r.lines.slice(5)).toEqual(['   1. body — body graph graphs/journey/ta-journey.yaml — 17 nodes · supervisor loop:run-doctor@1', '   2. judge — done-when judge']);
});

// a tick that only watches a live organ keep working is a wait — it spends no tick budget; the wall budget bounds the wait
// (12-04 demo run5: child harnesses still working when 40 wait ticks × 20 s ran out → «budget: ticks 40 ≥ 40» with 77 wall minutes left)
test('ELAN-WAIT-TICKS: a first organ that works 60 min (180 wait ticks > ticks_max 120) still ends done inside wall_min 240', async () => {
  const R = rig(() => 'approved', false, 60);
  try {
    const h = await startElan({ goal: 'handback: cloud HQ → office HQ', owner: 'OP' }, R.deps);
    if ('refused' in h) throw new Error(h.refused);
    const r = await h.done;
    expect(r.verdict).toBe('done');
    expect(r.ticks).toBeLessThan(120);
  } finally { R.close(); }
});

test('approval port decisions are envelope hints, unresolved cards are not', async () => {
  for (const answer of ['approved', 'rejected', null] as const) {
    const R = rig(() => answer);
    try {
      const h = await startElan({ goal: 'handback: cloud HQ → office HQ', owner: 'OP' }, R.deps);
      if ('refused' in h) throw new Error(h.refused);
      const result = await h.done;
      const decisions = (result.hints ?? []).filter(hint => hint.from === 'approval-port');
      if (answer === null) expect(decisions).toEqual([]);
      else {
        expect(decisions.length).toBeGreaterThan(0);
        expect(decisions.every(hint => hint.kind === 'approval' && hint.text.endsWith(`: ${answer}`))).toBe(true);
      }
    } finally { R.close(); }
  }
});
