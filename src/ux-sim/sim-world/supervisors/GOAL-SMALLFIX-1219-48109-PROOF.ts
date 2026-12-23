// GOAL-SMALLFIX-1219-48109-PROOF — verifies PR #48109's repaired liaison-map.yaml after merging origin/main.
// C1: #48109's OP/TC/COS/GUARDIAN R&R updates parse cleanly with zero PUBLIC-EXPORT ceo-mark leaks.
// E1: origin/main's #48126 DIRECTOR separation and #48237 PR-INVENTORY-KPI definitions stay intact without conflict.
// U1: loadLiaisonMap and director-seat entrypoints read the repaired head cleanly with zero R&R lint errors.
import { readFileSync } from 'node:fs';
import { DEFAULT_ORG } from '../../../org/org-map.js';
import { crownSeat, DIRECTOR_SEAT, isOpFaceSeat, OP_ORGAN } from '../../../seat/director-seat.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioOutcome } from '../types.js';

interface LiaisonActorLike {
  readonly address: string;
  readonly kind: string;
  readonly up: string | null;
  readonly side: readonly string[];
  readonly area: string;
  readonly kpis: Readonly<Record<string, unknown>>;
}

interface LiaisonMapLike {
  readonly actors: ReadonlyMap<string, LiaisonActorLike>;
  readonly kpiTree: {
    readonly stages: ReadonlyArray<{ readonly kpi: string; readonly owner: string }>;
  };
}

interface LiaisonRuntimeApi {
  readonly LIAISON_MAP_PATH: string;
  parseLiaisonMap(text: string, path?: string): { map: LiaisonMapLike | null; errors: string[] };
  loadLiaisonMap(path?: string): LiaisonMapLike | null;
  lintRnr(input: {
    map: LiaisonMapLike;
    loopKpis: Map<string, string[]>;
    org: typeof DEFAULT_ORG;
  }): Array<{ level: string; code: string; message: string }>;
  readLoopAgentFacts(
    dir: string | undefined,
    dutyLookup: (d: string) => unknown,
  ): Array<{ address: string; kpis: Record<string, unknown> }>;
  resetLiaisonCacheForTest(): void;
}

const LIAISON_RUNTIME_URL = new URL('../../../kit/liaison/index.js', import.meta.url).href;
let cachedRuntime: Promise<LiaisonRuntimeApi> | null = null;

function loadLiaisonRuntime(): Promise<LiaisonRuntimeApi> {
  cachedRuntime ??= import(LIAISON_RUNTIME_URL) as Promise<LiaisonRuntimeApi>;
  return cachedRuntime;
}

export async function getLiaisonMapPath48109(): Promise<string> {
  return (await loadLiaisonRuntime()).LIAISON_MAP_PATH;
}

export async function resetLiaisonCache48109ForTest(): Promise<void> {
  (await loadLiaisonRuntime()).resetLiaisonCacheForTest();
}

const CROWN_MARK = '\u{1F451}';
const PR_INVENTORY_KPIS = [
  'open_pr_inventory',
  'pr_age_p90_h',
  'draft_stale_24h',
  'red_fail_untouched_4h',
] as const;

export interface LiaisonMerge48109Check {
  readonly ok: boolean;
  readonly failures: readonly string[];
}

