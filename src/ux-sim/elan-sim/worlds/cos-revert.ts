// ELAN-SIM-SCENE-COS-REVERT-CONFOUNDER (OP 12-12 15:2x · 대표 «엘란 시뮬 고도화» · 정본 내부 문서 `ELAN-SIM` §8 · fix cell
// COS-REVERT-CONFOUNDER-AWARE · #45621).
// S: COS adopts a calibration inside the signed caps by itself and, 30 min later, reverts it when landings/greens fall under the
//    predicted floor (src/kit/op-phase/live.ts delegationStep ③b · graphs/policies/op-phase.yaml delegation).
// C: 12-12 the floor miss was the fleet starvation in the same window (fleet-conductor 13 of 17 windows late · fleet batches 20–44/h
//    → 2–6/h), not the calibration — the verify step reads only the KPI, so the rollback blamed the knob.
// Q: can a scene say «a confounded window never auto-reverts, a clean one still does», and keep saying it after the fix lands?
// A: the world = one calibration (scene facts: knob · from → to), a baseline and the post-adoption verdict rows, and the confounder as
//    the fact the fix reads — an incident case row (cases/incident.jsonl) in the measuring window. The REAL cosTick runs at the
//    scene's minutes on a temp state root under the checkout's op-phase.yaml (the checkout's own live.ts when it carries one).
// Events: acted row=adopt (a delegated desired row) · acted row=revert (a desired revertOf row) · acted row=defer (a verify
//         deferred row — the #45621 verdict) · refused row=<verdict> for every other verify row (ok · unknown).
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { parseLedger, parsePhasePolicy, type CalibrationRow, type PhaseRow } from '../../../kit/op-phase/index.js';
import type { ElanSimScene } from '../scene.js';
import type { ElanSimEvent, ElanSimTickRow } from '../run.js';
import { isObj, onlyKeys, posInt, WorldSpecError, type WorldContext, type WorldResult } from './index.js';

const MIN = 60_000;
const MODULE_ROOT = resolve(import.meta.dir, '../../../..');
type Live = typeof import('../../../kit/op-phase/live.js');

const int = (v: unknown, at: string): number => { if (typeof v !== 'number' || !Number.isInteger(v)) throw new WorldSpecError(`${at} must be an integer (minutes from the scene start)`); return v; };
const nonNeg = (v: unknown, at: string): number => { if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new WorldSpecError(`${at} must be a number ≥ 0`); return v; };
const word = (v: unknown, at: string, re: RegExp): string => { if (typeof v !== 'string' || !re.test(v)) throw new WorldSpecError(`${at} must match ${re}`); return v; };

export interface CosRevertWorld {
  readonly calibration: { readonly atMin: number; readonly seat: string; readonly knob: string; readonly from: number; readonly to: number };
  readonly verdicts: readonly { readonly atMin: number; readonly lands: number; readonly greens: number }[];
  readonly incidents: readonly { readonly atMin: number; readonly id: string; readonly by: string; readonly why: string }[];
  readonly unreadableEvidence: 'incident' | 'landing' | undefined;
  readonly ticks: readonly number[];
}

