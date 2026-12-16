// COUNCIL-TERRAIN-PRESSURE-PROOF — COORD-COUNCIL-TERRAIN-SIM C2 · E1(①②④⑧) · U1: from the phase target to each stage's need, the
// first short stage opened at its owner's door — and four 12-16 incidents, each of which blamed the wrong stage or nobody, re-run.
//   ① #47015 DSP counted hands asking for work (no pane, no cell) as «stalled» → RUN-DOCTOR blamed · truth: claim is short → DSP
//   ② #47016 spot-workers «sustained» read the latest request (0) → no spot · truth: the window's median 6 > 2 slots, room 0 →
//      pregate short → GATE-DESK, supply GUARDIAN
//   ④ #47005 BRD measured against the YAML 50 while the phase said 30 → BRD blamed at 34/h · truth: ready meets 30, land is short
//   ⑧ desk room 0 judged «steady» → pregate excluded · truth: 5 queued, 3 slots < need, room 0 → GATE-DESK, supply GUARDIAN
// REAL path: owners and doors from the shipped terrain (graphs/policies via loadTerrainInputs) · the pure calc computePressure ·
// handCensus · sustainedDemand · resolveTarget. Fakes: the stage facts (synthetic events · seeds 1..3 add healthy noise on the
// stages the incident does not touch and shuffle the facts order). The OLD reading of each incident is replayed beside the NEW one.
// U1: each seed's first-short Rx row goes to its owner through the recorded mail port. Literal expectations · No shadow mode.
import { buildTerrain, loadTerrainInputs, ownersOf, REPO } from '../../../coordination/terrain-live.js';
import { computePressure, handCensus, resolveTarget, sustainedDemand, type HandRow, type Pressure, type StageFacts } from '../../../coordination/pressure.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const NOW = new Date('2026-12-16T11:30:00Z');
const PHASE = 30; const STANDING = 50;   // the incident's own numbers (대표 12-15 ACCEL --land 30 · throughput-targets.yaml 50)
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });
function mulberry(seed: number) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function shuffle<T>(xs: readonly T[], rnd: () => number): T[] { const a = [...xs]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j]!, a[i]!]; } return a; }

type Incident = { id: string; old: { stage: string | null; owner: string | null }; want: { stage: string; owner: string; supplier: string | null };
  facts: (healthy: (stage: string) => StageFacts) => { old: StageFacts[]; neu: StageFacts[]; oldTarget?: number } };

const asking: HandRow[] = ['h1', 'h2', 'h3', 'h4'].map(id => ({ id, holdsCell: false, workNextAgeMin: 3, progressAgeMin: null, pane: false }));
const holder: HandRow = { id: 'h5', holdsCell: true, workNextAgeMin: null, progressAgeMin: 4, pane: true };
/** OLD census (#47015): no pane found = stalled. */
const oldCensus = (hands: readonly HandRow[]) => ({ asking: [] as string[], stalled: hands.filter(h => !h.pane).map(h => h.id) });

const INCIDENTS: Incident[] = [
  { id: '①-ask-as-stall', old: { stage: 'impl', owner: 'RUN-DOCTOR' }, want: { stage: 'claim', owner: 'DSP', supplier: null },
    facts: healthy => {
      const o = oldCensus([...asking, holder]); const n = handCensus([...asking, holder], 15, 30);
      const mk = (c: { asking: string[]; stalled: string[] }) => [healthy('ready'),
        { stage: 'claim', ratePerH: null, unanswered: c.asking.length }, { stage: 'impl', ratePerH: null, unanswered: c.stalled.length },
        healthy('pregate'), healthy('judge'), healthy('land')];
      return { old: mk(o), neu: mk(n) };
    } },
  { id: '②-spot-latest-only', old: { stage: null, owner: null }, want: { stage: 'pregate', owner: 'GATE-DESK', supplier: 'GUARDIAN' },
    facts: healthy => {
      const samples = [6, 7, 6, 5, 0];   // spot requests over the sustained window · the latest is a trailing 0
      const gate = (demanded: number | null): StageFacts => ({ stage: 'pregate', ratePerH: null, unanswered: 0, resource: { name: 'spot gate workers', have: 2, perItemMin: null, room: 0, demanded } });
      const rest = [healthy('ready'), healthy('claim'), healthy('impl'), healthy('judge'), healthy('land')];
      return { old: [...rest, gate(samples.at(-1)!)], neu: [...rest, gate(sustainedDemand(samples))] };
    } },
  { id: '④-target-yaml-50', old: { stage: 'ready', owner: 'BRD' }, want: { stage: 'land', owner: 'TRAIN-MANAGER', supplier: null },
    facts: healthy => {
      const f = [{ stage: 'ready', ratePerH: 34 }, healthy('claim'), healthy('impl'), healthy('pregate'), healthy('judge'), { stage: 'land', ratePerH: 12 }];
      return { old: f, neu: f, oldTarget: STANDING };
    } },
  { id: '⑧-room0-steady', old: { stage: null, owner: null }, want: { stage: 'pregate', owner: 'GATE-DESK', supplier: 'GUARDIAN' },
    facts: healthy => {
      const rest = [healthy('ready'), healthy('claim'), healthy('impl'), healthy('judge'), healthy('land')];
      // OLD: «steady» excluded pregate from the reading altogether · NEW: the stage is read — 5 queued · 3 slots · 20 min each · room 0
      return { old: rest, neu: [...rest, { stage: 'pregate', ratePerH: null, unanswered: 5, resource: { name: 'gate slots', have: 3, perItemMin: 20, room: 0 } }] };
    } },
];

