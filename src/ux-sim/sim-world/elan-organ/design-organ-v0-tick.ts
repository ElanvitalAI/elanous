// DESIGN-ORGAN-V0-2 — a single design unit passes through the real design organ tick:
// formation (convene · channel · units), captain decomposition (decomposeUnit turns the mission line
// into the organ's unit list), and dissolution (all-done → dissolve · close-channel · memory note ·
// dormant again) — via organTick itself, on the live elanous-design declaration.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { emptyBoard, organTick, parseOrganSpec, withVerbCalls, type OrganFacts, type OrganMove, type OrganState, type OrganTickResult } from '../../../kit/elan-organ/index.js';
import { loadCaptainPolicy, parseDecomposition } from '../../../kit/elan-organ/captain-decompose.js';
import { shippedVerbCatalog } from '../../../graph-runner/verb-catalog.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');

export async function observeDesignOrganLifecycle(ctx: SimWorldScenarioContext) {
  const declaration = readFileSync(resolve(REPO, 'graphs/loop-agents/_organs/elanous-design/organ.yaml'), 'utf8');
  const parsed = parseOrganSpec(declaration);
  if (!parsed.spec || parsed.spec.level !== 'live') {
    return { ok: false as const, reason: 'elanous-design organ failed to load or is not live', diff: JSON.stringify(parsed.errors ?? parsed.spec) };
  }
  const spec = withVerbCalls(parsed.spec, shippedVerbCatalog().catalog);

  const mission = { line: 'Ship the booth hero with the new token scale', since: '2026-12-08T10:00:00.000Z' };

  // Fake the captain's answer, then validate it through the same parser as the live captain.
  const answer = JSON.stringify({ units: [
    { id: 'design-1', role: 'planner', goal: 'Plan the booth hero' },
    { id: 'design-2', role: 'canvas', goal: 'Draft the token scale' },
    { id: 'design-3', role: 'reviewer', goal: 'Review the booth hero' },
  ] });
  const parsedAnswer = parseDecomposition(answer, spec, [], loadCaptainPolicy(), () => '', () => null);
  const splitUnits = parsedAnswer.units.map(({ id, role }) => ({
    id, role, since: '2026-12-08T10:01:00.000Z',
  }));
  ctx.recorder.event('captain.decomposed', { model: 'sim-captain', units: splitUnits.length, cites: parsedAnswer.cites.length, refused: parsedAnswer.refused.length });

  const step = (minutes: number): Date => new Date(Date.parse('2026-12-08T10:00:00.000Z') + minutes * 60_000);
  const verbCount = spec.verbs.length;

  const tick = async (state: OrganState | null, pending: OrganFacts['pending'], at: Date, extra: Partial<OrganFacts> = {}) =>
    organTick(spec, state, { pending, hands: null, members: { convener: 'up', doctor: 'up' }, ...extra }, emptyBoard(), at, {});

  // ── formation: the source lists the mission line only ──
  const t1 = await tick(null, [{ id: mission.line, since: mission.since }], step(0));
  if (t1.state.phase !== 'active' || t1.state.generation !== 1) {
    return { ok: false as const, reason: 'the organ did not form on the mission line', diff: t1.line };
  }
  const formed = t1.moves.filter(m => m.kind === 'convene' || m.kind === 'open-channel' || m.kind === 'elect');
  if (formed.length < 2 || !t1.state.captain || t1.state.captain.role !== 'convener') {
    return { ok: false as const, reason: 'formation moves (convene · channel · elect) missing', diff: JSON.stringify(t1.moves) };
  }
  if (Object.keys(t1.state.units).join() !== mission.line) {
    return { ok: false as const, reason: 'the mission line must be the organ unit at formation', diff: Object.keys(t1.state.units).join() };
  }
  const formation = {
    phase: t1.state.phase,
    generation: t1.state.generation,
    captain: t1.state.captain.role,
    channel: t1.state.channel?.name ?? null,
    units: Object.keys(t1.state.units),
    moves: formed.map(move => move.kind),
  };
  ctx.recorder.event('organ.formed', { generation: t1.state.generation, captain: t1.state.captain, channel: t1.state.channel?.name });

  // ── captain decomposition: the source now lists the decomposed units (from the captain's decomposition
  // record — mission line gone, three role units in) ──
  let state: OrganState = t1.state;
  const t2 = await tick(state, splitUnits, step(10));
  state = t2.state;
  const hasUnits = splitUnits.every(u => state.units[u.id] && !state.units[u.id]!.done);
  if (!hasUnits) {
    return { ok: false as const, reason: 'the decomposed units were not adopted into the organ state', diff: JSON.stringify(Object.keys(state.units)) };
  }
  if (state.units[mission.line] && !state.units[mission.line]!.done) {
    return { ok: false as const, reason: 'the mission line should be done once decomposed', diff: 'mission line still open' };
  }
  const splits = t2.moves.filter(m => m.kind === 'split');
  if (splits.length !== 3) {
    return { ok: false as const, reason: 'each role unit must split to its own task Elan (captain decomposition)', diff: JSON.stringify(t2.moves.map(m => [m.kind, m.units])) };
  }
  const decomposition = {
    openUnits: Object.entries(state.units).filter(([, unit]) => !unit.done)
      .map(([id, unit]) => ({ id, role: unit.role ?? null })),
    splits: splits.map(move => move.units ?? []),
  };
  ctx.recorder.event('organ.captain-decomposed', { units: splitUnits.length, splits: splits.length, moves: t2.moves.length });

  // ── the tick drives the units to done (stage reports per slot), then dissolution ──
  const runToDone = async (startMin: number) => {
    let note: OrganTickResult['note'] = null;
    const collected: OrganMove[] = [];
    let clock = startMin;
    while (state.phase === 'active') {
      const active = state.slots.filter(s => s.status === 'running');
      if (!active.length) break;
      const per: Record<string, 'done'> = Object.fromEntries(active.map(s => [s.id, 'done' as const]));
      // The source stops listing units as their final successful stage is reported.
      const finished = new Set(active.filter(slot => slot.verb === verbCount - 1).flatMap(slot => slot.units));
      const pending = splitUnits.filter(unit => !finished.has(unit.id) && !state.units[unit.id]?.done);
      const r = await organTick(spec, state, { pending, hands: null, members: { convener: 'up', doctor: 'up' }, stages: per }, emptyBoard(), step(clock), {});
      collected.push(...r.moves);
      state = r.state;
      note = r.note;
      clock += 10;
      if (clock > startMin + 600) break;
    }
    return { work: collected, note };
  };
  const { work, note } = await runToDone(20);
  const stageMoveCount = work.filter(m => m.kind === 'stage' || m.kind === 'run').length;
  if (stageMoveCount < verbCount) {
    return { ok: false as const, reason: 'the organ tick must walk the verbs', diff: JSON.stringify(work.map(m => [m.kind, m.verb])) };
  }
  if (state.phase !== 'dormant') {
    return { ok: false as const, reason: 'the organ must dissolve once every unit is done', diff: state.lastLine };
  }
  const dissolution = work.filter(m => m.kind === 'dissolve' || m.kind === 'close-channel');
  if (dissolution.length < 2) {
    return { ok: false as const, reason: 'dissolve and close-channel moves missing', diff: JSON.stringify(work.map(m => m.kind)) };
  }
  ctx.recorder.event('organ.dissolved', { reason: dissolution[0]?.why, unitsDone: note?.unitsDone.length ?? null });
  return {
    ok: true as const,
    actual: {
      formation,
      decomposition,
      dissolution: {
        phase: state.phase,
        channel: state.channel?.name ?? null,
        moves: dissolution.map(move => move.kind),
        reason: note?.reason ?? null,
        unitsDone: note?.unitsDone ?? null,
        unitsLeft: note?.unitsLeft ?? null,
      },
    },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-ORGAN-V0-2-TICK',
  title: 'A design unit passes formation, captain decomposition, and dissolution via the real organ tick',
  run: observeDesignOrganLifecycle,
}];
