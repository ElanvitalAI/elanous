// kit/fleet-audit · SUP 한 장 — AUD(SUP 공간 대표 · 감독 감사관)의 4시간 체계 회의 ⊕ 21:00 하루 회고 입력 (AUD-SUP-REPRESENTATIVE ·
// 대표 11-30 10:3x «AUD 좋습니다» · 결정권은 OP 그대로 · AUD 는 «SUP 상태 보고 + 조정 제안»까지).
//
// S: the auditor already reads every loop agent each 15 min (judgeFleet) and walks the result contracts (kit/outcome-check), but
//    OP never got the SUP space on one page — only an hourly fleet summary and one card / incident mail per finding (11 of them
//    sat unanswered in COS's box, seat-state/OPS/qa-retro/20261130-09.md).
// C: the page must come from the same verdicts (no second reader), name the six SUP members by what OP calls them, and stop at
//    «report + proposal» — the auditor decides nothing for OP.
// A: pure pieces over this tick's verdicts: the slot (supSlot) · one row per member (supRows: KPI 위반 · 감시만 · 결과 계약 실패 ·
//    멈춤 = tick age · 겹침) · the abnormal lines · ≤ proposals_max deterministic proposals · the page (renderSupPage) · the OP card
//    (supCard). The numbers and the member list are graphs/policies/sup-report.yaml; the executor (fleet-audit-kind.ts) owns the doors.
//
// 세 얼굴: 관측 = the page <seat-state>/<report_dir>/<slot>.md ⊕ the card row (`sup-report:<slot>` ref) ⊕ agenda.jsonl / 판단 근거 =
//   sup-report.yaml ⊕ the auditor's own verdicts (flags · KPI state · tick age) ⊕ readbacks (failed by issuer) / 수복과 인계 = proposals
//   only — OP decides in the 체계 회의 · a member the fleet could not read is «모름» (never «정상»).
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { FleetVerdict } from './index.js';

export const SUP_REPORT_FILE = resolve(import.meta.dir, '../../../graphs/policies/sup-report.yaml');

export interface SupMember { readonly id: string; readonly address: string; readonly label: string }
export interface SupReportPolicy {
  readonly space: string; readonly representative: string;
  readonly windowH: number; readonly dailyHour: number; readonly utcOffsetMin: number;
  readonly reportDir: string; readonly agendaFile: string; readonly cardTo: string;
  readonly proposalsMax: number; readonly linesMax: number;
  readonly members: readonly SupMember[];
}

const SEAT = /^[A-Z][A-Z0-9_-]{0,63}$/u;
const ID = /^[a-z][a-z0-9-]{0,62}$/u;
const REL = /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/u;
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const up = (v: unknown): string => (typeof v === 'string' ? v.trim().toUpperCase() : '');
const int = (v: unknown, lo: number, hi: number): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi ? v : null);

/** Parse the table · null = refused (the SUP page is off). Pure. */
export function supReportPolicyFrom(raw: unknown): SupReportPolicy | null {
  const o = obj(raw);
  if (o.version !== 1) return null;
  const space = up(o.space); const representative = up(o.representative); const cardTo = up(o.card_to);
  const windowH = int(o.window_h, 1, 24); const dailyHour = int(o.daily_hour, 0, 23); const utcOffsetMin = int(o.utc_offset_min, -720, 840);
  const proposalsMax = int(o.proposals_max, 0, 10); const linesMax = int(o.lines_max, 1, 20);
  const reportDir = typeof o.report_dir === 'string' && REL.test(o.report_dir) && !o.report_dir.split('/').includes('..') ? o.report_dir : '';
  const agendaFile = typeof o.agenda_file === 'string' && /^[A-Za-z0-9._-]+$/u.test(o.agenda_file) ? o.agenda_file : '';
  if (!SEAT.test(space) || !SEAT.test(representative) || !SEAT.test(cardTo) || windowH === null || dailyHour === null || utcOffsetMin === null
    || proposalsMax === null || linesMax === null || !reportDir || !agendaFile) return null;
  const members: SupMember[] = [];
  for (const m of Array.isArray(o.members) ? o.members : []) {
    const r = obj(m); const id = typeof r.id === 'string' ? r.id.trim() : ''; const address = up(r.address); const label = typeof r.label === 'string' ? r.label.trim() : '';
    if (!ID.test(id) || !SEAT.test(address) || !label || members.some(x => x.id === id)) return null;
    members.push({ id, address, label });
  }
  if (!members.length) return null;
  return { space, representative, windowH, dailyHour, utcOffsetMin, reportDir, agendaFile, cardTo, proposalsMax, linesMax, members };
}

