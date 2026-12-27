// GOAL-FAIL-STRUCT-F4B00A0F49D045828A12-1904-PROOF — cell F4B00A0F49D045828A12-1904 (x3 «REVIEW fleet
// unavailable for judge» on a healthy host mix). liveFleetRoom treated a missing/expired stage-slots
// snapshot as capacity zero and clipped healthy live fleets to []: the escalation evidence matched a
// judge p50 of 29.55m with 79 outstanding goals while the hosts were fine. The repair reads an
// unreadable snapshot as unreadable — the room passes through unclipped — while a FRESH snapshot keeps
// the exact prior semantics (cap value, absent stage entry = 0). C1: fresh caps still clip (review cap 2,
// judge cap 3), a stale snapshot restores the measured rooms (review 5 · judge 5). E1 (in the .sim test,
// via a fresh subprocess against a patched COPY of fleet.ts): re-collapsing the gate to capacity zero —
// the pre-repair read of an unreadable snapshot — empties the rooms again; the un-mutated fleet.ts runs
// first as the baseline (rooms pass through), so a harness leak cannot masquerade as the mutation.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { mock } from 'bun:test';
import * as realFactsMod from '../../../kit/resource-facts/index.js';
import * as realLiveMod from '../../../kit/gate-desk/live.js';
import * as realJfMod from '../../../kit/gate-desk/judge-fleet.js';
import type { SimWorldScenario } from '../types.js';
import { loadCard } from '../../../loop-agent/card.js';
import { loadBody } from '../../../loop-agent/registry.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { liveDeskStore } from '../../../kit/gate-desk/live.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/index.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { liveWriteRows } from '../../../kit/host-readiness/live.js';
import { liveReadinessGate } from '../../../kit/host-readiness/index.js';

export const NOW = Date.UTC(2026, 11, 23, 15, 0, 0);
export const STALE_AT = NOW - 3 * 60 * 60_000; // 3h old — past any snapshotMaxAgeMin window

// The measured rooms the live readers return — five healthy bodies each stage. The live readers
// hand over RoomHost objects (fleetRoom matches facts by h.host and slots by h.free), so the mocks
// must pass objects: a string list would measure as an empty room and prove nothing.
export const REAL_HOSTS = ['fleet-a', 'fleet-b', 'fleet-c', 'fleet-d', 'fleet-e'];
export const ROOM_HOSTS = REAL_HOSTS.map(host => ({ host, free: 1 }));

// The ledger facts fleetRoom needs per body: same hostname, fresh, load-free, RAM to spare.
const FACTS = REAL_HOSTS.map((host) => ({
  host, source: 'ledger', state: 'active', ncpu: 32, load1: 1, memAvailGb: 64, loadAt: new Date(NOW).toISOString(),
}));

// Mutation anchors on the repaired fleet.ts (worktree source is never touched — E1 patches a COPY).
export const GATE_ANCHOR = 'if (!fresh) return null;';
export const CAP_ANCHOR = 'Number.isSafeInteger(stages[stage]?.cap) ? Math.max(0, stages[stage].cap) : 0';

export interface GateSeen { review: string[]; judge: string[] }

/** Drive liveFleetRoom against a fixture root: snapshot written at `snapshotAt` (or absent when null),
 *  the three live-reader modules mocked to the REAL_HOSTS rooms, ledger facts to the fixture hosts. */
export async function gateProof(root: string, snapshotAt: number | null): Promise<GateSeen> {
  const kit = resolve(import.meta.dir, '../../../kit');
  const fleetModule = join(kit, 'review-loop/fleet.js');
  const factsModule = join(kit, 'resource-facts/index.js');
  const liveModule = join(kit, 'gate-desk/live.js');
  const judgeFleetModule = join(kit, 'gate-desk/judge-fleet.js');
  const realFacts = await import(factsModule);
  const realLive = await import(liveModule);
  const realJf = await import(judgeFleetModule);
  mock.module(factsModule, () => ({ ...realFacts, resourceFacts: () => ({ hosts: FACTS }) }));
  mock.module(liveModule, () => ({ ...realLive, liveRoom: () => ROOM_HOSTS }));
  mock.module(judgeFleetModule, () => ({ ...realJf, liveJudgeFleet: () => ({ bodies: ROOM_HOSTS }) }));
  const { liveFleetRoom } = await import(fleetModule);
  if (snapshotAt !== null) {
    const snapDir = join(root, 'loop-agents/guardian');
    mkdirSync(snapDir, { recursive: true });
    writeFileSync(join(snapDir, 'stage-slots.json'), JSON.stringify({
      at: new Date(snapshotAt).toISOString(), stages: { review: { cap: 2 }, judge: { cap: 3 } },
    }));
  }
  return liveFleetRoom(root, NOW);
}

/** mock.module is process-global — the graph engine runs in the same process, so the scene must
 *  hand the real modules back before the engine's own machinery reads them again. */
