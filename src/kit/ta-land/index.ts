// kit/ta-land — TA-LAND-NORMALIZE (대표 11-30 05:2x «손탭 정상화, TA 정상화 둘 다 누가 책임소재를 쥐고 있는지 명확하게 어싸인하고
// 액션이 없지 않도록 바로 조치»).
//
// S: «TA 런이 착지까지 가는 비율»은 하니스 finish-rate(launched · landed · landingRate)로 이미 재고 있었지만 어느 감독의 KPI 도
//    아니었다 — 낮아도 아무도 처방하지 않았고, 같은 꼴로 죽는 런은 부검 원장에 줄만 쌓였다.
// C: 비율은 measureFinish(24h 시작한 하니스 런 ⊕ 머지된 self-impl/ PR)가 · 죽음의 꼴은 부검반(autopsy-agent · run-doctor 의
//    감독 그래프) 원장이 · 처방 문은 이미 있는 그래프(run-supervisor 좀비 닫기 · run-doctor 재실행 · autopsy 분류)가 갖고 있다.
// A: 이 kit 은 순수 계산만 한다 — 비율 KPI · 창 안 꼴별 수 · 꼴 → 처방(정책 팩의 첫 접두 일치 · 그 그래프 한 번 다시 돌림) ·
//    같은 꼴 pattern_repeat 회 = 상류 칸 하나(주인 = 정책 팩 cell.owner · 오늘 cells_per_day 까지) · 창에서 사라진 꼴 = 사건 닫음.
//    숫자 = graphs/triggers/ta-land-rate.yaml body.policies · 꼴 표 = graphs/policies/ta-land.yaml · 사건 기억 = kit/case-ledger.
//
// 세 얼굴: 관측 = FinishMetrics ⊕ 부검 행 / 판단 근거 = 정책 팩(접두 → 처방) ⊕ policies 숫자 / 수복과 인계 = 처방(한 꼴 한 번 ·
//   episode 마다) → 같은 꼴 반복 = 상류 칸(구조) → 비율 미달 지속 = 런타임 KPI 카드(L0 = 그래프 loop.owner).

export interface TaLandPolicy {
  readonly rateMin: number;
  /** a death class seen this many times inside the pattern window → one upstream cell */
  readonly patternRepeat: number;
  readonly patternWindowH: number;
  readonly cellsPerDay: number;
}
export const TA_LAND_POLICY_NAMES = ['ta_land_rate_min', 'ta_pattern_repeat', 'ta_pattern_window_h', 'ta_cells_per_day'] as const;
export function taLandPolicy(pn: (name: string) => number): TaLandPolicy {
  return { rateMin: pn('ta_land_rate_min'), patternRepeat: pn('ta_pattern_repeat'), patternWindowH: pn('ta_pattern_window_h'), cellsPerDay: pn('ta_cells_per_day') };
}

/** One classified death (the autopsy ledger row as this kit needs it). */
export interface DeathRow { readonly id: string; readonly at: string; readonly kind: string; readonly ref: string; readonly cls: string }
export interface Prescription { readonly match: string; readonly trigger: string; readonly why: string }
export interface TaLandPack { readonly include: readonly string[]; readonly exclude: readonly string[]; readonly prescriptions: readonly Prescription[]; readonly cell: { readonly owner: string; readonly priority: string; readonly prefix: string } }

/** Parse graphs/policies/ta-land.yaml (already YAML-parsed) · throws with the reason (the tick's goal deadline reports it). */
export function parseTaLandPack(doc: unknown): TaLandPack {
  const o = doc && typeof doc === 'object' && !Array.isArray(doc) ? doc as Record<string, unknown> : null;
  if (!o) throw new Error('ta-land pack: not a mapping');
  const include = Array.isArray(o.include) ? o.include.filter((x): x is string => typeof x === 'string' && x.length > 0) : [];
  if (!include.length) throw new Error('ta-land pack: include: needs at least one class prefix');
  const exclude = Array.isArray(o.exclude) ? o.exclude.filter((x): x is string => typeof x === 'string' && x.length > 0) : [];
  const prescriptions = (Array.isArray(o.prescriptions) ? o.prescriptions : []).map((r, i) => {
    const x = r && typeof r === 'object' ? r as Record<string, unknown> : {};
    if (typeof x.match !== 'string' || typeof x.trigger !== 'string' || !/^[a-z][a-z0-9-]{0,62}$/u.test(x.trigger)) throw new Error(`ta-land pack: prescriptions[${i}] needs match and a trigger graph id`);
    return { match: x.match, trigger: x.trigger, why: typeof x.why === 'string' ? x.why : '' };
  });
  if (!prescriptions.length) throw new Error('ta-land pack: prescriptions: is empty');
  const c = o.cell && typeof o.cell === 'object' ? o.cell as Record<string, unknown> : {};
  const owner = typeof c.owner === 'string' ? c.owner.toUpperCase() : '';
  if (!/^[A-Z][A-Z0-9_-]{0,63}$/u.test(owner)) throw new Error('ta-land pack: cell.owner (the seat that fixes the structure) is required');
  return { include, exclude, prescriptions, cell: { owner, priority: typeof c.priority === 'string' ? c.priority : 'P2', prefix: typeof c.prefix === 'string' && c.prefix ? c.prefix : 'TA-LAND' } };
}

