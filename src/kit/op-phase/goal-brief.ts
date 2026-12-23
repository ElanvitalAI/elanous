// ORGAN-GOAL-BRIEF (대표 12-22 11:17 «전체 시스템의 목표도 모르고 어디로 나아가는지 컨텍스트가 없어서인가») — the one goal every organ reads.
//
// S: the main goal of a release lived in DIRECTOR's notes. The CEO organ knew it as «greens_per_hour=10 · lands_per_hour=50»; the
//    resident Elans' brain prompt carried an agent card and a breach line, nothing about what the federation is building.
// C: a brain asked «idle_hosts 4 (contract ≤ 0) — pick» cannot rank actions by the goal, so it answers the nearest number.
// Q: where does one goal live so that each organ reads the same text on its next tick, and a stale goal is never followed?
// A: one row type `goal` in the phase ledger (op-phase@1 — the row every supervisor already converges on · no second ledger). The newest
//    row is the goal until its `until`. Only the addresses in op-phase.yaml goal_brief.writers may write it, with the CEO's words. Each
//    organ's duty is derived from its own card (goal ⊕ primary KPI), never written twice.
//
// 세 얼굴: 관측 = `eln phase goal show [--for <actor>]` / 판단 근거 = the row (by · quote · until) / 수복과 인계 = no row or an expired one
//   reads «목표 모름» with the reason and names the writers — organs keep their own KPI, and no brain ranks by a guessed goal.
import type { RowBase } from './index.js';

export interface GoalRow extends RowBase {
  readonly type: 'goal';
  /** the release it belongs to (`0.4.24`) */ readonly release: string;
  /** the main goal in one line · `why` (RowBase) = why the CEO wants it */ readonly main: string;
  readonly doneWhen: readonly string[];
  /** what must not be sacrificed for it */ readonly keep: readonly string[];
  /** today's order, most important first */ readonly priorities: readonly string[];
  readonly until: string;
  /** the CEO's own words */ readonly quote: string;
}
export interface GoalPolicy { readonly writers: readonly string[]; readonly maxUntilH: number; readonly maxItems: number; readonly maxChars: number }
export type GoalInput = Omit<GoalRow, 'v' | 'id' | 'type' | 'at' | 'until'> & { readonly untilMs: number | null };

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
/** op-phase.yaml `goal_brief:` · throws naming the bad key. */
export function parseGoalPolicy(doc: unknown): GoalPolicy {
  const g = obj(obj(doc).goal_brief);
  const num = (k: string): number => { const v = g[k]; if (typeof v !== 'number' || !(v > 0)) throw new Error(`op-phase policy: invalid goal_brief.${k}`); return v; };
  const writers = Array.isArray(g.writers) ? g.writers.filter((w): w is string => typeof w === 'string' && !!w) : [];
  if (!writers.length) throw new Error('op-phase policy: invalid goal_brief.writers');
  return { writers, maxUntilH: num('max_until_h'), maxItems: num('max_items'), maxChars: num('max_chars') };
}

/** Validate one write. Every refusal names the field; nothing is trimmed silently. */
export function decideGoal(i: GoalInput, p: GoalPolicy, now: Date, id: string): { readonly row: GoalRow } | { readonly error: string } {
  if (!p.writers.includes(i.by)) return { error: `${i.by || '(빈 이름)'} 는 목표를 쓸 수 없다 — 쓰는 이: ${p.writers.join(' · ')}` };
  if (!/^\d+\.\d+\.\d+$/u.test(i.release)) return { error: `--release ${i.release || '(없음)'} — 0.4.24 꼴` };
  for (const [name, v] of [['--main', i.main], ['--why', i.why], ['--quote', i.quote]] as const) {
    if (!v.trim()) return { error: `${name} 가 비었다` };
    if (v.length > p.maxChars) return { error: `${name} ${v.length}자 > ${p.maxChars}자` };
  }
  for (const [name, list, need] of [['--done', i.doneWhen, true], ['--keep', i.keep, true], ['--priority', i.priorities, true]] as const) {
    if (need && !list.length) return { error: `${name} 가 하나도 없다` };
    if (list.length > p.maxItems) return { error: `${name} ${list.length}개 > ${p.maxItems}개` };
    const long = list.find(x => !x.trim() || x.length > p.maxChars);
    if (long !== undefined) return { error: `${name} 항목이 비었거나 ${p.maxChars}자를 넘는다: «${long.slice(0, 40)}»` };
  }
  const left = i.untilMs === null ? NaN : i.untilMs - now.getTime();
  if (!(left > 0) || left > p.maxUntilH * 3_600_000) return { error: `--until 은 지금부터 ${p.maxUntilH}시간 안이어야 한다 (오래된 목표를 따르지 않게)` };
  const { untilMs, ...rest } = i;
  return { row: { v: 1, id, type: 'goal', at: now.toISOString(), ...rest, until: new Date(untilMs!).toISOString() } };
}

export type GoalReading = { readonly goal: GoalRow } | { readonly unknown: string };
/** The goal in force · expired or absent = unknown with the reason (an older row never comes back). */
export function goalInForce(rows: readonly { readonly type: string }[], now: number): GoalReading {
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i]!;
    if (r.type !== 'goal') continue;
    const g = r as GoalRow;
    return Date.parse(g.until) > now ? { goal: g } : { unknown: `${g.release} 목표가 ${kst(g.until)} 에 만료됐다` };
  }
  return { unknown: '목표 행이 없다' };
}
const kst = (iso: string): string => `${new Date(Date.parse(iso) + 9 * 3_600_000).toISOString().slice(5, 16).replace('T', ' ')} KST`;

/** One organ's duty, from its own card. */
export interface DutyCard { readonly address: string; readonly goal: string; readonly kpi: string }
export const dutyLine = (d: DutyCard): string => `${d.address} 의 임무: ${d.goal.trim().replace(/\s+/gu, ' ').slice(0, 240)} · 책임 숫자 ${d.kpi}`;

/** The text every organ reads. `writers` appear only when the goal is unknown (whom to ask). */
export function goalBriefText(r: GoalReading, writers: readonly string[] = []): string {
  if ('unknown' in r) return `## 판의 목표\n목표 모름 — ${r.unknown}${writers.length ? ` · 쓰는 이 ${writers.join(' · ')}` : ''}. 목표를 지어내지 않고 자기 책임 숫자만 본다.`;
  const g = r.goal;
  const list = (h: string, xs: readonly string[]): string => `${h}\n${xs.map(x => `- ${x}`).join('\n')}`;
  return [`## 판의 목표 (${g.release} · ${g.by} · ${kst(g.at)} 적음 · ${kst(g.until)} 까지)`, `목표: ${g.main}`, `왜: ${g.why}`,
    list('완료 조건', g.doneWhen), list('희생하면 안 되는 것', g.keep), list('오늘 순서', g.priorities)].join('\n');
}