let cache: { key: string; policy: SupReportPolicy | null } | null = null;
/** The shipped table (cached by mtime) · null = none / refused. Never throws. */
export function readSupReportPolicy(file = SUP_REPORT_FILE): SupReportPolicy | null {
  try {
    const key = `${file}@${statSync(file).mtimeMs}`;
    if (cache?.key === key) return cache.policy;
    const policy = supReportPolicyFrom(parseYaml(readFileSync(file, 'utf8')));
    cache = { key, policy };
    return policy;
  } catch { return null; }
}

// ── slot ────────────────────────────────────────────────────────────────────────────────────────────────────────────
const HOUR = 3_600_000;
const pad = (n: number) => String(n).padStart(2, '0');
/** The slot `now` belongs to: the last local hour ≡ daily_hour (mod window_h) at or before now · `daily` = that hour is daily_hour. Pure. */
export function supSlot(now: Date, p: Pick<SupReportPolicy, 'windowH' | 'dailyHour' | 'utcOffsetMin'>): { readonly key: string; readonly daily: boolean; readonly startMs: number } {
  const localMs = now.getTime() + p.utcOffsetMin * 60_000;
  const hourMs = Math.floor(localMs / HOUR) * HOUR;
  const h = new Date(hourMs).getUTCHours();
  const back = (((h - p.dailyHour) % p.windowH) + p.windowH) % p.windowH;
  const slot = new Date(hourMs - back * HOUR);
  const key = `${slot.getUTCFullYear()}${pad(slot.getUTCMonth() + 1)}${pad(slot.getUTCDate())}-${pad(slot.getUTCHours())}`;
  return { key, daily: slot.getUTCHours() === p.dailyHour, startMs: slot.getTime() - p.utcOffsetMin * 60_000 };
}

// ── rows ────────────────────────────────────────────────────────────────────────────────────────────────────────────
export type SupState = '정상' | '이상' | '모름';
export interface SupRow {
  readonly id: string; readonly label: string; readonly address: string;
  readonly tickAgeMin: number | null; readonly stalled: boolean;
  readonly kpi: 'ok' | 'breach' | 'unknown' | 'missing';
  /** Observed breach age. Only a positive age can count as a SUP KPI anomaly or trigger a KPI proposal. */
  readonly breachMin: number | null;
  readonly watchOnly: boolean; readonly outcomeFailed: number; readonly overlaps: readonly string[];
  readonly state: SupState;
}
/** The representative's own row (it is not in its fleet — the auditor never audits itself): its own health = the age of its last
 *  audit before this tick against audit_age_max_min (the fleet's watch-only count is already on the members' rows — never twice). */
export interface SupSelf { readonly id: string; readonly auditAgeMin: number | null; readonly auditAgeMaxMin: number }

function hasKpiBreach(kpi: SupRow['kpi'], breachMin: SupRow['breachMin']): boolean {
  return kpi === 'breach' && breachMin !== null && breachMin > 0;
}

