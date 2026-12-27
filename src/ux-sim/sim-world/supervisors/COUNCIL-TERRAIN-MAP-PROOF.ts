// COUNCIL-TERRAIN-MAP-PROOF — COORD-COUNCIL-TERRAIN-SIM C1 · E2: the pipeline terrain map is folded from the shipped policies (not
// written by hand), names an owner and a door per stage, and turns an unmeasured stage and an unheard signal red.
// Live 12-16 20:08 KST: COS council «🔴준비칸 → ⚪claim(unmeasured) → ⚪구현(unmeasured) → ·PR → 🟢리뷰 → ⚪pregate(unmeasured) → 🔴판정 →
// 🔴착지» · unreadable [fed_kpi] — three stages silent, PR with no signal, and ~14 doctor metrics no council signal reads.
// REAL path: the shipped graphs/policies/{pipeline-council,liaison-map,cos-capacity}.yaml through loadTerrainInputs (the same loader
// `eln fed terrain` runs) ⊕ the consumer scan of graphs/. Fakes: the doctor observation row and the council minutes row (synthetic
// ledgers · seeds 1..3 shuffle metric order and values). Literal expectations · no ssh · no LLM · No shadow mode.
import { buildTerrain, loadTerrainInputs, REPO, type LiveRows } from '../../../coordination/terrain-live.js';
import type { StageRow } from '../../../kit/pipeline-council/index.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const NOW = new Date('2026-12-16T11:08:08Z');
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });
const OWNERS = { ready: 'BRD', claim: 'DSP', fleet: 'FLEET-LEAD', impl: 'RUN-DOCTOR', pr: null, inventory: 'TC', review: 'REVIEW-LOOP', pregate: 'GATE-DESK',
  judge: 'REVIEW-LOOP', land: 'TRAIN-MANAGER', rail: 'RELEASE-ROCKET', capacity: 'TC' } as const;   // LEAD-CONSOLIDATE-9 (12-21) · #55094 (inventory → TC)

function mulberry(seed: number) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function shuffle<T>(xs: T[], rnd: () => number): T[] { const a = [...xs]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j]!, a[i]!]; } return a; }

const row = (id: string, label: string, owner: string | null, state: StageRow['state'], red: string[] = [], unmeasured: string[] = []): StageRow =>
  ({ id, label, owner, state, red, unmeasured, prescription: null });

function liveRows(seed: number, blind: boolean): LiveRows {
  const rnd = mulberry(seed);
  const metrics: Record<string, number | null> = {
    ready_to_claim_per_hour: Math.round(10 + rnd() * 15), pregate_waiting: Math.round(rnd() * 3), pregate_desk_steady: 1, pregate_desk_room: 3,
    lands_per_hour: Math.round(rnd() * 10), greens_per_hour: 1, 'organ_stalled:DSP': rnd() * 9, 'organ_stalled:GATE-DESK': rnd() * 9,
    'target:lands_per_hour': 30, sim_terrain_unheard_signal: 7,   // the synthetic orphan: emitted, read by nobody
  };
  const m = Object.fromEntries(shuffle(Object.entries(metrics), rnd));
  const table = [
    row('ready', '준비칸', 'BRD', 'red', ['ready_to_claim_per_hour']),
    row('claim', 'claim', 'DSP', blind ? 'unmeasured' : 'green', [], blind ? ['assign_starvation', 'idle_with_work'] : []),
    row('impl', '구현', 'RUN-DOCTOR', blind ? 'unmeasured' : 'green', [], blind ? ['impl_freeze'] : []),
    row('pr', 'PR', null, 'none'), row('review', '리뷰', 'REVIEW-LOOP', 'green'),
    row('pregate', 'pregate', 'GATE-DESK', 'green'), row('judge', '판정', 'JUDGE-BUTLER', 'red', ['greens_per_hour']),
    row('land', '착지', 'TRAIN-MANAGER', 'red', ['lands_per_hour']),
  ];
  return { doctor: { at: NOW.toISOString(), metrics: m }, minutes: { at: NOW.toISOString(), table, unreadable: blind ? ['fed_kpi'] : [] } };
}