export function parseCosRevertWorld(w: Record<string, unknown>, maxTicks: number): CosRevertWorld {
  onlyKeys(w, ['calibration', 'verdicts', 'incidents', 'unreadable_evidence', 'ticks_min'], 'world');
  const c = w.calibration;
  if (!isObj(c)) throw new WorldSpecError('world.calibration must be a mapping {at_min, seat, knob, from, to}');
  onlyKeys(c, ['at_min', 'seat', 'knob', 'from', 'to'], 'world.calibration');
  const calibration = { atMin: int(c.at_min, 'world.calibration.at_min'), seat: word(c.seat, 'world.calibration.seat', /^[A-Z][A-Z0-9-]*$/u),
    knob: word(c.knob, 'world.calibration.knob', /^[a-z][a-z0-9_]*$/u), from: posInt(c.from, 'world.calibration.from'), to: posInt(c.to, 'world.calibration.to') };
  if (!Array.isArray(w.verdicts) || !w.verdicts.length) throw new WorldSpecError('world.verdicts must be a non-empty list of {at_min, lands, greens}');
  const verdicts = w.verdicts.map((v, i) => {
    if (!isObj(v)) throw new WorldSpecError(`world.verdicts[${i}] must be a mapping`);
    onlyKeys(v, ['at_min', 'lands', 'greens'], `world.verdicts[${i}]`);
    return { atMin: int(v.at_min, `world.verdicts[${i}].at_min`), lands: nonNeg(v.lands, `world.verdicts[${i}].lands`), greens: nonNeg(v.greens, `world.verdicts[${i}].greens`) };
  });
  const rawInc = w.incidents ?? [];
  if (!Array.isArray(rawInc)) throw new WorldSpecError('world.incidents must be a list');
  const incidents = rawInc.map((x, i) => {
    if (!isObj(x)) throw new WorldSpecError(`world.incidents[${i}] must be a mapping`);
    onlyKeys(x, ['at_min', 'id', 'by', 'why'], `world.incidents[${i}]`);
    return { atMin: int(x.at_min, `world.incidents[${i}].at_min`), id: word(x.id, `world.incidents[${i}].id`, /^[a-z0-9][a-z0-9:._-]*$/u),
      by: word(x.by, `world.incidents[${i}].by`, /^[A-Z][A-Z0-9-]*$/u), why: typeof x.why === 'string' ? x.why : '' };
  });
  const unreadableEvidence = w.unreadable_evidence;
  if (unreadableEvidence !== undefined && unreadableEvidence !== 'incident' && unreadableEvidence !== 'landing') {
    throw new WorldSpecError('world.unreadable_evidence must be incident or landing');
  }
  if (!Array.isArray(w.ticks_min) || !w.ticks_min.length) throw new WorldSpecError('world.ticks_min must be a non-empty list of minutes');
  const ticks = w.ticks_min.map((m, i) => int(m, `world.ticks_min[${i}]`));
  if (ticks.some((m, i) => i > 0 && m <= ticks[i - 1]!)) throw new WorldSpecError('world.ticks_min must increase');
  if (ticks.length > maxTicks) throw new WorldSpecError(`world.ticks_min ${ticks.length} > run.max_ticks ${maxTicks}`);
  return { calibration, verdicts, incidents, unreadableEvidence, ticks };
}

/** The checkout's own live.ts when it carries one (pregate: the PR head — its policy path resolves inside that tree). */
async function liveOf(repoRoot: string, warnings: string[]): Promise<Live> {
  const own = join(repoRoot, 'src', 'kit', 'op-phase', 'live.ts');
  if (resolve(repoRoot) === MODULE_ROOT) return import('../../../kit/op-phase/live.js');
  if (existsSync(own)) return import(own) as Promise<Live>;
  // fail closed (review r1): the judge reads op-phase.yaml beside ITS live.ts — running this tree's judge would test another tree's
  // policy and pass a regressed one. A checkout without its own live.ts cannot be judged here.
  void warnings;
  throw new Error(`${repoRoot} 에 src/kit/op-phase/live.ts 가 없다 — 그 체크아웃의 op-phase.yaml 로 판단을 돌릴 수 없다(다른 트리 정책으로 통과시키지 않음)`);
}