export async function verifyLiaisonMerge48109(
  text: string,
  path?: string,
): Promise<LiaisonMerge48109Check> {
  const liaison = await loadLiaisonRuntime();
  const targetPath = path ?? liaison.LIAISON_MAP_PATH;
  const failures: string[] = [];
  if (/^(?:<<<<<<<|=======|>>>>>>>)/mu.test(text)) {
    failures.push('conflict-markers-present');
  }
  const { map, errors } = liaison.parseLiaisonMap(text, targetPath);
  if (!map || errors.length > 0) {
    failures.push(`parse-failed:${errors.join('; ') || 'null-map'}`);
    return { ok: false, failures };
  }

  for (const actor of map.actors.values()) {
    if (actor.area.includes(CROWN_MARK)) {
      failures.push(`ceo-mark-in-actor-area:${actor.address}`);
    }
  }

  const op = map.actors.get(OP_ORGAN);
  const director = map.actors.get(DIRECTOR_SEAT);
  const tc = map.actors.get('TC');
  const cos = map.actors.get('COS');
  const guardian = map.actors.get('GUARDIAN');

  if (!op) failures.push('missing-actor:OP');
  if (!director) failures.push('missing-actor:DIRECTOR');
  if (!tc) failures.push('missing-actor:TC');
  if (!cos) failures.push('missing-actor:COS');
  if (!guardian) failures.push('missing-actor:GUARDIAN');

  if (op) {
    if (!op.area.includes('전체 지휘자 A')) failures.push('missing-48109:OP-commander');
    if (!op.area.includes('관조·회고 A')) failures.push('missing-48109:OP-retro');
    if (!op.side.includes(DIRECTOR_SEAT)) failures.push('missing-48126:OP-side-DIRECTOR');
  }
  if (director) {
    if (director.kind !== 'seat' || director.up !== 'CROWN' || !director.side.includes(OP_ORGAN)) {
      failures.push('invalid-48126:DIRECTOR-routing');
    }
  }
  if (tc) {
    if (!tc.area.includes('목표 용량 주인 A')) failures.push('missing-48109:TC-capacity');
    if (!tc.area.includes('파이프라인 단계 회의 실행 의장')) failures.push('missing-48109:TC-chair');
    if (!tc.area.includes('하위 기관 고장 진단·수리 A')) failures.push('missing-48109:TC-repair');
    const lead = map.actors.get('RUN-DOCTOR');
    if (!lead?.area.includes('PR inventory and stale PR triage')) failures.push('missing-48237:RUN-DOCTOR-pr-inventory-area');
    for (const kpi of PR_INVENTORY_KPIS) {
      if (!(kpi in (lead?.kpis ?? {}))) failures.push(`missing-48237:RUN-DOCTOR-kpi-${kpi}`);
    }
  }
  if (cos && !cos.area.includes('카운슬 서기')) {
    failures.push('missing-48109:COS-secretary');
  }
  if (guardian) {
    if (!guardian.area.includes('자원 새너티 A')) failures.push('missing-48109:GUARDIAN-sanity');
    if (!guardian.area.includes('신병 준비 A') || !guardian.area.includes('HOST-READINESS-GATE')) {
      failures.push('missing-48109:GUARDIAN-readiness');
    }
  }

  for (const kpi of PR_INVENTORY_KPIS) {
    const stage = map.kpiTree.stages.find((row) => row.kpi === kpi);
    if (!stage || stage.owner !== 'RUN-DOCTOR') {
      failures.push(`missing-48237:kpi-tree-${kpi}`);
    }
  }

  const loopKpis = new Map(
    liaison.readLoopAgentFacts(undefined, (d) => DEFAULT_ORG.duties[d] ?? null).map((l) => [
      l.address.toUpperCase(),
      Object.keys(l.kpis),
    ]),
  );
  const rnrErrors = liaison.lintRnr({ map, loopKpis, org: DEFAULT_ORG }).filter((f) => f.level === 'error');
  for (const finding of rnrErrors) {
    failures.push(`rnr-error:${finding.code}:${finding.message}`);
  }

  return { ok: failures.length === 0, failures };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SMALLFIX-1219-48109-PROOF',
  title: 'PR #48109 merged head preserves DIRECTOR split, PR inventory KPIs, #48109 R&R clauses, and clears PUBLIC-EXPORT ceo-mark',
  async run(ctx): Promise<SimWorldScenarioOutcome> {
    const liaison = await loadLiaisonRuntime();
    liaison.resetLiaisonCacheForTest();
    const raw = readFileSync(liaison.LIAISON_MAP_PATH, 'utf8');
    const check = await verifyLiaisonMerge48109(raw, liaison.LIAISON_MAP_PATH);
    const liveMap = liaison.loadLiaisonMap(liaison.LIAISON_MAP_PATH);
    const faceOk = isOpFaceSeat(DIRECTOR_SEAT) && isOpFaceSeat(OP_ORGAN);
    const crownOk = crownSeat(() => [{ address: DIRECTOR_SEAT }]) === DIRECTOR_SEAT;
    const failures = [...check.failures];
    if (!liveMap) failures.push('live-load-failed');
    if (!faceOk) failures.push('director-face-seat-failed');
    if (!crownOk) failures.push('crown-seat-director-failed');
    ctx.recorder?.event('smallfix-48109-liaison-proof', {
      ok: failures.length === 0,
      actorCount: liveMap?.actors.size ?? 0,
      failures,
    });
    if (failures.length > 0) {
      const detail = failures.join(', ');
      return simWorldFailure(detail, detail);
    }
    return { ok: true };
  },
}];
