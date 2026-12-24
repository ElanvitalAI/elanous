import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { OrganGenerationFenced, readOrganState, runOrganTick } from '../../../kit/elan-organ/store.js';
import { selectLiveOrganGeneration } from '../../../loop-agent/v5/elan-organ-run.js';
import { join } from 'node:path';
import { parse } from 'yaml';
import { driveLiveOrgan, emptyBoard, organTick, parseOrganSpec, type OrganFacts } from '../../../kit/elan-organ/index.js';
import type { SimWorldScenario } from '../types.js';

// Independent host observations must recover leadership even when the work source is unavailable.
// Observation: elect moves + captain history; basis: shipped captain order + host facts;
// recovery: one surviving captain, or null when no candidate is alive. Work stays paused.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-M5-CAPTAIN-REELECT-ON-HOST-LOSS-PROOF',
  title: 'Host loss elects one surviving captain while the work source is unavailable',
  async run(ctx) {
    const world = parse(readFileSync(join(import.meta.dir, '../elan-organ/union-scale-out.facts.yaml'), 'utf8')) as {
      startedAt: string; hosts: [string, string]; workers: { id: string; host: string }[];
    };
    const { spec: parsed, errors } = parseOrganSpec(readFileSync(join(import.meta.dir,
      '../../../../graphs/loop-agents/_organs/land-repair/organ.yaml'), 'utf8'));
    assert.ok(parsed, errors.join(', '));
    const spec = parsed;
    assert.equal(spec.level, 'live');
    const [lostHost, survivorHost] = world.hosts;
    const hosts: Record<string, 'up' | 'down'> = { [lostHost]: 'up', [survivorHost]: 'up' };
    const facts: OrganFacts = {
      pending: world.workers.slice(0, spec.form.unitsAtLeast).map(w => ({ id: w.id, since: world.startedAt })),
      hands: null, members: { convener: 'up', doctor: 'up' }, hosts,
      placement: { convener: lostHost, doctor: survivorHost, ...Object.fromEntries(world.workers.map(w => [w.id, w.host])) },
    };
    let assigned = 0;
    const now = new Date(world.startedAt);
    const formed = await organTick(spec, null, facts, emptyBoard(), now, {
      assign: () => world.workers[assigned++]!.id,
    });
    assert.equal(formed.state.captain?.key, 'convener');
    const paused = { ...facts, pending: null, unreadable: 'synthetic source disconnect' };
    const untouched = structuredClone(formed.state);
    // Unknown host observations alone must not cause an election.
    const unknown = await organTick(spec, formed.state, { ...paused, hosts: {} }, formed.board, now);
    assert.deepEqual(unknown.state.captain, formed.state.captain);
    assert.deepEqual(unknown.moves, []);

    hosts[lostHost] = 'down'; // Inject confirmed host loss; member heartbeats deliberately remain stale/up.
    const recovered = await organTick(spec, formed.state, paused, formed.board, now);
    const survivor = formed.state.slots.find(s => world.workers.some(w => w.id === s.body && w.host === survivorHost))!;
    assert.ok(survivor);
    const oldOwner = { host: lostHost, pid: 101, runId: 'old-captain' };
    const newOwner = { host: survivorHost, pid: 202, runId: 'new-captain' };
    const upHosts = { [lostHost]: 'up' as const, [survivorHost]: 'up' as const };
    const downHosts = { [lostHost]: 'down' as const, [survivorHost]: 'up' as const };
    async function prepare(root: string, owner?: typeof oldOwner) {
      let count = 0;
      return runOrganTick(spec, root, { ...facts, hosts: upHosts, ...(owner ? { generationOwner: owner } : {}) }, now,
        { assign: () => world.workers[count++]!.id });
    }
    async function storedElection() {
      const root = mkdtempSync(join(tmpdir(), 'captain-c1-'));
      try {
        const first = await prepare(root);
        return await runOrganTick(spec, root, { ...paused, hosts: downHosts }, now, {}, first.state.generation, 'active');
      } finally { rmSync(root, { recursive: true, force: true }); }
    }
    async function staleAttempt() {
      const root = mkdtempSync(join(tmpdir(), 'captain-e1-'));
      try {
        const first = await prepare(root, oldOwner);
        const elected = await runOrganTick(spec, root, { ...paused, hosts: downHosts, generationOwner: newOwner }, now, {}, first.state.generation, 'active');
        let outcome = 'accepted'; let oldMoves: string[] = [];
        const command = { ...facts, hosts: upHosts, stages: { [survivor.id]: 'done' as const } };
        try {
          const result = await runOrganTick(spec, root, { ...command, generationOwner: oldOwner }, now, {}, first.state.generation, 'active');
          oldMoves = result.moves.map(m => `${m.kind}:${m.by}`);
        } catch (error) { if (!(error instanceof OrganGenerationFenced)) throw error; outcome = 'fenced'; }
        const after = readOrganState(root, spec.id)!;
        const newMoves = outcome === 'fenced' ? (await runOrganTick(spec, root, { ...command, generationOwner: newOwner }, now, {}, first.state.generation, 'active')).moves.map(m => `${m.kind}:${m.by}`) : [];
        const finalState = readOrganState(root, spec.id)!;
        return { outcome, owner: after.generationOwner?.runId ?? null, captain: after.captain?.key ?? null,
          elections: after.stats.reelections, electedBy: elected.moves.filter(m => m.kind === 'elect').map(m => m.by), oldMoves, newMoves,
          finalOwner: finalState.generationOwner?.runId ?? null, finalCaptain: finalState.captain?.key ?? null };
      } finally { rmSync(root, { recursive: true, force: true }); }
    }
    async function restarted(withHosts: boolean) {
      const root = mkdtempSync(join(tmpdir(), 'captain-restart-'));
      try {
        const host = hostname();
        const old = { host, pid: 2147483647, runId: 'dead' };
        const next = { host, pid: process.pid, runId: 'restart' };
        const input = { ...facts, hosts: withHosts ? { [host]: 'up' as const } : undefined };
        const first = await runOrganTick(spec, root, { ...input, generationOwner: old }, now, { assign: () => world.workers[0]!.id });
        try {
          const result = await runOrganTick(spec, root, { ...input, generationOwner: next }, now, {}, first.state.generation, 'active');
          return { outcome: 'accepted', owner: result.state.generationOwner?.runId ?? null, generation: result.state.generation };
        } catch (e) { if (!(e instanceof OrganGenerationFenced)) throw e; return { outcome: 'fenced', owner: readOrganState(root, spec.id)?.generationOwner?.runId ?? null, generation: first.state.generation }; }
      } finally { rmSync(root, { recursive: true, force: true }); }
    }
    async function selectedResume() {
      const root = mkdtempSync(join(tmpdir(), 'captain-selected-'));
      try {
        const first = await prepare(root, oldOwner);
        const event = await selectLiveOrganGeneration(root, spec.id, { resume: true }, now, () => {}, newOwner);
        let outcome = 'accepted';
        try {
          await runOrganTick(spec, root, { ...facts, hosts: upHosts, generationOwner: newOwner }, now, {}, first.state.generation, 'active');
        } catch (e) { if (!(e instanceof OrganGenerationFenced)) throw e; outcome = 'fenced'; }
        const before = readOrganState(root, spec.id);
        let oldOutcome = 'accepted';
        try { await runOrganTick(spec, root, { ...facts, hosts: upHosts, generationOwner: oldOwner }, now, {}, first.state.generation, 'active'); }
        catch (e) { if (!(e instanceof OrganGenerationFenced)) throw e; oldOutcome = 'fenced'; }
        return { event: event?.type ?? null, outcome, oldOutcome, owner: readOrganState(root, spec.id)?.generationOwner?.runId ?? null,
          unchanged: JSON.stringify(before) === JSON.stringify(readOrganState(root, spec.id)) };
      } finally { rmSync(root, { recursive: true, force: true }); }
    }
    async function liveUnion() {
      const root = mkdtempSync(join(tmpdir(), 'captain-u1-'));
      try {
        const first = await prepare(root);
        const leases = first.state.slots.filter(s => s.status === 'running');
        let ticks = 0; const observations: Awaited<ReturnType<typeof runOrganTick>>[] = [];
        const completion = await driveLiveOrgan({ spec, units: facts.pending!.map(u => ({ id: u.id, goal: `repair ${u.id}` })), maxTicks: 5, tickEveryMs: 1 }, {
          recoverState: () => readOrganState(root, spec.id),
          recoverSlots: () => leases.map(s => ({ slot: s.id, units: s.units, status: ticks === 0 ? 'running' as const : 'done' as const, reason: 'external worker ended' })),
          door: { open: async () => ({ refused: 'no new worker expected' }), release: () => {} },
          start: async () => ({ refused: 'no new worker expected' }), brainOf: () => ({ refused: 'no new worker expected' }),
          async tick(nextFacts, at, deps) {
            const result = await runOrganTick(spec, root, { ...nextFacts, hosts: downHosts, placement: facts.placement }, at, deps, deps.ownerGeneration, deps.ownerPhase);
            observations.push(result); ticks++; return result;
          }, emit: () => {}, now: () => now, sleep: async () => {},
        });
        return { completion, first: observations[0] };
      } finally { rmSync(root, { recursive: true, force: true }); }
    }
    let union: ReturnType<typeof liveUnion> | undefined;
    const getUnion = () => union ??= liveUnion();
    const electionValue = (result: Awaited<ReturnType<typeof runOrganTick>> | undefined) => ({ captain: result?.state.captain?.key ?? null, elections: result?.state.stats.reelections ?? null, elect: result?.moves.filter(m => m.kind === 'elect').map(m => m.by) ?? [] });
    const expectedElection = { captain: survivor.id, elections: 1, elect: [`repairer:${survivor.id}`] };
    const cases: { part: string; event: () => Promise<unknown>; expect: (value: any) => unknown }[] = [
      { part: 'C1.1 host loss election', event: storedElection, expect: electionValue },
      { part: 'E1.1 returning old owner command', event: staleAttempt, expect: x => x },
      { part: 'U1.1 live driver host loss election', event: getUnion, expect: x => electionValue(x.first) },
      { part: 'U1.2 live driver union completion', event: getUnion, expect: x => ({ reason: x.completion.note?.reason ?? null, done: [...(x.completion.note?.unitsDone ?? [])].sort(), left: [...(x.completion.note?.unitsLeft ?? [])].sort() }) },
      { part: 'E1.1 same host dead process resumes', event: () => restarted(true), expect: x => x },
      { part: 'E1.1 absent host census dead process resumes', event: () => restarted(false), expect: x => x },
      { part: 'E1.1 selected process resumes and fences previous owner', event: selectedResume, expect: x => x },
    ];
    const expected = [expectedElection,
      { outcome: 'fenced', owner: 'new-captain', captain: survivor.id, elections: 1, electedBy: [`repairer:${survivor.id}`], oldMoves: [], newMoves: [`stage:${survivor.id}`], finalOwner: 'new-captain', finalCaptain: survivor.id },
      expectedElection, { reason: 'goal met — every unit done', done: facts.pending!.map(u => u.id).sort(), left: [] },
      { outcome: 'accepted', owner: 'restart', generation: 1 }, { outcome: 'accepted', owner: 'restart', generation: 1 },
      { event: 'organ.resumed', outcome: 'accepted', oldOutcome: 'fenced', owner: 'new-captain', unchanged: true }];
    const failures: string[] = [];
    for (const [i, row] of cases.entries()) {
      try {
        const observed = row.expect(await row.event());
        if (JSON.stringify(observed) !== JSON.stringify(expected[i])) failures.push(`${row.part}: expected ${JSON.stringify(expected[i])}, observed ${JSON.stringify(observed)}`);
      } catch (e) { failures.push(`${row.part}: expected ${JSON.stringify(expected[i])}, observed error ${String(e)}`); }
    }
    if (failures.length) throw new Error(failures.join('\n'));
    assert.equal(recovered.state.captain?.key, survivor.id, `C1 captain after host loss: expected ${survivor.id}, observed ${recovered.state.captain?.key ?? 'none'}`);
    assert.equal(recovered.state.stats.reelections, 1); // Cell contract: exactly one new captain.
    assert.deepEqual(recovered.moves.map(m => m.kind), ['elect']);
    assert.equal(recovered.moves[0]!.shadow, false);
    assert.match(recovered.moves[0]!.why, /down/);
    assert.deepEqual(recovered.state.slots, untouched.slots);
    assert.deepEqual(recovered.state.units, untouched.units);
    assert.deepEqual(recovered.board, formed.board);
    assert.deepEqual(formed.state, untouched);
    const repeated = await organTick(spec, recovered.state, paused, recovered.board, now);
    assert.deepEqual(repeated.moves, []);
    assert.deepEqual(repeated.state.captain, recovered.state.captain);
    assert.equal(repeated.state.stats.reelections, 1);
    // E1: the old convener and its host return, but the surviving captain keeps command.
    const reconnected = await organTick(spec, repeated.state, {
      ...paused, hosts: { ...hosts, [lostHost]: 'up' }, members: { ...paused.members, convener: 'up' },
    }, repeated.board, now);
    assert.deepEqual(reconnected.state.captain, recovered.state.captain, `E1 captain after reconnection: expected ${JSON.stringify(recovered.state.captain)}, observed ${JSON.stringify(reconnected.state.captain)}`);
    assert.deepEqual(reconnected.moves, []);
    assert.equal(reconnected.state.stats.reelections, 1);
    // U1: resume the same generation through the shipped live driver. The external
    // worker census reports its already-running leases, then reports their ends.
    // The driver, not this fixture, derives pending work and the completion note.
    let resumedState = reconnected.state;
    let resumedBoard = reconnected.board;
    let resumeTicks = 0;
    const leases = resumedState.slots.filter(s => s.status === 'running');
    const completion = await driveLiveOrgan({
      spec, units: facts.pending!.map(u => ({ id: u.id, goal: `repair ${u.id}` })), maxTicks: 5, tickEveryMs: 1,
    }, {
      recoverState: () => reconnected.state,
      recoverSlots: () => leases.map(s => ({ slot: s.id, units: s.units,
        status: resumeTicks === 0 ? 'running' as const : 'done' as const, reason: 'external worker ended' })),
      door: { open: async () => ({ refused: 'no new worker expected' }), release: () => {} },
      start: async () => ({ refused: 'no new worker expected' }),
      brainOf: () => ({ refused: 'no new worker expected' }),
      async tick(nextFacts, at, deps) {
        const result = await organTick(spec, resumedState, nextFacts, resumedBoard, at, deps);
        resumedState = result.state; resumedBoard = result.board; resumeTicks += 1;
        return result;
      },
      emit: () => {}, now: () => now, sleep: async () => {},
    });
    const actualDone = [...(completion.note?.unitsDone ?? [])].sort();
    const expectedDone = facts.pending!.map(u => u.id).sort();
    if (completion.note?.reason !== 'goal met — every unit done' || JSON.stringify(actualDone) !== JSON.stringify(expectedDone) || completion.note.unitsLeft.length !== 0) {
      return { ok: false, diff: `U1 union completion missing: expected goal met with units ${JSON.stringify(expectedDone)} and no units left, observed ${JSON.stringify(completion.note)}` };
    }
    // A task captain also loses its host: no dead slot may win over the surviving resident.
    const taskLoss = await organTick(spec, recovered.state, {
      ...paused, placement: { ...paused.placement, doctor: lostHost },
      hosts: { [lostHost]: 'up', [survivorHost]: 'down' }, members: { convener: 'down', doctor: 'up' },
      bodies: Object.fromEntries(world.workers.map(w => [w.id, 'down' as const])),
    }, recovered.board, now);
    assert.equal(taskLoss.state.captain?.key, 'doctor');
    assert.deepEqual(taskLoss.moves.map(m => m.kind), ['elect']);
    const unavailable = await organTick(spec, recovered.state, {
      ...paused, hosts: { [lostHost]: 'down', [survivorHost]: 'down' },
    }, recovered.board, now);
    assert.equal(unavailable.state.captain, null);
    assert.deepEqual(unavailable.moves, []);
    ctx.recorder.event('captain.host-loss', {
      before: formed.state.captain, after: recovered.state.captain, moves: recovered.moves,
      history: recovered.state.stats.captains, repeatedMoves: repeated.moves, noSurvivor: unavailable.state.captain,
    });
    return { ok: true };
  },
}];
