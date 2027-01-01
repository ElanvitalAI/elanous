// Done when a synthetic host outage re-elects the captain, closes the failed
// worker's writer lease, and resumes its work without touching healthy leases.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { driveLiveOrgan, type LiveElanEnd } from '../../../kit/elan-organ/live.js';
import { captainFleetDoor } from '../../../kit/elan-organ/live-wiring.js';
import { runOrganTick } from '../../../kit/elan-organ/store.js';
import { runUnionVerification } from '../../../kit/elan-organ/union-live.js';
import { readReceiptRows } from '../../../kit/receipt/index.js';
import type { SubagentEnvelope } from '../../../worker/subagent-scale-out.js';
import { simWorldScenarios as unionScaleOut } from './union-scale-out.js';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parse } from 'yaml';
import { emptyBoard, organTick, parseOrganSpec, withVerbCalls, type OrganFacts, type OrganTickDeps } from '../../../kit/elan-organ/index.js';
import { shippedVerbCatalog } from '../../../graph-runner/verb-catalog.js';
import { activeLease, fileLeaseStore, foldLeases, recordLeaseReceipt, writerLeaseSilenceMin } from '../../../nexus/cell-writer-lease.js';
import { assignWork, loadAssignPolicy } from '../../../worker/assign.js';
import type { WorkerProfile } from '../../../worker/profile.js';
import type { SimWorldScenario } from '../types.js';

interface CrossHostWorldFacts {
  readonly startedAt: string;
  readonly hosts: readonly [string, string];
  readonly workers: readonly { readonly id: string; readonly host: string }[];
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-ORGAN-CROSS-HOST',
  title: 'A host outage re-elects the organ captain and reclaims its worker lease',
  run: crossHostRun(false),
}, {
  id: 'M5-CROSS-HOST-LEASE-RECLAIM',
  title: 'An expired writer moves once to another host despite an incomplete census',
  run: ctx => comprehensiveRun(ctx),
}];

type Check = { part: string; event: string; expect: unknown; observed: unknown };

