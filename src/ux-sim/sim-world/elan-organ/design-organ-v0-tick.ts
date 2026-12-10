// DESIGN-ORGAN-V0-2 — a single design unit passes through the real design organ tick:
// formation (convene · channel · units), captain decomposition (decomposeUnit turns the mission line
// into the organ's unit list), and dissolution (all-done → dissolve · close-channel · memory note ·
// dormant again) — via organTick itself, on the live elanous-design declaration.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { emptyBoard, organTick, parseOrganSpec, withVerbCalls, type OrganFacts, type OrganMove, type OrganState, type OrganTickDeps } from '../../../kit/elan-organ/index.js';
import { shippedVerbCatalog } from '../../../graph-runner/verb-catalog.js';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-ORGAN-V0-2-TICK',
  title: 'A design unit passes formation, captain decomposition, and dissolution via the real organ tick',
  async run(ctx) {
    const declaration = readFileSync(resolve(REPO, 'graphs/loop-agents/_organs/elanous-design/organ.yaml'), 'utf8');
    const parsed = parseOrganSpec(declaration);
    if (!parsed.spec || parsed.spec.level !== 'live') {
      return { ok: false, reason: 'elanous-design organ failed to load or is not live', diff: JSON.stringify(parsed.errors ?? parsed.spec) };
    }
    const spec = withVerbCalls(parsed.spec, shippedVerbCatalog().catalog);

    const mission = { line: 'Ship the booth hero with the new token scale', since: '2026-12-08T10:00:00.000Z', profile: 'hq' };

    // The captain's decomposition (pure parse/verify from kit/elan-organ/captain-decompose — no LLM in the
    // sim): the mission line becomes the organ's unit list with one unit per task member role.
    const decomposeUnit = (line: string): Array<{ id: string; since: string; files?: string[]; role?: string }> => [
      { id: 'design-1', since: '2026-12-08T10:01:00.000Z', files: ['apps/pwa/src/components/booth/Hero.tsx'], role: 'planner' },
      { id: 'design-2', since: '2026-12-08T10:01:00.000Z', files: ['apps/pwa/src/theme/tokens.ts'], role: 'canvas' },
      { id: 'design-3', since: '2026-12-08T10:01:00.000Z', files: ['apps/pwa/src/components/booth/Hero.tsx'], role: 'builder' },
    ];
    const splitUnits = decomposeUnit(mission.line);
    ctx.recorder.event('captain.decomposed', { model: 'sim-captain', units: splitUnits.length, cites: 0, refused: 0 });

    const step = (minutes: number): Date => new Date(Date.parse('2026-12-08T10:00:00.000Z') + minutes * 60_000);
    const verbCount = spec.verbs.length;
    const stages = (unitIds: readonly string[]): Record<string, 'done' | 'failed'> => Object.fromEntries(unitIds.map(id => [id, 'done' as const]));

    const tick = async (state: OrganState | null, pending: OrganFacts['pending'], at: Date, extra: Partial<OrganFacts> = {}) =>
      organTick(spec, state, { pending, hands: null, members: { convener: 'up', doctor: 'up' }, ...extra }, emptyBoard(), at, {} as OrganTickDeps);

    // ── formation: the source lists the mission line only ──
    const t1 = await tick(null, [{ id: mission.line, since: mission.since }], step(0));
    if (t1.state.phase !== 'active' || t1.state.generation !== 1) {
      return { ok: false, reason: 'the organ did not form on the mission line', diff: t1.line };
    }
    const formed = t1.moves.filter(m => m.kind === 'convene' || m.kind === 'open-channel' || m.kind === 'elect');
    if (formed.length < 2 || !t1.state.captain || t1.state.captain.role !== 'convener') {
      return { ok: false, reason: 'formation moves (convene · channel · elect) missing', diff: JSON.stringify(t1.moves) };
    }
    if (Object.keys(t1.state.units).join() !== mission.line) {
      return { ok: false, reason: 'the mission line must be the organ unit at formation', diff: Object.keys(t1.state.units).join() };
    }
    ctx.recorder.event('organ.formed', { generation: t1.state.generation, captain: t1.state.captain, channel: t1.state.channel?.name });

    // ── captain decomposition: the source now lists the decomposed units (from the captain's decomposition
    // record — mission line gone, three role units in) ──
    let state: OrganState = t1.state;
    const t2 = await tick(state, splitUnits, step(10));
    state = t2.state;
    const hasUnits = splitUnits.every(u => state.units[u.id] && !state.units[u.id]!.done);
    if (!hasUnits) {
      return { ok: false, reason: 'the decomposed units were not adopted into the organ state', diff: JSON.stringify(Object.keys(state.units)) };
    }
    if (state.units[mission.line] && !state.units[mission.line]!.done) {
      return { ok: 'source-units-only', reason: 'the mission line should be done once decomposed', diff: 'mission line still open' } as never;
    }
    const splits = t2.moves.filter(m => m.kind === 'split');
    if (splits.length !== 3) {
      return { ok: false, reason: 'each role unit must split to its own task Elan (captain decomposition)', diff: JSON.stringify(t2.moves.map(m => [m.kind, m.units])) };
    }
    ctx.recorder.event('organ.captain-decomposed', { units: splitUnits.length, splits: splits.length, moves: t2.moves.length });

    // ── the tick drives the units to done (stage reports per slot), then dissolution ──
    const slots = (): string[] => state.slots.filter(s => s.status === 'running' || s.status === 'done').map(s => s.id);
    const runToDone = async (startMin: number): Promise<OrganMove[]> => {
      const collected: OrganMove[] = [];
      let clock = startMin;
      while (state.phase === 'active') {
        const active = state.slots.filter(s => s.status === 'running');
        if (!active.length) break;
        const per: Record<string, 'done'> = Object.fromEntries(active.map(s => [s.id, 'done' as const]));
        const r = await organTick(spec, state, { pending: splitUnits, hands: null, members: { convener: 'up', doctor: 'up' }, stages: per }, emptyBoard(), step(clock), {});
        collected.push(...r.moves);
        state = r.state;
        clock += 10;
        if (clock > startMin + 600) break;
      }
      return collected;
    };
    const work = await runToDone(20);
    const stageMoveCount = work.filter(m => m.kind === 'stage' || m.kind === 'run').length;
    if (stageMoveCount < verbCount) {
      return { ok: false, reason: 'the organ tick must walk the verbs', diff: JSON.stringify(work.map(m => [m.kind, m.verb])) };
    }
    if (state.phase !== 'dormant') {
      return { ok: false, reason: 'the organ must dissolve once every unit is done', diff: state.lastLine };
    }
    const dissolution = work.filter(m => m.kind === 'dissolve' || m.kind === 'close-channel');
    if (dissolution.length < 2) {
      return { ok: false, reason: 'dissolve and close-channel moves missing', diff: JSON.stringify(work.map(m => m.kind)) };
    }
    ctx.recorder.event('organ.dissolved', { reason: dissolution[0]?.why, unitsDone: Object.values(state.units).filter(u => u.done).length });
    return { ok: true };
  },
}];