/** One row per member, from this tick's verdicts (self from `self`). Pure. */
export function supRows(p: SupReportPolicy, verdicts: readonly FleetVerdict[], self: SupSelf, outcomeFailedBy: Readonly<Record<string, number>>, overlaps: readonly string[]): SupRow[] {
  return p.members.map((m): SupRow => {
    const failed = outcomeFailedBy[m.address] ?? 0;
    const ov = overlaps.filter(o => o.split(':')[1]?.split('·').includes(m.id));
    if (m.id === self.id) {
      const stalled = self.auditAgeMin !== null && self.auditAgeMin > self.auditAgeMaxMin;
      const state: SupState = stalled || failed > 0 || ov.length ? '이상' : '정상';
      return { id: m.id, label: m.label, address: m.address, tickAgeMin: self.auditAgeMin, stalled, kpi: stalled ? 'breach' : 'ok', breachMin: null, watchOnly: false, outcomeFailed: failed, overlaps: ov, state };
    }
    const v = verdicts.find(x => x.id === m.id);
    if (!v) return { id: m.id, label: m.label, address: m.address, tickAgeMin: null, stalled: false, kpi: 'unknown', breachMin: null, watchOnly: false, outcomeFailed: failed, overlaps: ov, state: '모름' };
    const stalled = v.flags.includes('tick-stale');
    const breach = hasKpiBreach(v.kpiState, v.breachMin);
    const watchOnly = breach && v.flags.includes('watch-only');
    const state: SupState = breach || failed > 0 || ov.length || v.flags.some(flag => flag !== 'watch-only') ? '이상' : '정상';
    return { id: m.id, label: m.label, address: m.address, tickAgeMin: v.tickAgeMin, stalled, kpi: v.kpiState, breachMin: v.breachMin, watchOnly, outcomeFailed: failed, overlaps: ov, state };
  });
}

const dur = (min: number | null) => (min === null ? '?' : min >= 60 ? `${Math.floor(min / 60)}h${Math.round(min % 60) ? `${Math.round(min % 60)}m` : ''}` : `${Math.round(min)}분`);

/** The abnormal line of a row (null = 정상). Pure. */
export function supLine(r: SupRow): string | null {
  if (r.state === '정상') return null;
  if (r.state === '모름') return `${r.label}: 모름 — 집·정의를 읽지 못했다(정상 아님)`;
  const parts: string[] = [];
  if (r.stalled) parts.push(`멈춤 — 틱 ${r.tickAgeMin === null ? '없음' : `${dur(r.tickAgeMin)} 전`}`);
  if (hasKpiBreach(r.kpi, r.breachMin)) parts.push(`KPI 위반${r.breachMin !== null ? ` ${dur(r.breachMin)}` : ''}${r.watchOnly ? ' · 감시만(행동 0)' : ''}`);
  if (r.kpi === 'missing') parts.push('KPI 없음');
  if (r.outcomeFailed) parts.push(`결과 계약 실패 ${r.outcomeFailed}`);
  if (r.overlaps.length) parts.push(`겹침 ${r.overlaps.map(o => o.split(':')[0]).join(',')}`);
  return `${r.label}: ${parts.join(' · ') || '이상 깃발'}`;
}

/** ≤ proposals_max adjustment proposals — stalled first, then KPI breach (watch-only first), result-contract failures, overlaps. Pure. */
export function supProposals(rows: readonly SupRow[], max: number): string[] {
  const out: string[] = [];
  for (const r of rows.filter(x => x.stalled)) out.push(`${r.label} 멈춤 ${dur(r.tickAgeMin)} — 트리거 재발사는 AUD 사다리가 했다 · OP 결정: L0 재기동 확인 또는 수준 off`);
  for (const r of rows.filter(x => hasKpiBreach(x.kpi, x.breachMin) && !x.stalled).sort((a, b) => Number(b.watchOnly) - Number(a.watchOnly) || (b.breachMin ?? 0) - (a.breachMin ?? 0)))
    out.push(r.watchOnly ? `${r.label} 감시만 — KPI 위반 ${dur(r.breachMin)} · 행동 0 · OP 결정: 행동권(rights.actions) 추가 또는 KPI 목표 재설정` : `${r.label} KPI 위반 ${dur(r.breachMin)} — 행동 중 · OP 결정: KPI 목표·기한 재검토`);
  for (const r of rows.filter(x => x.outcomeFailed > 0)) out.push(`${r.label} 결과 계약 실패 ${r.outcomeFailed} — 계약 기한(within_min) 재검토 또는 행동 수정 (kit/outcome-check contracts.yaml)`);
  for (const o of [...new Set(rows.flatMap(r => r.overlaps))]) out.push(`겹침 ${o.split(':')[0]} — ${(o.split(':')[1] ?? '').split('·').join('·')} 가 함께 진다 · OP 결정: 주인 하나로`);
  return out.slice(0, Math.max(0, max));
}

