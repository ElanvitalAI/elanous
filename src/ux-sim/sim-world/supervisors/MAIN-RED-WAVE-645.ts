import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeCapsuleRamp, nodePlace, readLedger, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { scheduled } from '../../../kit/fleet-conductor/subagent-scheduler.js';
import { runCapsuleRamp } from '../../../kit/fleet-conductor/capsule-ramp.js';
import { executionYield } from '../../../kit/fleet-conductor/execution-yield.js';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { resetOpsValuesMemo, resolveOpsValues } from '../../../kit/ops-values/reader.js';
import { opsLedgerPath, OpsValueStore } from '../../../kit/ops-values/store.js';
import { simWorldScenarios as original } from '../fleet/fleet-capsule-share-ramp-keys.js';
import type { SimWorldScenario } from '../types.js';

const now = new Date('2026-12-22T12:00:00Z');
const key = 'fleet-conductor.yaml#yield.capsule_share';
const rampKey = (name: string) => `fleet-conductor.yaml#yield.capsule_ramp.${name}`;
const dirOf = (root: string) => join(root, 'loop-agents', 'fleet-conductor');
function seed(root: string, outputs: number) {
  const batch = (path: 'capsule' | 'mission', count: number) => ({ at: now.toISOString(), finishedAt: now.toISOString(), executionPath: path, hostClass: 'local' as const,
    goalKinds: Object.fromEntries(Array.from({ length: 40 }, (_, n) => [`${path}-${n}`, 'implement'])),
    produced: Object.fromEntries(Array.from({ length: count }, (_, n) => [`${path}-${n}`, `pr:${path}-${n}`])) });
  const batches = { capsule: batch('capsule', outputs), mission: batch('mission', 20) };
  mkdirSync(dirOf(root), { recursive: true });
  writeFileSync(join(dirOf(root), 'ledger.json'), JSON.stringify({ goals: {}, batches }));
  return executionYield(Object.values(batches), now.toISOString());
}
const tick = (root: string) => { resetOpsValuesMemo(); return nodeCapsuleRamp({ dir: dirOf(root), now,
  policy: loadFleetConductorPolicy(undefined, root), runId: 'repair' }); };
const set = (root: string, name: string, value: number) => setOpsValue({ key: name, value, by: 'OP', why: 'MAIN-RED-WAVE-645 boundary proof' }, { stateRoot: root, now });

