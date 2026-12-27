import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { createClassifyFailureHandler } from '../../../graph-runner/classify-failure-handler.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { shippedVerbCatalog } from '../../../graph-runner/verb-catalog.js';
import { organAggregateHandler, type OrganPart } from '../../../kit/elan-organ/aggregate.js';
import { loadWorkFrame, runOrganWork } from '../../../kit/elan-organ/graph.js';
import { emptyBoard, organTick, parseOrganSpec, withVerbCalls, type OrganFacts, type OrganTickDeps } from '../../../kit/elan-organ/index.js';
import { activeLease, fileLeaseStore, foldLeases, writerLeaseSilenceMin } from '../../../nexus/cell-writer-lease.js';
import { assignWork, goalCell, loadAssignPolicy } from '../../../worker/assign.js';
import type { BatchHost } from '../../../worker/fleet-batch.js';
import type { WorkerProfile } from '../../../worker/profile.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';
import { repeatedUnionFailure } from '../worker/elan-core.js';

type Event = 'goal' | 'host-loss' | 'spot' | 'partial';
const read = (file: string) => readFileSync(join(import.meta.dir, file), 'utf8');

function readWorld() {
  return parse(read('union-scale-out.facts.yaml')) as {
    capacity: Omit<BatchHost, 'hostname'>; startedAt: string; hosts: [string, string]; workers: { id: string; host: string }[];
  };
}
async function exercise(ctx: SimWorldScenarioContext, event: Event): Promise<SimWorldScenarioOutcome> {
  const world = readWorld();
  const [east, west] = world.hosts;
  const ask = `Repair union goal ${ctx.seed}`;
  const units = world.workers.slice(0, -1).map((_, i) => `part-${i}`);
  assert.equal(units.length, 5);
  const declaration = parse(read('../../../../graphs/loop-agents/_organs/land-repair/organ.yaml'));
  // Size only this synthetic formation. Exercise the first two shipped verbs per part.
  declaration.policies.repairers_max = units.length;
  const { spec: live, errors } = parseOrganSpec(JSON.stringify(declaration));
  assert.ok(live && live.level === 'live', errors.join(', '));
  const catalog = shippedVerbCatalog().catalog;
  const spec = withVerbCalls({ ...live, verbs: live.verbs.slice(0, 2) }, catalog);
  const policy = loadAssignPolicy();
  assert.ok(policy);
  const leases = fileLeaseStore(join(ctx.universeRoot, 'writers.jsonl'));
  const silenceMin = writerLeaseSilenceMin();
  let now = Date.parse(world.startedAt);
  const hosts: Record<string, 'up' | 'down'> = { [east]: 'up', [west]: 'up' };
  const bodies: Record<string, 'down'> = {};
  const placement = Object.fromEntries(world.workers.map(w => [w.id, w.host]));
  const facts: OrganFacts = {
    pending: units.map(id => ({ id, since: world.startedAt })), hands: null, hosts, bodies,
    placement: { ...placement, convener: east, doctor: west }, members: { convener: 'up', doctor: 'up' },
  };
  const assign: NonNullable<OrganTickDeps['assign']> = async need => {
    const profiles: WorkerProfile[] = world.workers.map(({ id, host }) => ({
      id, host, body: 'hand', seat: id, brain: null, area: null, cell: null, heartbeatAt: now,
      state: hosts[host] === 'down' || bodies[id] ? 'failed' : 'idle', stalled: false, parent: null,
    }));
    const result = await assignWork({
      target: { goal: need.units!.join(), key: need.lease }, owner: spec.id, door: 'door', via: 'wake',
    }, {
      policy, leases, silenceMin, now: () => now,
      census: () => ({ profiles, sourceErrors: [],
        assignable: profiles.filter(w => w.state === 'idle' && !need.exclude.includes(w.id)) }),
      backends: { wake: w => ({ ok: true, worker: w.id }) },
    });
    return result.ok ? result.worker : null;
  };
  const first = await organTick(spec, null, facts, emptyBoard(), new Date(now), { assign });
  const slots = first.state.slots;
  const before = [...foldLeases(leases.read()).values()];
  ctx.recorder.event('union.formed', { ask, slots, before });
  assert.equal(first.state.captain?.key, 'convener');
  assert.equal(slots.length, 5);
  assert.equal(before.length, 5);
  assert.deepEqual(new Set(before.map(l => l.assignment?.host)), new Set(world.hosts));
  assert.deepEqual(new Set(slots.map(s => s.body)), new Set(world.workers.slice(0, -1).map(w => w.id)));

  if (event === 'host-loss' || event === 'spot') {
    const lost = event === 'host-loss' ? slots.find(s => placement[s.body!] === east)! : slots[1 + ctx.seed % 4]!;
    if (event === 'host-loss') hosts[east] = 'down';
    else bodies[lost.body!] = 'down';
    now += policy.goneGraceMin * 60_000 + 1;
    const after = await organTick(spec, first.state, facts, first.board, new Date(now), { assign });
    const rows = leases.read();
    ctx.recorder.event('union.recovery', { event, moves: after.moves, rows });
    assert.equal(after.state.stats.reelections, event === 'host-loss' ? 1 : 0);
    if (event === 'host-loss') {
      const captain = after.state.slots.find(s => s.id === after.state.captain?.key);
      assert.equal(placement[captain!.body!], west);
    } else assert.equal(after.state.captain?.key, 'convener');
    assert.deepEqual(rows.filter(r => r.endedAt).map(r => r.cell), [goalCell(lost.id).id]);
    const reserve = world.workers.at(-1)!.id;
    for (const row of before) {
      const current = activeLease(rows, row.version, row.cell, now, silenceMin);
      if (row.cell === goalCell(lost.id).id) assert.equal(current?.assignment?.worker, reserve);
      else assert.deepEqual(current, row);
    }
    const rebound = after.moves.filter(m => m.kind === 'rebind');
    assert.deepEqual(rebound.map(m => [m.slot, m.body, m.units]), [[lost.id, reserve, lost.units]]);
    return { ok: true };
  }

  const target = slots[ctx.seed % slots.length]!.id;
  const parts: OrganPart[] = [];
  const diagnoses: string[] = [];
  assert.equal(loadWorkFrame().frame?.autopsyCall, 'autopsy@1');
  const work = async ({ id, units }: Pick<typeof slots[number], 'id' | 'units'>) => {
    let attempts = 0;
    const result = await runOrganWork({
      spec, catalog, root: ctx.universeRoot, runId: id, input: { ask, context: { units } },
      supervisorUp: true, handlers: {}, classify: createClassifyFailureHandler(),
      recover: async () => ({ ok: true, outcome: 'ok', result: {}, evidence: {} }),
      runBash: async command => {
        const research = command.includes('verbs/research.ts');
        assert.ok(research || command.includes('verbs/watch.ts'));
        const fail = research && ++attempts === 1 && event === 'partial' && id === target;
        const output = fail ? { outcome: 'failed', result: { error: 'offline' }, evidence: { failureClass: 'transient-net' } }
          : { outcome: 'done', result: research ? { facts: ['ready'], sources: [id] } : { met: true }, evidence: { method: 'sim' } };
        return { exitCode: 0, stdout: JSON.stringify(output) + '\n', stderr: '' };
      },
    });
    ctx.recorder.event('union.part', { slot: id, path: result.path });
    assert.equal(result.outcome, 'done', result.path.join(' '));
    if (result.path.includes('research-autopsy')) diagnoses.push(id);
    const retried = event === 'partial' && id === target;
    assert.equal(attempts, retried ? 2 : 1);
    assert.deepEqual(result.edits.map(e => e.route), retried ? ['recover'] : []);
    const host = before.find(l => l.cell === goalCell(id).id)?.assignment?.host;
    assert.ok(host, `missing assigned host for ${id}`);
    parts.push({ part: id, units, host, outcome: result.outcome, evidence: [result.runId], files: [], base: null });
    return result;
  };
  const workResults = Object.fromEntries(await Promise.all(slots.map(async slot => [slot.id, await work(slot)])));
  const completed = await organTick(spec, first.state, { ...facts, workResults }, first.board, new Date(now), { assign });
  assert.equal(completed.note?.taskElans, 5);
  assert.deepEqual(completed.note?.unitsLeft, []);
  assert.equal(parts.length, 5);
  assert.deepEqual(diagnoses, event === 'partial' ? [target] : []);
  const assignedHosts = [...new Set(parts.map(p => p.host).filter((h): h is string => !!h))].sort();
  const ledger = join(ctx.universeRoot, 'union.jsonl');
  const result = await runGraph(join(import.meta.dir, 'union-scale-out/aggregate.yaml'), { madeByUs: true,
    input: { ask, context: { parts, units, aggregate: spec.aggregate, ledger, host: assignedHosts.join(',') } },
    deps: { root: ctx.universeRoot, inProcessHandlers: { 'organ-aggregate': organAggregateHandler } }, quiet: true,
  });
  assert.deepEqual(result.path, ['aggregate', 'receipt', 'done']);
  const rows = readFileSync(ledger, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'PASS');
  assert.equal(rows[0].details.goal, ask);
  assert.deepEqual(rows[0].details.parts.flatMap((p: { units: string[] }) => p.units).sort(), units);
  assert.equal(rows[0].host, assignedHosts.join(','));
  assert.ok(rows[0].details.parts.length >= 5);
  const partHosts = new Set(rows[0].details.parts.map((p: { host?: string }) => p.host).filter(Boolean));
  assert.equal(partHosts.size, 2);
  assert.deepEqual(partHosts, new Set(world.hosts));
  const memberHosts = new Set((rows[0].details.aggregate?.members ?? []).map((m: { host?: string }) => m.host).filter(Boolean));
  assert.equal(rows[0].details.aggregate?.members?.length, 5);
  assert.deepEqual(memberHosts, new Set(world.hosts));
  ctx.recorder.event('union.receipt', { diagnoses, receipts: rows.length, hosts: [...partHosts].sort() });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'M5-UNION-SCALE-OUT-PACK', title: 'L1 Five members on two hosts deliver one receipt', run: ctx => exercise(ctx, 'goal') },
  { id: 'M5-UNION-HOST-LOSS', title: 'L2 Re-elect captain and reclaim the lost writer', run: ctx => exercise(ctx, 'host-loss') },
  { id: 'M5-UNION-SPOT', title: 'L2 Replace a preempted body on the same unit', run: ctx => exercise(ctx, 'spot') },
  { id: 'M5-UNION-PARTIAL', title: 'L2 Autopsy repairs only the failed part', run: ctx => exercise(ctx, 'partial') },
  { id: 'M5-UNION-LESSON', title: 'L2 Two identical failures change sibling and warm dispatch', run: ctx => {
    const world = readWorld();
    return repeatedUnionFailure(ctx, { ...world.capacity, hostname: world.hosts[0] });
  } },
];