/** Exercise the shipped live assignment door and aggregate every cell obligation. */
const comprehensiveRun: SimWorldScenario['run'] = async ctx => {
  const checks: Check[] = [];
  const world = parse(readFileSync(new URL('./elan-organ-cross-host.facts.yaml', import.meta.url), 'utf8')) as CrossHostWorldFacts;
  const [failedHost, healthyHost] = world.hosts;
  const declaration = new URL('../../../../graphs/loop-agents/_organs/land-repair/organ.yaml', import.meta.url);
  const parsed = parseOrganSpec(readFileSync(declaration, 'utf8'));
  const policy = loadAssignPolicy();
  if (!parsed.spec || parsed.spec.level !== 'live' || !policy) return { ok: false, diff: 'Live scene setup: expected live declaration and assignment policy, observed missing or invalid setup' };
  const spec = withVerbCalls(parsed.spec, shippedVerbCatalog().catalog);
  const root = join(ctx.universeRoot, 'live-expiry');
  const liveLeases = fileLeaseStore(join(root, 'leases.jsonl'));
  let clock = Date.parse(world.startedAt); let sleeps = 0; let starts = 0;
  let late: ((end: LiveElanEnd) => void) | undefined;
  const key = (lease: string) => `organ:${spec.id}:scene:${lease}`;
  const parts = { policy, store: liveLeases, silenceMin: 10, now: () => clock };
  const live = await driveLiveOrgan({ spec, units: ['one', 'two', 'three'].map(id => ({ id, goal: id })), maxTicks: 5, tickEveryMs: 1 }, {
    door: captainFleetDoor(parts, 'SC1344', key, healthyHost, spec.id),
    start: async () => {
      const index = ++starts;
      return { elan: `body-${index}`, body: `body-${index}`, host: index === 1 ? failedHost : healthyHost,
        done: new Promise<LiveElanEnd>(resolve => { if (index === 1) late = resolve; }) };
    },
    brainOf: () => ({ declared: null, grade: null, route: 'test', family: 'codex', channel: 'native', model: 'test', skipped: [] }),
    tick: (facts, at, deps) => runOrganTick(spec, root, facts, at, deps, deps.ownerGeneration, deps.ownerPhase),
    emit: () => {}, now: () => new Date(clock), sleep: async () => {
      if (sleeps++ === 0) {
        clock += 11 * 60_000;
        for (const row of [...foldLeases(liveLeases.read()).values()].slice(1)) recordLeaseReceipt(liveLeases, { version: row.version, cell: row.cell, seat: row.seat, receipt: 'healthy', nowMs: clock });
      } else if (liveLeases.read().some(row => row.assignment?.worker === 'body-1' && row.endedAt)) {
        late?.({ verdict: 'done', reason: 'late', artifacts: [] });
      }
    },
  });
  const finalRows = [...foldLeases(liveLeases.read()).values()];
  checks.push(
    { part: 'C1.1', event: 'silent member lease reclaim', expect: [['slot-1'], ['body-1']], observed: [live.released, finalRows.filter(row => row.endedAt).map(row => row.assignment?.worker)] },
    { part: 'C1.2', event: 'cross-host replacement', expect: [['slot-4', ['one'], 'body-4', healthyHost]], observed: live.moves.filter(move => move.kind === 'resplit').map(move => [move.slot, move.units, finalRows.find(row => row.assignment?.worker === 'body-4')?.assignment?.worker, finalRows.find(row => row.assignment?.worker === 'body-4')?.assignment?.host]) },
  );
  // Existing scene remains a required guard, including healthy leases and late receipts.
  const legacy = await crossHostRun(true)({ ...ctx, universeRoot: join(ctx.universeRoot, 'legacy') });
  checks.push({ part: 'C1.guard', event: 'existing expiry guards', expect: 'pass', observed: legacy.ok ? 'pass' : legacy.diff });
  const outcomes: unknown[] = [];
  for (const [index, name] of [[1, 'host'], [2, 'spot'], [3, 'partial'], [4, 'lesson']] as const) {
    try {
      const outcome = await unionScaleOut[index]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, name) });
      outcomes[index] = outcome.ok ? 'pass' : outcome.diff;
    } catch (error) { outcomes[index] = String(error); }
  }
  const target = `slot-${ctx.seed % 5 + 1}`;
  const autopsyExpected = Array.from({ length: 5 }, (_, i) => { const slot = `slot-${i + 1}`; return [slot, slot === target ? [['research-autopsy', 'autopsy', 1, 'recover']] : []]; });
  let autopsyObserved: unknown;
  try {
    autopsyObserved = Array.from({ length: 5 }, (_, i) => {
      const slot = `slot-${i + 1}`;
      const saved = JSON.parse(readFileSync(join(ctx.universeRoot, 'partial', 'graph-runs', 'organ-land-repair', `${slot}.json`), 'utf8')) as { unitCalls?: { node: string; unit: string; version: number; exit: string }[] };
      return [slot, (saved.unitCalls ?? []).filter(call => call.unit === 'autopsy').map(call => [call.node, call.unit, call.version, call.exit])];
    });
  } catch (error) { autopsyObserved = String(error); }
  checks.push(
    { part: 'E1.1', event: 'host loss captain re-election', expect: 'pass', observed: outcomes[1] },
    { part: 'E1.2', event: 'host loss lease reclaim', expect: 'pass', observed: outcomes[1] },
    { part: 'E1.3', event: 'spot preemption re-lease', expect: 'pass', observed: outcomes[2] },
    { part: 'E1.4', event: 'partial failure autopsy at version 1', expect: ['pass', autopsyExpected], observed: [outcomes[3], autopsyObserved] },
    { part: 'E1.5', event: 'repeated failure lesson', expect: 'pass', observed: outcomes[4] },
  );
  const runId = `union-goal-1-${ctx.seed}`;
  const unionRoot = join(ctx.universeRoot, 'union-goal-1');
  let pid = 0;
  const answer = (env: SubagentEnvelope, host: string) => ({ ok: true, output: [runId, env.argv!.at(-1), createHash('sha256').update(host).digest('hex'), ++pid].join('|') });
  const union = await runUnionVerification(unionRoot, {
    localCeiling: 5,
    hosts: () => world.hosts.map((name, i) => ({ name, target: 'child-harness', online: true, freeSlots: 5 - i })),
    runLocal: async env => answer(env, healthyHost), runRemote: async (env, host) => answer(env, host),
  }, runId);
  let receipts: { runId: string; status: string }[] = [];
  try { receipts = [...readReceiptRows<{ runId: string; status: string }>(join(unionRoot, 'union-receipts.jsonl'))]; }
  catch { /* A missing or unreadable receipt is reported by U1.3 below. */ }
  checks.push(
    { part: 'U1.1', event: 'union members', expect: 5, observed: union.members },
    { part: 'U1.2', event: 'union hosts', expect: 2, observed: union.hosts },
    { part: 'U1.3', event: 'union receipt', expect: [[runId, 'PASS']], observed: receipts.map(row => [row.runId, row.status]) },
    { part: 'U1.4', event: 'no shadow mode', expect: ['live', []], observed: [spec.level, live.moves.filter(move => move.shadow).map(move => move.kind)] },
  );
  return checkCell(checks);
};

