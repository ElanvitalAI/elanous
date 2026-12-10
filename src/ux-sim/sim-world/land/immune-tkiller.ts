import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { readCases } from '../../../kit/case-ledger/index.js';
import { convergeEvents } from '../../../kit/immune/memory-ledger.js';
import { HOST_CASE_DOMAIN, planKill, readHostTreatmentEvents, runHostKillerPatrol, type KillerPolicy } from '../../../kit/immune/t-killer.js';
import type { Proc } from '../../../kit/reap/index.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const policies = join(repo, 'graphs/policies');
const nowMs = Date.parse('2026-12-09T05:00:00.000Z');
const hour = 3_600_000;
const proc = (pid: number, ppid: number, ageH: number, cpu: number, command: string): Proc => ({ pid, ppid, pgid: pid, ageMs: ageH * hour, cpu, command });

function load(): { policy: KillerPolicy; treg: unknown } {
  return { policy: parse(readFileSync(join(policies, 'immune-killer.yaml'), 'utf8')) as KillerPolicy, treg: parse(readFileSync(join(policies, 'immune.yaml'), 'utf8')) };
}

/** C1: an ownerless `bun test` past its cap → one exact-PID plan, undo line, one receipt; the healthy neighbours are untouched. */
function core(ctx: SimWorldScenarioContext): string | null {
  const procs = [
    proc(4101, 1, 12, 99, 'bun test src/kit/foo.test.ts'), // A1: launchd parent · 12 h · 99 %
    proc(4102, 1, 1, 99, 'bun test src/kit/bar.test.ts'), // young — inside the cap
    proc(4103, 1, 12, 2, 'bun test src/kit/idle.test.ts'), // idle — below min_cpu
    proc(4104, 1, 12, 99, 'node server.js'), // not a target shape
  ];
  const killCalls: number[][] = [];
  const stateRoot = join(ctx.universeRoot, 'tkiller-core');
  mkdirSync(stateRoot, { recursive: true });
  const r = runHostKillerPatrol({
    stateRoot, now: new Date(nowMs), by: 'GUARDIAN', host: 'sim-host', procs: () => procs, registry: () => [],
    kill: (_h, c) => { killCalls.push(c.map(x => x.pid)); return { killed: c.map(x => x.pid), skipped: [] }; },
  });
  const cases = readCases(stateRoot, HOST_CASE_DOMAIN);
  const events = readHostTreatmentEvents(stateRoot);
  const memory = convergeEvents(events, []);
  const ok = JSON.stringify(killCalls) === '[[4101]]' && r.killed.join() === '4101' && cases.length === 1 && cases[0]!.state === 'resolved'
    && events.length === 1 && events[0]!.treatment.target === '4101' && events[0]!.treatment.undo.length > 0
    && memory.length === 1 && memory[0]!.kind === 't-memory' && memory[0]!.key === 'host:host.orphan-long-runner:orphan-bun-test';
  return ok ? null : `core kill=${JSON.stringify(killCalls)} cases=${cases.length} events=${events.length} memory=${memory.length}`;
}

/** E1: a live owner → 0 kills ⊕ owner signal · a tolerated / parented process → 0 · the same target a 4th time → Treg stop. */
function edge(): string | null {
  const { policy, treg } = load();
  const old = proc(5101, 1, 12, 99, 'bun test a.test.ts');
  const owned = planKill({ procs: [old], registry: [{ host: 'sim-host', pid: 5101, pgid: 5101, cmd: 'bun test', at: new Date(nowMs - hour).toISOString(), ttlMs: 2 * hour, by: 'HAND-01' }], nowMs, policy, tregPolicy: treg, host: 'sim-host' });
  const parented = planKill({ procs: [proc(5000, 1, 30, 1, 'launcher'), { ...old, ppid: 5000 }], registry: [], nowMs, policy, tregPolicy: treg, host: 'sim-host' });
  const tolerated = planKill({ procs: [proc(5102, 1, 12, 99, '/usr/local/bin/bun test via tmux')], registry: [], nowMs, policy: { ...policy, killer: { ...policy.killer, tolerance_classes: [{ class: 'human-session', command: 'tmux' }] } }, tregPolicy: treg, host: 'sim-host' });
  const prior = [1, 2, 3].map(() => ({ target: '5101', action: 'kill-exact-pid' }));
  const storm = planKill({ procs: [old], registry: [], nowMs, policy, tregPolicy: treg, host: 'sim-host', priorInWindow: prior });
  const ok = owned.plans.length === 0 && owned.ownerSignals.length === 1 && owned.ownerSignals[0]!.owner === 'HAND-01'
    && parented.plans.length === 0 && parented.refused[0]?.reason === 'parent-alive'
    && tolerated.plans.length === 0 && tolerated.refused[0]?.reason === 'tolerated-target:human-session'
    && storm.plans.length === 0 && storm.stops.length === 1 && storm.stops[0]!.reason === 'repeat-limit';
  return ok ? null : `edge owned=${owned.plans.length}/${owned.ownerSignals.length} parented=${JSON.stringify(parented.refused)} tolerated=${JSON.stringify(tolerated.refused)} storm=${storm.stops.length}`;
}