async function scene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const terrain = buildTerrain(loadTerrainInputs(REPO, null), NOW);
  const owners = ownersOf(terrain);
  const order = terrain.stages.map(s => s.id);
  const target = resolveTarget(PHASE, STANDING);
  if (target.landsPerHour !== 30 || target.source !== 'phase') return fail('the phase target wins over the YAML', target);
  if (resolveTarget(null, STANDING).source !== 'standing') return fail('no phase → standing', resolveTarget(null, STANDING));
  const mails: string[] = [];
  const run = (facts: StageFacts[], t = target): Pressure => computePressure({ target: t, order, facts, owners, dueMin: 60, now: NOW, supplier: 'GUARDIAN' });

  for (const seed of [1, 2, 3]) {
    const rnd = mulberry(seed);
    // healthy noise: a stage the incident does not touch runs 10–60 % above need, nothing waiting
    const healthy = (stage: string): StageFacts => (['ready', 'land'].includes(stage)
      ? { stage, ratePerH: Math.round(PHASE * (1.1 + rnd() * 0.5)) }
      : { stage, ratePerH: null, unanswered: 0 });
    for (const inc of INCIDENTS) {
      const f = inc.facts(healthy);
      const old = run(shuffle(f.old, rnd), f.oldTarget ? resolveTarget(null, f.oldTarget) : target);
      const neu = run(shuffle(f.neu, rnd));
      if ((old.first?.stage ?? null) !== inc.old.stage || (old.first?.owner ?? null) !== inc.old.owner)
        return fail(`seed ${seed} ${inc.id}: the OLD reading must reproduce the incident`, { got: old.first, want: inc.old });
      const got = neu.first;
      if (!got || got.stage !== inc.want.stage || got.owner !== inc.want.owner || got.supplier !== inc.want.supplier)
        return fail(`seed ${seed} ${inc.id}: first short stage and owner`, { got, want: inc.want, rows: neu.rows });
      if (!got.door || /\s(list|status|show|capacity)$/u.test(got.door)) return fail(`seed ${seed} ${inc.id}: the Rx must open an acting door`, got);
      if (got.due !== new Date(NOW.getTime() + 60 * 60_000).toISOString()) return fail(`seed ${seed} ${inc.id}: due = the meeting window`, got.due);
      if (!got.why.startsWith('target 30/h (phase)')) return fail(`seed ${seed} ${inc.id}: the Rx carries the target in force`, got.why);
      // «no sentence without a number» — the Rx carries {signal, value, target, unit} for the utterance@1 evidence[]
      if (!got.evidence.length || got.evidence.some(e => !e.signal || !e.unit) || !got.evidence.some(e => e.value !== null && e.target !== null))
        return fail(`seed ${seed} ${inc.id}: the Rx must carry numeric evidence`, got.evidence);
      if (neu.blind.length) return fail(`seed ${seed} ${inc.id}: no blind stage in front`, neu.blind);
      // U1 — the Rx row goes to its owner (recorded port · the live door is the owner's existing one)
      mails.push(`${seed} ${got.owner} [회의 처방] ${got.stage} · ${got.door} · 기한 ${got.due}${got.supplier ? ` · 공급 ${got.supplier}` : ''}`);
      ctx.recorder.event(`pressure-${inc.id}-seed-${seed}`, { old: old.first, neu: got });
    }
    // E2 in the calc: a stage with nothing measured in front of the short one is named blind (red), not skipped as green
    const blind = run([{ stage: 'ready', ratePerH: 40 }, { stage: 'claim', ratePerH: null }, { stage: 'land', ratePerH: 3 }]);
    if (blind.blind.map(b => `${b.stage}→${b.owner}`).join(',') !== 'claim→DSP' || blind.rows.find(r => r.stage === 'claim')?.state !== 'blind')
      return fail(`seed ${seed}: an unmeasured stage must be blind (red)`, blind);
  }
  if (mails.length !== 12 || new Set(mails.map(m => m.split(' ')[1])).size !== 3) return fail('U1: 4 incidents × 3 seeds, owners DSP · GATE-DESK · TRAIN-MANAGER', mails);
  ctx.recorder.event('council-terrain-pressure', { incidents: INCIDENTS.map(i => `${i.id} → ${i.want.stage}/${i.want.owner}`), mails: mails.length });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'COUNCIL-TERRAIN-PRESSURE-PROOF',
    title: '국면 목표 → 단계별 필요량 → 첫 부족 단계·주인 — 12-16 사고 ①②④⑧ 재현 · 측정 불가 단계는 빨강',
    run: scene,
  },
];