export async function runCosRevertWorld(scene: ElanSimScene, ctx: WorldContext): Promise<WorldResult> {
  const world = parseCosRevertWorld(scene.world ?? {}, ctx.maxTicks);
  // the checkout's op-phase.yaml — a broken pack throws (error · exit 2), never a pass
  parsePhasePolicy(parseYaml(readFileSync(join(ctx.repoRoot, 'graphs', 'policies', 'op-phase.yaml'), 'utf8')));
  const warnings: string[] = [];
  const live = await liveOf(ctx.repoRoot, warnings);
  const T0 = Date.parse(scene.start);
  const at = (m: number) => new Date(T0 + m * MIN);
  const root = mkdtempSync(join(tmpdir(), 'elan-sim-cos-revert-'));
  const prevRoot = getTestStateRoot();
  const events: ElanSimEvent[] = [];
  const rows: ElanSimTickRow[] = [];
  try {
    setTestStateRoot(root);
    for (const d of ['loops', 'cases', 'land-graph', join('op-phase', 'jobs')]) mkdirSync(join(root, d), { recursive: true });
    const incidentPath = join(root, 'cases', 'incident.jsonl');
    const landingPath = join(root, 'land-graph', 'ledger.jsonl');
    // Malformed JSONL makes the evidence unreadable regardless of filesystem permissions.
    writeFileSync(incidentPath, world.unreadableEvidence === 'incident' ? '{\n' : '');
    writeFileSync(landingPath, world.unreadableEvidence === 'landing' ? '{\n' : '');
    const ledgerRows = (): PhaseRow[] => { try { return parseLedger(readFileSync(live.phaseLedgerPath(root), 'utf8')); } catch { return []; } };
    const verdict = (m: number, lands: number, greens: number) =>
      appendFileSync(join(root, 'loops', 'throughput-controller.jsonl'), JSON.stringify({ at: at(m).toISOString(), verdict: 'land-slots', lands, greens }) + '\n');
    const incident = (x: CosRevertWorld['incidents'][number]) =>
      appendFileSync(incidentPath, JSON.stringify({ schema: 'case-ledger/1', domain: 'incident', id: x.id, state: 'detected', at: at(x.atMin).toISOString(), by: x.by, why: x.why || x.id }) + '\n');
    // history before the calibration: the verdict rows at or before it · the signed resource plan · the dry-run job
    const c = world.calibration;
    const early = world.verdicts.filter(v => v.atMin <= c.atMin);
    if (!early.length) throw new WorldSpecError('world.verdicts needs a baseline row at or before calibration.at_min');
    for (const v of early) verdict(v.atMin, v.lands, v.greens);
    live.appendRow(root, live.resourcePlanRow(root, at(c.atMin - 4)));
    live.signResourcePlans(root, at(c.atMin - 4));
    const row: CalibrationRow = { v: 1, id: 'calibration-elan-sim-1', type: 'calibration', at: at(c.atMin).toISOString(), by: 'COS', why: `elan-sim ${scene.id}`, decision: 'recommended', phase: 'NORMAL',
      plans: [
        { name: '결정값(지금)', knobs: { [c.seat]: { [c.knob]: c.from } }, lands: { mean: 10, sd: 1 }, greens: { mean: 6, sd: 1 }, bottleneck: 'land', seeds: [1, 2, 3, 4, 5], engine: 'sim-world/fed-org', costUsdDay: null },
        { name: 'candidate', knobs: { [c.seat]: { [c.knob]: c.to } }, lands: { mean: 14, sd: 1 }, greens: { mean: 7, sd: 1 }, bottleneck: 'judge', seeds: [1, 2, 3, 4, 5], engine: 'sim-world/fed-org', costUsdDay: null },
      ], best: 'candidate', diff: { [c.seat]: { [c.knob]: { from: c.from, to: c.to } } }, targets: { landsPerHour: 20, greensPerHour: 10 } };
    writeFileSync(live.jobFile(root, 'elan-sim'), JSON.stringify({ row, table: 'elan-sim' }));
    for (const state of ['queued', 'done'] as const) live.appendRow(root, { v: 1, id: `job-elan-sim-${state}`, type: 'job', at: row.at, by: 'COS', why: 'elan-sim', kind: 'phase-dryrun', launchKey: 'elan-sim', state });
    const later = world.verdicts.filter(v => v.atMin > c.atMin);
    const deps = { spawnJob: () => {}, mail: () => 1, escalate: (k: { key: string }) => `receipt ${k.key}` };
    let seen = ledgerRows().length;
    world.ticks.forEach((m, i) => {
      // the world moves up to this minute (verdict rows · confounding incidents), then COS ticks once
      for (const v of later) if (v.atMin <= m && v.atMin > (world.ticks[i - 1] ?? -Infinity)) verdict(v.atMin, v.lands, v.greens);
      for (const x of world.incidents) if (x.atMin <= m && x.atMin > (world.ticks[i - 1] ?? -Infinity)) incident(x);
      const out = live.cosTick(root, at(m), deps as never);
      const fresh = ledgerRows().slice(seen); seen += fresh.length;
      const tick = i + 1; const acts: { row: string; line: string }[] = []; const refused: string[] = [];
      for (const r of fresh) {
        if (r.type === 'desired' && r.revertOf) { acts.push({ row: 'revert', line: `${r.id} ← ${r.revertOf}` }); events.push({ tick, kind: 'acted', row: 'revert', detail: `되돌림 ${r.id} (of ${r.revertOf}) — ${r.why}`.slice(0, 300) }); }
        else if (r.type === 'desired' && r.delegated) { acts.push({ row: 'adopt', line: r.id }); events.push({ tick, kind: 'acted', row: 'adopt', detail: `위임 채택 ${r.id} — ${r.why}`.slice(0, 300) }); }
        else if (r.type === 'verify') {
          const v = String(r.verdict);
          if (v === 'deferred') { acts.push({ row: 'defer', line: r.id }); events.push({ tick, kind: 'acted', row: 'defer', detail: `되돌림 보류 ${r.id} — ${r.why}`.slice(0, 300) }); }
          else if (v !== 'reverted') { refused.push(`verify ${v}`); events.push({ tick, kind: 'refused', row: v, detail: `검증 ${v} ${r.id} — ${r.why}`.slice(0, 300) }); }
        }
      }
      rows.push({ tick, at: at(m).toISOString(), woke: true, kpi: { name: 'reverts', value: acts.filter(a => a.row === 'revert').length, ok: null },
        judgement: (out.lines ?? []).join(' · ').slice(0, 300) || '변화 없음', actions: acts, refused, events: [], resources: { brainCalls: 0, costUsd: 0 } });
    });
    return { kind: 'world:cos-revert', events, ticks: rows, warnings };
  } finally {
    setTestStateRoot(prevRoot ?? null);
    rmSync(root, { recursive: true, force: true });
  }
}