async function scene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  // C1 — the static map (policies only): every stage, its owner (rnr A), its doors; PR is the hole
  const stat = buildTerrain(loadTerrainInputs(REPO, null), NOW);
  const ids = stat.stages.map(s => s.id);
  if (ids.join(',') !== 'ready,claim,fleet,impl,pr,inventory,review,pregate,judge,land,rail,capacity') return fail('stages must be the council order', ids);
  for (const s of stat.stages) if (s.owner !== OWNERS[s.id as keyof typeof OWNERS]) return fail(`owner of ${s.id} must be the rnr A`, { stage: s.id, owner: s.owner });
  for (const s of stat.stages.filter(x => x.id !== 'pr')) {
    if (!s.doors.length) return fail(`${s.id} must have a door (rnr action_rights)`, s);
    if (!s.pressure.length || s.pressure.some(p => !p.owner)) return fail(`${s.id} pressure signals must each have an owner`, s.pressure);
  }
  // the 12-16 overlap: the doctor reads idle_with_work at supply→ready with no liaison, the council at claim (DSP) — split red
  const readyReds = stat.stages.find(s => s.id === 'ready')!.reds;
  if (readyReds.map(r => r.kind).join(',') !== 'split-signal' || !readyReds[0]!.why.startsWith('idle_with_work: doctor reads it at ready (no liaison) · council at claim'))
    return fail('idle_with_work must be a split signal at ready', readyReds);
  if (stat.counts.redStages !== 2) return fail('static map: red = ready (split) ⊕ PR', stat.counts);
  // C4 key: every coordinator can pull its own square (the context-card generator reads byOwner)
  const dsp = stat.byOwner.DSP;
  if (!dsp || dsp.stages.join(',') !== 'claim' || !dsp.signals.includes('idle_with_work') || !dsp.doors.includes('eln work next'))
    return fail('byOwner.DSP must hold its stage · signals · doors', dsp);
  if (stat.byOwner.BRD?.reds.join(',') !== 'ready:split-signal') return fail('byOwner.BRD must carry the reds of its stage', stat.byOwner.BRD);
  const pr = stat.stages.find(s => s.id === 'pr')!;
  if (pr.reds.map(r => r.kind).join(',') !== 'no-signal,no-owner,no-door') return fail('PR must be red: no signal · no owner · no door', pr.reds);
  if (stat.stages.some(s => s.reds.some(r => r.kind === 'unmeasured'))) return fail('static map has no measurement — no unmeasured red', stat.counts);
  if (stat.orphans.length) return fail('static map reads no emitted keys — no orphans', stat.orphans);
  const ready = stat.stages.find(s => s.id === 'ready')!;
  if (!ready.pressure.some(p => p.id === 'ready_to_claim_per_hour' && p.from === 'council' && p.sources.includes('doctor:metrics.ready_to_claim_per_hour')))
    return fail('ready pressure must name its source', ready.pressure);
  if (!ready.pressure.some(p => p.id === 'ready_to_claim_per_hour' && p.consumers.length > 0)) return fail('ready_to_claim_per_hour must have readers outside the council', ready.pressure);

  for (const seed of [1, 2, 3]) {
    // E2 — a stage whose signals were unreadable is red (never silent) and names the unreadable source
    const blind = buildTerrain(loadTerrainInputs(REPO, liveRows(seed, true)), NOW);
    const claim = blind.stages.find(s => s.id === 'claim')!;
    const why = claim.reds.find(r => r.kind === 'unmeasured')?.why ?? '';
    if (claim.state !== 'red' || !why.includes('assign_starvation,idle_with_work') || !why.includes('fed_kpi')) return fail(`seed ${seed}: unmeasured claim must be red with its source`, claim.reds);
    if (blind.counts.unmeasuredStages !== 2 || blind.counts.redStages !== 4) return fail(`seed ${seed}: blind map counts`, blind.counts);
    const seen = buildTerrain(loadTerrainInputs(REPO, liveRows(seed, false)), NOW);
    if (seen.counts.unmeasuredStages !== 0 || seen.counts.redStages !== 2) return fail(`seed ${seed}: measured map — only ready (split) and PR red`, seen.counts);
    // C1 orphans — emitted but heard by no council signal and no doctor check; a family folds to one; heard keys never orphan
    const orphans = blind.orphans.map(o => o.signal).sort();
    if (JSON.stringify(orphans) !== JSON.stringify(['organ_stalled:*', 'sim_terrain_unheard_signal'])) return fail(`seed ${seed}: orphan signals`, orphans);
    // evidence numbers ride every live signal (utterance@1 evidence[]: signal · value · target · unit · measuredAt · ref)
    const ev = blind.stages.find(s => s.id === 'ready')!.pressure.find(p => p.id === 'ready_to_claim_per_hour')!.evidence;
    const want = liveRows(seed, true).doctor!.metrics as Record<string, number>;
    if (!ev || ev.value !== want.ready_to_claim_per_hour || ev.target !== 30 || ev.unit !== '/h' || ev.measuredAt !== NOW.toISOString() || !ev.ref?.includes('observations.jsonl'))
      return fail(`seed ${seed}: ready evidence must carry value · target 30 · unit · measuredAt · ref`, ev);
    if (stat.stages.some(s => s.pressure.some(p => p.evidence !== null))) return fail('static map has no readings — evidence null', null);
    ctx.recorder.event(`terrain-seed-${seed}`, { line: blind.line, counts: blind.counts, orphans });
  }
  ctx.recorder.event('council-terrain-map', { stages: stat.counts.stages, red: 'PR (no signal · owner · door) ⊕ ready (split idle_with_work) ⊕ unmeasured claim·impl', orphans: 2 });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'COUNCIL-TERRAIN-MAP-PROOF',
    title: '파이프라인 지형도 — 정책에서 자동 생성 · 단계마다 주인·문 · 측정 불가 단계와 고아 신호는 빨강',
    run: scene,
  },
];