/** The prescription for one class: the first `match` that prefixes it (`*` = any). */
export function prescriptionFor(cls: string, pack: TaLandPack): Prescription | null {
  return pack.prescriptions.find(p => p.match === '*' || cls.startsWith(p.match)) ?? null;
}

/** Classes inside the pattern window (included prefixes only), each with its deaths (oldest first). */
export function patternCounts(rows: readonly DeathRow[], pack: TaLandPack, p: TaLandPolicy, now: Date): Map<string, DeathRow[]> {
  const since = now.getTime() - p.patternWindowH * 3_600_000;
  const by = new Map<string, DeathRow[]>();
  const seen = new Set<string>();
  for (const r of rows) {
    const at = Date.parse(r.at);
    if (!Number.isFinite(at) || at < since || at > now.getTime() || seen.has(r.id)) continue;
    if (!pack.include.some(x => r.cls.startsWith(x)) || pack.exclude.some(x => r.cls.startsWith(x))) continue;
    seen.add(r.id);
    by.set(r.cls, [...(by.get(r.cls) ?? []), r]);
  }
  for (const v of by.values()) v.sort((a, b) => a.at.localeCompare(b.at));
  return by;
}

export const cellIdForClass = (cls: string, pack: TaLandPack): string =>
  `${pack.cell.prefix}-${cls.toUpperCase().replace(/[^A-Z0-9]+/gu, '-').replace(/^-|-$/gu, '').slice(0, 48)}`;

/** One open episode of one class (the kit/case-ledger case, folded). */
export interface ClassEpisode { readonly cls: string; readonly state: 'detected' | 'acting' | 'resolved' | 'escalated'; readonly prescribed: boolean; readonly cell: string | null }
export type TaStep =
  | { readonly action: 'prescribe'; readonly cls: string; readonly trigger: string; readonly why: string }
  | { readonly action: 'upstream-cell'; readonly cls: string; readonly cellId: string; readonly why: string }
  | { readonly action: 'settle'; readonly cls: string; readonly why: string };

/**
 * Per class in the window: no prescription this episode → prescribe (its graph runs once more) · seen ≥ pattern_repeat and no
 * cell yet (ours or the autopsy's for the same class) → one upstream cell (≤ cells_per_day minus today's) · an open episode
 * whose class left the window → settle (the case closes). Unknown class (no prescription matches) → straight to the cell rung.
 */
export function planTaLand(counts: ReadonlyMap<string, readonly DeathRow[]>, episodes: readonly ClassEpisode[], pack: TaLandPack, p: TaLandPolicy,
  cellsToday: number, existingCell: (cls: string) => string | null): TaStep[] {
  const ep = new Map(episodes.filter(e => e.state !== 'resolved').map(e => [e.cls, e] as const));
  const out: TaStep[] = []; const cells: TaStep[] = [];
  for (const [cls, rows] of [...counts].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))) {
    const e = ep.get(cls);
    const rx = prescriptionFor(cls, pack);
    if (rx && !e?.prescribed && e?.state !== 'escalated') out.push({ action: 'prescribe', cls, trigger: rx.trigger, why: `${cls} ${rows.length}회 — ${rx.why || rx.trigger}` });
    if (rows.length >= p.patternRepeat && !e?.cell && !existingCell(cls)) cells.push({ action: 'upstream-cell', cls, cellId: cellIdForClass(cls, pack), why: `${cls} ${rows.length}회/${p.patternWindowH}h — 같은 처방 반복 대신 상류 구조 수리` });
  }
  for (const e of ep.values()) if (!counts.has(e.cls)) out.push({ action: 'settle', cls: e.cls, why: `${e.cls} 창(${p.patternWindowH}h)에서 사라짐` });
  return [...out, ...cells.slice(0, Math.max(0, p.cellsPerDay - cellsToday))];
}

/** The KPI line pieces from the finish metrics (null rate = unknown — never 0). */
export function rateLine(m: { launched: number | null; landed: number | null; landingRate: number | null; reasons?: Record<string, string | undefined> }, p: TaLandPolicy): string {
  const pct = m.landingRate === null ? `모름${m.reasons?.landingRate ? ` (${m.reasons.landingRate.split('\n')[0]!.slice(0, 80)})` : ''}` : `${Math.round(m.landingRate * 100)}%`;
  return `TA 착지율 ${pct} (24h 착지 ${m.landed ?? '?'} / 시작 ${m.launched ?? '?'}) · 목표 ≥ ${Math.round(p.rateMin * 100)}%`;
}