/** U1 (test universe · synthetic antigen): a real double-forked (orphan) process whose argv reads `bun test <marker>` → planKill picks
 *  that exact PID → the kill port sends TERM to it → one receipt · the process is gone (no trace left). */
function universe(ctx: SimWorldScenarioContext): string | null {
  const dir = join(ctx.universeRoot, 'tkiller-event');
  const policyDir = join(dir, 'policies');
  mkdirSync(policyDir, { recursive: true });
  copyFileSync(join(policies, 'immune.yaml'), join(policyDir, 'immune.yaml'));
  copyFileSync(join(policies, 'immune-killer.yaml'), join(policyDir, 'immune-killer.yaml'));
  const marker = `immune-tkiller-${ctx.scenarioId}`;
  const out = spawnSync('bash', ['-c', `( exec -a "bun test ${marker}" sleep 300 </dev/null >/dev/null 2>&1 & echo $! )`], { encoding: 'utf8' }).stdout ?? '';
  const pid = Number(out.trim());
  if (!Number.isSafeInteger(pid) || pid <= 1) return `universe spawn=${out.trim()}`;
  const alive = (n: number) => { try { process.kill(n, 0); return true; } catch { return false; } };
  const stateRoot = join(dir, 'state');
  mkdirSync(stateRoot, { recursive: true });
  // the process-table port reports the real orphan as it reads after its cap (12 h · 99 %) — age and cpu are the only doubled facts
  const row: Proc = { pid, ppid: 1, pgid: pid, ageMs: 12 * hour, cpu: 99, command: `bun test ${marker}` };
  const r = runHostKillerPatrol({
    stateRoot, now: new Date(nowMs), by: 'GUARDIAN', host: 'sim-host', policyDir,
    procs: () => [row], registry: () => [],
    kill: (_h, c) => { const killed: number[] = []; for (const x of c) { try { process.kill(x.pid, 'SIGTERM'); killed.push(x.pid); } catch { /* gone */ } } return { killed, skipped: [] }; },
  });
  for (let i = 0; i < 20 && alive(pid); i++) spawnSync('sleep', ['0.1']);
  const left = alive(pid);
  if (left) process.kill(pid, 'SIGKILL');
  const events = readHostTreatmentEvents(stateRoot);
  const ok = r.killed.length === 1 && r.killed[0] === pid && !left && events.length === 1 && events[0]!.outcome === 'success';
  return ok ? null : `universe killed=${r.killed.join()} left=${left} events=${events.length}`;
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const fail = ctx.scenarioId === 'IMMUNE-TKILLER-EDGE' ? edge() : ctx.scenarioId === 'IMMUNE-TKILLER-EVENT' ? universe(ctx) : core(ctx);
  ctx.recorder.event('immune.tkiller', { scene: ctx.scenarioId, llmCalls: 0, ok: fail === null });
  return fail === null ? { ok: true } : { ok: false, reason: 'immune-tkiller-contract', diff: fail };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'IMMUNE-TKILLER', title: 'An ownerless long-running test process is killed by exact PID with one receipt', engines: ['graph'], run },
  { id: 'IMMUNE-TKILLER-EDGE', title: 'Owned, parented and tolerated processes are spared; a fourth repeat stops on Treg', engines: ['graph'], run },
  { id: 'IMMUNE-TKILLER-EVENT', title: 'A synthetic orphan in the test universe is killed through the real kill door', engines: ['graph'], run },
];