// ── agenda (AUD's own decision requests → the next page's «체계 회의 안건») ─────────────────────────────────────────────
export interface SupAgendaRow { readonly at: string; readonly key: string; readonly to: string; readonly id: number | string | null; readonly line: string }
export function appendSupAgenda(file: string, row: SupAgendaRow): boolean {
  try { mkdirSync(dirname(file), { recursive: true }); appendFileSync(file, `${JSON.stringify({ ...row, line: row.line.replace(/\s+/gu, ' ').slice(0, 240) })}\n`); return true; } catch { return false; }
}
export function readSupAgenda(file: string, sinceMs: number, untilMs: number): SupAgendaRow[] {
  if (!existsSync(file)) return [];
  try {
    return readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap((l): SupAgendaRow[] => {
      try { const r = JSON.parse(l) as SupAgendaRow; const t = Date.parse(r.at); return Number.isFinite(t) && t >= sinceMs && t < untilMs ? [r] : []; } catch { return []; }
    });
  } catch { return []; }
}

// ── page ⊕ card ─────────────────────────────────────────────────────────────────────────────────────────────────────
export interface SupPageInput {
  readonly slot: { readonly key: string; readonly daily: boolean };
  readonly at: string; readonly windowH: number;
  readonly rows: readonly SupRow[]; readonly proposals: readonly string[];
  readonly agenda: readonly SupAgendaRow[]; readonly outcomeLine: string;
}
const KPI_KO = { ok: '충족', breach: '위반', unknown: '모름', missing: 'KPI 없음' } as const;

/** The page (markdown · SCQA). Pure. */
export function renderSupPage(p: SupReportPolicy, i: SupPageInput): string {
  const bad = i.rows.filter(r => r.state !== '정상');
  const n = { kpi: i.rows.filter(r => hasKpiBreach(r.kpi, r.breachMin)).length, watch: i.rows.filter(r => r.watchOnly).length, stall: i.rows.filter(r => r.stalled).length,
    fail: i.rows.reduce((a, r) => a + r.outcomeFailed, 0), overlap: new Set(i.rows.flatMap(r => r.overlaps)).size };
  const table = i.rows.map(r => `| ${r.label} | ${r.tickAgeMin === null ? '—' : dur(r.tickAgeMin)}${r.stalled ? ' ⛔' : ''} | ${KPI_KO[r.kpi]}${r.breachMin !== null ? ` ${dur(r.breachMin)}` : ''} | ${r.watchOnly ? '예' : '—'} | ${r.outcomeFailed || '—'} | ${r.overlaps.length ? r.overlaps.map(o => o.split(':')[0]).join(', ') : '—'} | ${r.state} |`);
  return [
    `# SUP 한 장 ${i.slot.key}${i.slot.daily ? ' (하루 회고 · 24h)' : ''} — ${p.representative} (SUP 대표 · 감독 감사관)`,
    '',
    `- 창: ${i.windowH}h · 작성 ${i.at} · 결정권 = ${p.cardTo} · ${p.representative} 는 보고 ⊕ 조정 제안까지`,
    '',
    `## S — 상황`,
    `SUP 루프 에이전트 ${i.rows.length}종 중 이상 ${bad.length} (KPI 위반 ${n.kpi} · 감시만 ${n.watch} · 멈춤 ${n.stall} · 결과 계약 실패 ${n.fail} · 겹침 ${n.overlap}).`,
    '',
    '| 루프 에이전트 | 틱 나이 | KPI | 감시만 | 결과 계약 실패 | 겹침 | 판정 |',
    '|---|---|---|---|---|---|---|',
    ...table,
    '',
    `## C — 이상`,
    ...(bad.length ? bad.map(r => `- ${supLine(r)}`) : ['- 없음']),
    '',
    `## Q — ${p.cardTo} 체계 회의가 정할 것`,
    `- 결정 요청(안건) ${i.agenda.length}${i.agenda.length ? '' : ' — 없음'}`,
    ...i.agenda.slice(-10).map(a => `  - ${a.at.slice(11, 16)}Z ${a.key}${a.id !== null ? ` (${typeof a.id === 'number' ? `#${a.id}` : a.id})` : ''}: ${a.line}`),
    '',
    `## A — 조정 제안 (${p.representative} 제안 · 결정 ${p.cardTo})`,
    ...(i.proposals.length ? i.proposals.map((x, k) => `${k + 1}. ${x}`) : ['- 조정 없음 — 유지']),
    '',
    `## 결과 계약 요약`,
    `- ${i.outcomeLine}`,
    '',
  ].join('\n');
}

