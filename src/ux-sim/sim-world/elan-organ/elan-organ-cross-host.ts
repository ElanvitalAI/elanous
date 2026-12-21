// Done when a synthetic host outage re-elects the captain, closes the failed
// worker's writer lease, and resumes its work without touching healthy leases.
import { readFileSync } from 'node:fs';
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
  run: crossHostRun(true),
}];

function crossHostRun(expiry: boolean): SimWorldScenario['run'] {
  return async ctx => {
    const world = parse(readFileSync(new URL('./elan-organ-cross-host.facts.yaml', import.meta.url), 'utf8')) as CrossHostWorldFacts;
    const [failedHost, healthyHost] = world.hosts;
    const declaration = new URL('../../../../graphs/loop-agents/_organs/land-repair/organ.yaml', import.meta.url);
    const parsed = parseOrganSpec(readFileSync(declaration, 'utf8'));
    if (!parsed.spec || parsed.spec.level !== 'live') return { ok: false, diff: 'Expected a live land-repair declaration' };
    const spec = withVerbCalls(parsed.spec, shippedVerbCatalog().catalog);
    const policy = loadAssignPolicy();
    if (!policy) return { ok: false, diff: 'Worker assignment policy is unavailable' };
    const leases = fileLeaseStore(join(ctx.universeRoot, 'writer-leases.jsonl'));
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
    const facts = (): OrganFacts => ({ pending, hands: null, hosts, placement, members: { convener: 'up', doctor: 'up' } });
    const releases: string[] = [];
    const wakes: string[] = [];
    const assign: NonNullable<OrganTickDeps['assign']> = async need => {
      const profiles = workers.map(w => w.host && hosts[w.host] === 'down' ? { ...w, state: 'failed' as const } : w);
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
    hosts = { ...hosts, [failedHost]: 'down' };
    ctx.recorder.event('host.down', { host: failedHost, at: new Date(now).toISOString() });
    const recovered = await organTick(spec, first.state, facts(), first.board, new Date(now), { assign });
    const rows = leases.read();
    const after = [...foldLeases(rows).values()];
    const replacement = after.find(row => row.cell === lost.cell);
    const closed = rows.filter(row => row.endedAt);
    ctx.recorder.event('organ.recovered', { captain: recovered.state.captain, moves: recovered.moves, leases: after });

    // The existing role order prefers a running repairer. On rebind the repaired
    // slot may be elected again, now served by the reserve on the surviving host.
    const captainSlot = recovered.state.slots.find(slot => slot.id === recovered.state.captain?.key);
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
    }
    return { ok: true };
  };
}