export function checkCell(checks: readonly Check[]): { ok: true } | { ok: false; diff: string } {
  const failures: string[] = [];
  for (const check of checks) if (!isDeepStrictEqual(check.observed, check.expect)) failures.push(`${check.part} ${check.event}: expected ${JSON.stringify(check.expect)}, observed ${JSON.stringify(check.observed)}`);
  return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
}

function crossHostRun(expiry: boolean, hostChecks: false | 'host' | 'spot' = false): SimWorldScenario['run'] {
  return async ctx => {
    if (expiry) {
      const hostResult = await crossHostRun(false, 'host')(ctx);
      if (!hostResult.ok) return hostResult;
      const spotResult = await crossHostRun(false, 'spot')(ctx);
      if (!spotResult.ok) return spotResult;
    }
    const world = parse(readFileSync(new URL('./elan-organ-cross-host.facts.yaml', import.meta.url), 'utf8')) as CrossHostWorldFacts;
    const [failedHost, healthyHost] = world.hosts;
    const declaration = new URL('../../../../graphs/loop-agents/_organs/land-repair/organ.yaml', import.meta.url);
    const parsed = parseOrganSpec(readFileSync(declaration, 'utf8'));
    if (!parsed.spec || parsed.spec.level !== 'live') return { ok: false, diff: 'Expected a live land-repair declaration' };
    const spec = withVerbCalls(parsed.spec, shippedVerbCatalog().catalog);
    const policy = loadAssignPolicy();
    if (!policy) return { ok: false, diff: 'Worker assignment policy is unavailable' };
    const leases = fileLeaseStore(join(ctx.universeRoot, hostChecks ? `writer-leases-${hostChecks}-check.jsonl` : 'writer-leases.jsonl'));
    const silenceMin = writerLeaseSilenceMin();
    let now = Date.parse(world.startedAt);
    let hosts: NonNullable<OrganFacts['hosts']> = { [failedHost]: 'up', [healthyHost]: 'up' };
    const workers: WorkerProfile[] = world.workers.map(({ id, host }) => ({
      id, host, body: 'hand', seat: id, brain: null, area: null, state: 'idle',
      cell: null, heartbeatAt: now, stalled: false, parent: null,
    }));
    const placement = Object.fromEntries([
      ['convener', failedHost], ['doctor', healthyHost], ...world.workers.map(w => [w.id, w.host] as const),
    ]);
    const pending = ['unit-one', 'unit-two', 'unit-three'].map(id => ({ id, since: world.startedAt }));
    const bodies: Record<string, 'down'> = {};
    const facts = (): OrganFacts => ({ pending, hands: null, hosts, bodies, placement, members: { convener: 'up', doctor: 'up' } });
    const releases: string[] = [];
    const wakes: string[] = [];
    const assign: NonNullable<OrganTickDeps['assign']> = async need => {
      const profiles = workers.map(w => (w.host && hosts[w.host] === 'down') || bodies[w.id] ? { ...w, state: 'failed' as const } : w);
      const result = await assignWork({
        target: { goal: need.units?.join(', ') ?? need.lease, key: need.lease },
        owner: spec.id, door: 'door', via: 'wake',
      }, {
        policy, leases, silenceMin, now: () => now,
        census: () => ({
          profiles, sourceErrors: expiry && hosts[failedHost] === 'down' ? ['Host census unavailable'] : [],
          assignable: profiles.filter(w => w.state === 'idle' && !need.exclude.includes(w.id)),
        }),
        backends: { wake: w => { wakes.push(w.id); return { ok: true, worker: w.id }; } },
      });
      releases.push(...result.released.map(row => row.why));
      for (const { lease, why } of result.released) ctx.recorder.event('lease.reclaimed', { lease, why });
      return result.ok ? result.worker : null;
    };
    const first = await organTick(spec, null, facts(), emptyBoard(), new Date(now), { assign });
    const before = [...foldLeases(leases.read()).values()];
    ctx.recorder.event('organ.placed', { captain: first.state.captain, leases: before });
    if (first.state.captain?.key !== 'convener' ||
        !isDeepStrictEqual(before.map(row => row.assignment?.host), [failedHost, healthyHost, healthyHost])) {
      return { ok: false, diff: 'The initial captain and writer leases must span both hosts' };
    }

    const [lost, ...healthy] = before;
    if (!lost) return { ok: false, diff: 'Missing initial writer' };
    wakes.length = 0;
    if (expiry) {
      // The exact silence boundary still belongs to the original writer.
      now += silenceMin * 60_000;
      if (!activeLease(leases.read(), lost.version, lost.cell, now, silenceMin)) {
        return { ok: false, diff: 'Writer expired early' };
      }
      for (const [index, row] of healthy.entries()) {
        const renewed = recordLeaseReceipt(leases, { ...row, receipt: row.cell, nowMs: now });
        if (!renewed) return { ok: false, diff: 'Surviving writer could not renew' };
        healthy[index] = renewed;
      }
      now += 1;
    } else {
      now += policy.goneGraceMin * 60_000 + 1;
    }
    if (hostChecks === 'spot') bodies[lost.assignment!.worker!] = 'down';
    else hosts = { ...hosts, [failedHost]: 'down' };
    ctx.recorder.event(hostChecks === 'spot' ? 'body.down' : 'host.down', { host: failedHost, at: new Date(now).toISOString() });
    const recovered = await organTick(spec, first.state, facts(), first.board, new Date(now), { assign });
    const rows = leases.read();
    const after = [...foldLeases(rows).values()];
    const replacement = after.find(row => row.cell === lost.cell);
    const closed = rows.filter(row => row.endedAt);
    ctx.recorder.event('organ.recovered', { captain: recovered.state.captain, moves: recovered.moves, leases: after });

    // Identify each expiry obligation before the legacy combined guard can hide it.
    if (expiry) {
      const replayForChecks = await organTick(spec, recovered.state, facts(), recovered.board, new Date(now), { assign });
      const checks = [
        { part: 'C1.1', event: 'synthetic lease expiry', expect: [[lost.cell, lost.seat]], observed: leases.read().filter(row => row.endedAt).map(row => [row.cell, row.seat]) },
        { part: 'C1.2', event: 'synthetic lease expiry', expect: [['slot-1', world.workers[3]?.id, healthyHost, ['unit-one']]],
          observed: [...recovered.moves, ...replayForChecks.moves].filter(move => move.kind === 'rebind').map(move => [move.slot, move.body, replacement?.assignment?.host, move.units]) },
      ];
      for (const check of checks) {
        if (!isDeepStrictEqual(check.observed, check.expect)) {
          return { ok: false, diff: `${check.part} ${check.event}: expected ${JSON.stringify(check.expect)}, observed ${JSON.stringify(check.observed)}` };
        }
      }
    }

    // The existing role order prefers a running repairer. On rebind the repaired
    // slot may be elected again, now served by the reserve on the surviving host.
    const captainSlot = recovered.state.slots.find(slot => slot.id === recovered.state.captain?.key);
    if (hostChecks === 'spot') {
      const check = { part: 'E1.3', event: 'spot preemption re-lease', expect: [[lost.cell, lost.seat, world.workers[3]?.id, ['unit-one']]], observed: recovered.moves.filter(move => move.kind === 'rebind').map(move => [replacement?.cell, closed[0]?.seat, replacement?.assignment?.worker, move.units]) };
      if (!isDeepStrictEqual(check.observed, check.expect)) return { ok: false, diff: `${check.part} ${check.event}: expected ${JSON.stringify(check.expect)}, observed ${JSON.stringify(check.observed)}` };
      return { ok: true };
    }
    if (hostChecks === 'host') {
      const checks = [
        { part: 'E1.2', event: 'host loss lease reclaim', expect: [[lost.cell, lost.seat]], observed: closed.map(row => [row.cell, row.seat]) },
        { part: 'E1.1', event: 'host loss re-election', expect: [1, healthyHost], observed: [recovered.state.stats.reelections, captainSlot?.body && placement[captainSlot.body]] },
      ];
      for (const check of checks) {
        if (!isDeepStrictEqual(check.observed, check.expect)) {
          return { ok: false, diff: `${check.part} ${check.event}: expected ${JSON.stringify(check.expect)}, observed ${JSON.stringify(check.observed)}` };
        }
      }
    }
    if (recovered.state.stats.reelections !== 1 || !captainSlot?.body || placement[captainSlot.body] !== healthyHost) {
      return { ok: false, diff: 'The captain must be re-elected on the surviving host' };
    }
    if (!isDeepStrictEqual(closed.map(row => [row.cell, row.seat]), [[lost.cell, lost.seat]]) ||
        replacement?.assignment?.worker !== world.workers[3]?.id || replacement?.endedAt ||
        !recovered.moves.some(move => move.kind === 'rebind' && move.slot === 'slot-1' && move.units?.join() === 'unit-one')) {
      return { ok: false, diff: 'The door must close the failed writer lease and resume its unit with the reserve' };
    }
    if (!healthy.every(row => isDeepStrictEqual(activeLease(rows, row.version, row.cell, now, silenceMin), row))) {
      return { ok: false, diff: 'Healthy writer leases must remain unchanged' };
    }
    if (expiry) {
      const replay = await organTick(spec, recovered.state, facts(), recovered.board, new Date(now), { assign });
      const moves = [...recovered.moves, ...replay.moves].filter(move => move.kind === 'rebind');
      if (!isDeepStrictEqual(releases, ['lease-expired']) || moves.length !== 1 ||
          !isDeepStrictEqual(wakes, [replacement.assignment?.worker]) || replacement.assignment?.host !== healthyHost ||
          !isDeepStrictEqual(leases.read(), rows)) {
        return { ok: false, diff: 'Expected one expiry, one cross-host wake and no duplicate on replay' };
      }
      const receipt = recordLeaseReceipt(leases, { ...replacement, receipt: 'unit-one', nowMs: now });
      if (!receipt || recordLeaseReceipt(leases, { ...lost, receipt: 'late', nowMs: now })) {
        return { ok: false, diff: 'Only the replacement may acknowledge the unit' };
      }
      ctx.recorder.event('organ.reassigned', { receipt, releases, wakes });
      const edgeCases = [
        { part: 'E1.4', event: 'partial fanout autopsy and member outcomes', scene: unionScaleOut[3]! },
        { part: 'E1.5', event: 'repeated failure lesson applied', scene: unionScaleOut[4]! },
      ];
      for (const edge of edgeCases) {
        try {
          const outcome = await edge.scene.run({ ...ctx, universeRoot: join(ctx.universeRoot, edge.part) });
          if (!outcome.ok) return { ok: false, diff: edge.part === 'E1.5'
            ? `${edge.part} ${edge.event}: expected two subagent failures, then hand for part-c and warm lesson recall; observed ${outcome.diff}`
            : `${edge.part} ${edge.event}: expected one failed member diagnosed and four unaffected, observed ${outcome.diff}` };
          if (edge.part === 'E1.4') {
            const expectedSlot = `slot-${ctx.seed % 5 + 1}`;
            const records = Array.from({ length: 5 }, (_, i) => {
              const slot = `slot-${i + 1}`;
              const saved = JSON.parse(readFileSync(join(ctx.universeRoot, edge.part, 'graph-runs', 'organ-land-repair', `${slot}.json`), 'utf8')) as { unitCalls?: { node: string; unit: string; version: number; exit: string }[] };
              return [slot, (saved.unitCalls ?? []).filter(call => call.unit === 'autopsy').map(call => [call.node, call.unit, call.version, call.exit])];
            });
            const expected = Array.from({ length: 5 }, (_, i) => {
              const slot = `slot-${i + 1}`;
              return [slot, slot === expectedSlot ? [['research-autopsy', 'autopsy', 1, 'recover']] : []];
            });
            if (!isDeepStrictEqual(records, expected)) return { ok: false, diff: `${edge.part} autopsy record by member: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(records)}` };
          }
        } catch (error) {
          return { ok: false, diff: `${edge.part} ${edge.event}: expected success, observed ${String(error)}` };
        }
      }
      const runId = `union-goal-1-${ctx.seed}`;
      const root = join(ctx.universeRoot, 'union-goal-1');
      let pid = 0;
      const answer = (env: SubagentEnvelope, host: string) => ({
        ok: true, output: [runId, env.argv!.at(-1), createHash('sha256').update(host).digest('hex'), ++pid].join('|'),
      });
      const union = await runUnionVerification(root, {
        localCeiling: 5,
        hosts: () => world.hosts.map((name, i) => ({ name, target: 'child-harness', online: true, freeSlots: 5 - i })),
        runLocal: async env => answer(env, healthyHost),
        runRemote: async (env, host) => answer(env, host),
      }, runId);
      const receipts = readReceiptRows<{ runId: string; status: string }>(join(root, 'union-receipts.jsonl'));
      const unionChecks = [
        { part: 'U1.1', event: 'union goal 1 members', expect: 5, observed: union.members },
        { part: 'U1.2', event: 'union goal 1 hosts', expect: 2, observed: union.hosts },
        { part: 'U1.3', event: 'union goal 1 receipt', expect: [[runId, 'PASS']], observed: receipts.map(row => [row.runId, row.status]) },
      ];
      for (const check of unionChecks) {
        if (!isDeepStrictEqual(check.observed, check.expect)) {
          return { ok: false, diff: `${check.part} ${check.event}: expected ${JSON.stringify(check.expect)}, observed ${JSON.stringify(check.observed)}` };
        }
      }
    }
    return { ok: true };
  };
}