/** The OP card (≤ lines_max abnormal lines ⊕ proposals ⊕ the page path) · kind decision when anything is abnormal, info when not. Pure. */
export function supCard(p: SupReportPolicy, i: SupPageInput, pagePath: string): { readonly body: string; readonly kind: 'decision' | 'info' } {
  const bad = i.rows.filter(r => r.state !== '정상');
  const head = `[${p.representative} · sup-report] SUP 한 장 ${i.slot.key}${i.slot.daily ? ' 하루 회고' : ''} — ${i.rows.length}종 중 이상 ${bad.length}${i.agenda.length ? ` · 결정 요청 ${i.agenda.length}` : ''}`;
  const lines = bad.slice(0, p.linesMax).map(r => `· ${supLine(r)}`);
  const props = i.proposals.length ? [`제안: ${i.proposals.map((x, k) => `${k + 1}) ${x}`).join(' / ')}`] : ['제안: 조정 없음'];
  return { body: [head, ...lines, ...props, `한 장: ${pagePath}`].join('\n').slice(0, 1800), kind: bad.length || i.agenda.length ? 'decision' : 'info' };
}

/** Where the page and the agenda live under the seat-state root. */
export const supPaths = (seatState: string, p: Pick<SupReportPolicy, 'reportDir' | 'agendaFile'>, slotKey: string) => ({
  dir: join(seatState, p.reportDir), page: join(seatState, p.reportDir, `${slotKey}.md`), agenda: join(seatState, p.reportDir, p.agendaFile),
});

// ── live readers' pure halves ───────────────────────────────────────────────────────────────────────────────────────
/** Result-contract failures whose deadline fell in [sinceMs, untilMs), by member address (the readback issuer `by` · the door rows
 *  the representative walks — `checker` set — count for the representative). Unmeasured rows count too (never «fine»). Pure. */
export function supFailedBy(p: SupReportPolicy, rows: ReadonlyArray<{ readonly by: string; readonly state: string; readonly deadlineAt: string; readonly checker?: string }>, sinceMs: number, untilMs: number): Record<string, number> {
  const members = new Set(p.members.map(m => m.address));
  const out: Record<string, number> = {};
  for (const r of rows) {
    if (r.state !== 'failed') continue;
    const t = Date.parse(r.deadlineAt);
    if (!Number.isFinite(t) || t < sinceMs || t >= untilMs) continue;
    const who = r.checker ? p.representative : r.by.trim().toUpperCase();
    if (members.has(who)) out[who] = (out[who] ?? 0) + 1;
  }
  return out;
}

/** KPIs two or more members own (kit/supervisor-index accountability rows: `owners` ⊕ `agent:<id>` declarations) → `<kpi>:<id>·<id>`. Pure. */
export function supOverlaps(p: SupReportPolicy, kpis: ReadonlyArray<{ readonly kpi: string; readonly declaredBy: readonly string[]; readonly owners: readonly string[] }>): string[] {
  const ids = new Set(p.members.map(m => m.id));
  return kpis.flatMap(k => {
    const who = [...new Set([...k.owners, ...k.declaredBy.filter(d => d.startsWith('agent:')).map(d => d.slice(6))])].filter(id => ids.has(id)).sort();
    return who.length >= 2 ? [`${k.kpi}:${who.join('·')}`] : [];
  });
}