// Real placement entry, real persisted batches; ports replace only external worker I/O.
function placement(root: string, source: string, preferred: 'mission' | 'capsule') {
  const dir = dirOf(root), policy = loadFleetConductorPolicy(undefined, source);
  mkdirSync(dir, { recursive: true });
  const goals: Record<string, GoalRow> = {};
  for (let n = 0; n < 20; n++) { const id = `CELL-${n}`; goals[id] = { id, title: id, version: 'sim', kind: 'implement', world: 'fleet', priority: 'P0',
    route: 'goal', done: '', why: '', status: 'verified', attempts: 0, at: now.toISOString(), triedHosts: [], goal: `Implement ${id}; commit and open a PR.` }; }
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {} }));
  writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'repair', paths: { local: { implement: preferred }, spot: {} }, limited: {} }));
  const unexpected = () => { throw new Error('unexpected external port'); };
  const ports: ConductorPorts = { boards: unexpected, throughput: unexpected, boardList: unexpected, boardSet: unexpected, brain: unexpected,
    readBatch: unexpected, pregateStart: unexpected, pregatePoll: unexpected, prReady: unexpected, mail: unexpected, prView: () => null,
    hosts: () => Array.from({ length: 20 }, (_, n) => `fixture-worker-${n}`), preemptible: () => false,
    missionAvailable: () => ({ door: 'native', why: 'fixture authenticated' }), accountPin: () => ({ account: null, why: 'sim' }),
    launch: () => ({ ok: true, detail: 'started' }), launchMission: () => ({ ok: true, id: 'fixture-mission' }) };
  const deps = { dir, policy, now, ports, runId: 'repair' };
  nodePlace(deps);
  const batches = Object.values(readLedger(deps).batches);
  return { capsule: batches.filter(b => b.executionPath === 'capsule').reduce((n, b) => n + b.goals.length, 0),
    total: batches.reduce((n, b) => n + b.goals.length, 0) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'MAIN-RED-WAVE-645', title: 'Ramp direction, door boundaries and restart receipts through real nodes', async run(ctx) {
  const prior = await original[0]!.run(ctx);
  if (!prior.ok) return prior;
  const checks: Record<string, boolean> = {};
  for (const preferred of ['mission', 'capsule'] as const) for (const [name, outputs, expected] of [['up', 18, 2], ['down', 6, 1]] as const) {
    const root = join(ctx.universeRoot, `${preferred}-${name}`); seed(root, outputs);
    if (name === 'down' && !(await set(root, key, 0.1)).ok) throw new Error('down fixture set refused');
    const before = placement(join(root, 'before'), root, preferred);
    const move = await tick(root);
    const after = placement(join(root, 'after'), root, preferred);
    // 20 real draws: .05 -> .1 = 1 -> 2; .1 -> .05 = 2 -> 1, under either prior preference.
    checks[`${preferred}-${name}`] = before.total === 20 && after.total === 20 && before.capsule === (name === 'up' ? 1 : 2) && after.capsule === expected && move.move === name;
  }
  const subagent = join(ctx.universeRoot, 'subagent'); seed(subagent, 18);
  const goal: GoalRow = { id: 'SMALL', title: 'small edit', version: 'sim', kind: 'implement', world: 'fleet', priority: 'P0', route: 'goal',
    done: '', why: '', status: 'verified', attempts: 0, at: now.toISOString(), triedHosts: [], isolationTags: ['verb:make', 'size:small'],
    files: ['src/kit/fleet-conductor/execution-yield.ts', 'src/kit/fleet-conductor/graph-nodes.test.ts'], goal: 'Edit the named file and run the named test.' };
  const level = () => scheduled({ dir: dirOf(subagent), now, runId: 'repair', ports: {} as ConductorPorts,
    policy: loadFleetConductorPolicy(undefined, subagent) }, goal).level;
  const subagentOff = await set(subagent, 'fleet-conductor.yaml#yield.subagent_share', 0), beforeLevel = level();
  const subagentOn = await set(subagent, 'fleet-conductor.yaml#yield.subagent_share', 1);
  checks.subagentCeilingHeld = level() === 'L3';
  const ceiling = await set(subagent, 'capsule-isolation.yaml#capsule.isolation.max_subagent_level', 3), afterLevel = level();
  checks.subagentRead = ceiling.ok && subagentOff.ok && beforeLevel === 'L3' && subagentOn.ok && afterLevel === 'L2b';
  const boundary = join(ctx.universeRoot, 'boundary'); seed(boundary, 0);
  checks.lowerZero = (await set(boundary, rampKey('lower_ratio'), 0)).ok && loadFleetConductorPolicy(undefined, boundary).yield.capsuleRamp.lowerRatio === 0 && (await tick(boundary)).move === 'hold';
  const rejected = await set(boundary, rampKey('raise_ratio'), 0);
  checks.raiseZeroRefused = !rejected.ok && !!rejected.error && loadFleetConductorPolicy(undefined, boundary).yield.capsuleRamp.raiseRatio === 0.8;
  checks.raiseRead = (await set(boundary, rampKey('raise_ratio'), 0.6)).ok;
  seed(boundary, 13); checks.raiseRead &&= (await tick(boundary)).move === 'up';
  const thin = join(ctx.universeRoot, 'min-goals'); seed(thin, 18);
  checks.minGoalsRead = (await set(thin, rampKey('min_goals'), 41)).ok && (await tick(thin)).move === 'hold';
  const restart = join(ctx.universeRoot, 'restart'), segments = seed(restart, 18);
  let interrupted = false;
  try { await runCapsuleRamp({ dir: dirOf(restart), now, windowMin: 180, segments, yield: loadFleetConductorPolicy(undefined, restart).yield,
    door: { stateRoot: restart }, write: async (w, deps) => { const out = await setOpsValue(w, deps); if (!out.ok) throw new Error(out.error); throw new Error('crash after commit'); } }); }
  catch (e) { interrupted = String(e).includes('crash after commit'); }
  const resumed = await tick(restart);
  const store = OpsValueStore.open(restart)!;
  try { checks.restartOnce = interrupted && resumed.move === 'hold' && store.history(key, 100).filter(e => e.type === 'set').length === 1 && store.get(key)?.value === 0.1; }
  finally { store.close(); }
  const failed = join(ctx.universeRoot, 'refused'), failedSegments = seed(failed, 18);
  const refusal = await runCapsuleRamp({ dir: dirOf(failed), now, windowMin: 180, segments: failedSegments, yield: loadFleetConductorPolicy(undefined, failed).yield,
    door: { stateRoot: failed }, write: async () => ({ ok: false, error: 'fixture refusal' }) });
  checks.refusalVisibleAndRetry = refusal.error === 'fixture refusal' && !refusal.wrote && (await tick(failed)).wrote === true;
  const unread = join(ctx.universeRoot, 'unread'); seed(unread, 18);
  mkdirSync(join(unread, 'nexus'), { recursive: true }); writeFileSync(opsLedgerPath(unread), 'not sqlite');
  const unreadResult = await tick(unread).catch(error => ({ outcome: 'thrown', error: String(error) }));
  checks.unreadVisible = unreadResult.outcome === 'error' && String(unreadResult.error).includes('unreadable') && resolveOpsValues(unread).unreadable === true;
  ctx.recorder.event('main-red-wave-645', { checks, rejected, resumed, refusal, unreadResult });
  const failures = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name);
  return failures.length ? { ok: false, diff: `${failures.join(', ')} ${JSON.stringify({ subagentOff, subagentOn, beforeLevel, afterLevel })}` } : { ok: true };
} }];