export function restoreLiveModules() {
  mock.module(resolve(import.meta.dir, '../../../kit/resource-facts/index.js'), () => ({ ...realFactsMod }));
  mock.module(resolve(import.meta.dir, '../../../kit/gate-desk/live.js'), () => ({ ...realLiveMod }));
  mock.module(resolve(import.meta.dir, '../../../kit/gate-desk/judge-fleet.js'), () => ({ ...realJfMod }));
}

// Exercise the registered production body and supervisor, not reviewFleet directly. The registry,
// facts, snapshot and pending evidence are isolated on disk; owned hosts cannot start spot probes.
export async function workflowProof(root: string, interrupt = false) {
  const now = Date.now(), ledger = join(root, 'world.jsonl');
  const env = { HOME: root, XDG_CONFIG_HOME: join(root, 'config'), XDG_CACHE_HOME: join(root, 'cache'),
    ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_PHASE_OFF: '1',
    RESOURCE_FACTS_LEDGER: ledger, RESOURCE_FACTS_POLICY: join(root, 'policy.json'),
    ELANOUS_REVIEW_SLOT_ROOT: join(root, 'slots') };
  const saved = Object.keys(env).map(key => [key, process.env[key]] as const);
  Object.assign(process.env, env);
  restoreLiveModules();
  try {
    mkdirSync(root, { recursive: true });
    const hosts = ['proof-a', 'proof-b', 'proof-c'];
    writeFileSync(env.RESOURCE_FACTS_POLICY, JSON.stringify({ hosts: Object.fromEntries(hosts.map(host => [host, { paid: false }])) }));
    for (const host of hosts) {
      const added = writeHost({ op: 'add', host, by: 'GUARDIAN', health: 'ready', reason: 'SimKit',
        addTags: ['role:hand', 'role:review', 'role:gate', 'billing:owned', 'capability:userns'] }, { ledgerPath: ledger, now: new Date(now - 1) });
      if (added.result !== 'applied') throw Error('Host fixture refused: ' + added.why);
    }
    recordWorldEvents(hosts.map(host => ({ event: 'world-actor' as const, at: new Date(now).toISOString(), by: 'GUARDIAN',
      actor: { id: 'host:' + host, kind: 'host' as const, mode: 'owner' as const, host,
        meta: { ncpu: 32, load1: 0, loadAt: new Date(now).toISOString(), memAvailGb: 128, diskFreeMb: 65536 } } })), ledger);
    liveWriteRows(hosts.map(host => ({ host, row: { at: new Date(now).toISOString(), verdict: 'ready' as const,
      failed: [], passed: [...liveReadinessGate().contract!.checks.keys()], repoLagH: 0, kind: 'relay' as const } })), ledger, new Date(now));
    resetResourceFactsCache();
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    writeFileSync(join(root, 'land-graph/ledger.jsonl'), '');
    const butler = join(root, 'loop-agents/judge-butler');
    const guardian = join(root, 'loop-agents/guardian');
    mkdirSync(butler, { recursive: true }); mkdirSync(guardian, { recursive: true });
    const snapshot = (at: number) => writeFileSync(join(guardian, 'stage-slots.json'), JSON.stringify({ at: new Date(at).toISOString(), stages: { review: { cap: 0 }, judge: { cap: 0 } } }));
    const card = loadCard('review-loop');
    const ports = { memory: fileAgentMemory(root, card.id, card.supervisor), post: () => null, beat() {}, speak() {}, llm: null };
    const tick = async (at: number) => {
      writeFileSync(join(butler, 'last-tick.json'), JSON.stringify({ level: 'live', at: new Date(at).toISOString(),
        queue: [{ cell: 'CASE-1', lane: 'evidence', since: new Date(now - 60 * 60_000).toISOString() }],
        fleetGoals: [{ kind: 'sim-scene', params: { cell: 'CASE-1', world: 'supervisors', scene: 'SAMPLE', pr: '42', head: 'a'.repeat(40) } }] }));
      const body = await loadBody('review-loop', { stateRoot: root, card });
      return (await supervisorTick(card, body, ports, new Date(at))).report;
    };
    const line = 'REVIEW fleet unavailable for judge';
    for (let i = 0; i < 3; i++) {
      const at = now + i * 61_000;
      snapshot(at);
      const report = await tick(at);
      if (report.failed.length || !report.acted.some(row => row.includes('fleet-scale'))) throw Error('U1 shortage tick did not run: ' + JSON.stringify(report));
    }
    const before = failures(root).filter(row => row.line === line);
    if (before.length !== 1 || before[0]!.count !== 3 || liveDeskStore(root).list().some(job => job.kind === 'sim-scene'))
      throw Error('U1 repeated shortage not recorded three times: ' + JSON.stringify(before));
    if (interrupt) throw Error('U1 intentional cleanup probe');
    snapshot(now - 3 * 60 * 60_000);
    const recovered = await tick(now + 3 * 61_000);
    const after = failures(root).filter(row => row.line === line);
    const jobs = liveDeskStore(root).list().filter(job => job.kind === 'sim-scene');
    if (recovered.failed.length || !recovered.acted.some(row => row.includes('fleet-scale')) || after.length !== 1 || after[0]!.count !== 3 ||
      jobs.length !== 1 || jobs[0]!.params.cell !== 'CASE-1' || jobs[0]!.status !== 'queued')
      throw Error('C1 workflow did not recover without repeating judge shortage: ' + JSON.stringify({ acted: recovered.acted, failed: recovered.failed, count: after[0]?.count, jobs: jobs.map(job => ({ cell: job.params.cell, status: job.status })) }));
    await tick(now + 4 * 61_000);
    if (failures(root).filter(row => row.line === line)[0]?.count !== 3 || liveDeskStore(root).list().filter(job => job.kind === 'sim-scene').length !== 1)
      throw Error('C1 repeated recovered tick duplicated shortage or evidence job');
  } finally {
    for (const [key, value] of saved) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    resetResourceFactsCache();
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FAIL-STRUCT-F4B00A0F49D045828A12-1904-PROOF',
  title: 'An unreadable stage-slots snapshot no longer clips live fleets to zero; fresh caps still clip',
  async run(ctx) {
    const dir = mkdtempSync(join(ctx.universeRoot, 'fleet-room-'));
    try {
      // The existing gate check uses process-global Bun mocks. Use a fresh process so neither engine
      // can inherit them, and prove recovery after a thrown check in that same fresh process.
      const runner = join(dir, 'workflow-runner.ts');
      writeFileSync(runner, `import { workflowProof } from ${JSON.stringify(import.meta.path)};\n` +
        `import { existsSync } from 'node:fs';\n` +
        `const before = { ...process.env };\n` +
        `await workflowProof(${JSON.stringify(join(dir, 'workflow-interrupted'))}, true).then(() => { throw Error('E1 did not throw'); }, e => { if (!String(e).includes('U1 intentional cleanup probe')) throw e; });\n` +
        `if (existsSync(${JSON.stringify(join(dir, 'workflow-interrupted'))}) || ['HOME','XDG_CONFIG_HOME','XDG_CACHE_HOME','ELANOUS_STATE_DIR','ELANOUS_STATE_DIR_SOURCE','ELANOUS_PHASE_OFF','RESOURCE_FACTS_LEDGER','RESOURCE_FACTS_POLICY','ELANOUS_REVIEW_SLOT_ROOT'].some(k => before[k] !== process.env[k])) throw Error('E1 resources not restored');\n` +
        `try { await workflowProof(${JSON.stringify(join(dir, 'workflow'))}); } catch (e) { console.error('WORKFLOW_CHECK: ' + String(e)); process.exitCode = 1; }\n` +
        `if (existsSync(${JSON.stringify(join(dir, 'workflow'))})) throw Error('workflow folder not removed');\n`);
      const proc = Bun.spawn(['bun', 'run', runner], { stdout: 'pipe', stderr: 'pipe', env: { ...process.env, HOME: dir, XDG_CACHE_HOME: dir, XDG_CONFIG_HOME: dir } });
      const stderr = await new Response(proc.stderr).text();
      const exit = await proc.exited;
      if (exit !== 0) return { ok: false, reason: 'U1/C1 shipped workflow failed', diff: stderr.split('\n').find(line => line.startsWith('WORKFLOW_CHECK:')) ?? stderr.slice(-4000) };
      // C1-a fresh snapshot — the exact prior semantics: review cap 2 · judge cap 3.
      const fresh = await gateProof(join(dir, 'fresh'), NOW - 60_000);
      // C1-b stale snapshot — unreadable, not zero: both rooms pass through at their measured size.
      const stale = await gateProof(join(dir, 'stale'), STALE_AT);
      // C1-c no snapshot at all — the same pass-through.
      const absent = await gateProof(join(dir, 'absent'), null);
      ctx.recorder.event('fleet-1904.gate', { fresh, stale, absent });
      const ok = JSON.stringify(fresh) === JSON.stringify({ review: REAL_HOSTS.slice(0, 2), judge: REAL_HOSTS.slice(0, 3) })
        && JSON.stringify(stale) === JSON.stringify({ review: REAL_HOSTS, judge: REAL_HOSTS })
        && JSON.stringify(absent) === JSON.stringify({ review: REAL_HOSTS, judge: REAL_HOSTS });
      if (!ok) return { ok: false, reason: 'C1 snapshot-freshness gate mis-clips the live fleet rooms', diff: JSON.stringify({ fresh, stale, absent }) };
      return { ok: true };
    } finally { restoreLiveModules(); rmSync(dir, { recursive: true, force: true }); }
  },
}];
