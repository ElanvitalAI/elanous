// BOARD-PULL (BRD-SUPPLY-PULL-ACTS) — the board steward's pull door: an unowned ready cell from a later open board onto the working
// board. 세 얼굴: 관측 = the move's history row (by · reason) ⊕ BRD rights-turn lines / 판단 근거 = graphs/policies/board-pull.yaml
// (seats · priorities) / 수복과 인계 = a refused pull names the reason (the BRD turn carries it as a fact) · undo = the forward move.
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import type { ChecklistItem } from './checklist.js';
import type { ReleaseSchedule } from './release-schedule.js';

export interface BoardPullPolicy { readonly seats: readonly string[]; readonly priorities: readonly string[] }

const POLICY_URL = new URL('../../graphs/policies/board-pull.yaml', import.meta.url);

/** graphs/policies/board-pull.yaml · a missing or malformed file = nobody may pull (fail-closed: the seat door stays). */
export function loadBoardPullPolicy(raw?: string): BoardPullPolicy {
  try {
    const p = parse(raw ?? readFileSync(POLICY_URL, 'utf8')) as { seats?: unknown; priorities?: unknown };
    const list = (v: unknown) => Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x.trim()).map(x => x.trim().toUpperCase()) : [];
    return { seats: list(p?.seats), priorities: list(p?.priorities) };
  } catch { return { seats: [], priorities: [] }; }
}

const unowned = (owner: string | undefined) => !owner || !owner.trim() || owner.trim() === '-' || owner.trim().toUpperCase() === 'POOL';
const done = (s: string | undefined) => s === 'green' || s === 'done';

export interface BoardPullInput {
  readonly id: string; readonly from: string; readonly to: string; readonly seat: string;
  readonly rows: readonly ReleaseSchedule[];   // sorted by version
  readonly snapshots: ReadonlyMap<string, readonly ChecklistItem[]>;
  readonly backlog: readonly string[]; readonly released: string | null | undefined; readonly now: number;
  readonly order: (a: string, b: string) => number;
  readonly policy?: BoardPullPolicy;
}

/** null = not a steward pull (the caller keeps its seat door) · { ok } = allowed · { why } = a steward pull refused with its reason. */
export function boardPullDecision(i: BoardPullInput): null | { ok: true } | { ok: false; why: string } {
  const policy = i.policy ?? loadBoardPullPolicy();
  if (!policy.seats.includes(i.seat.toUpperCase()) || i.order(i.to, i.from) >= 0) return null;
  const open = (r: ReleaseSchedule) => !i.backlog.includes(r.version) && Date.parse(r.landBy ?? r.cutAt) > i.now;
  const working = i.rows.find(r => (!i.released || i.order(r.version, i.released) > 0) && open(r));
  if (!working || working.version !== i.to) return { ok: false, why: `당김은 지금 판(${working?.version ?? '없음'})으로만` };
  const source = i.rows.find(r => r.version === i.from);
  if (!source || i.backlog.includes(i.from)) return { ok: false, why: `${i.from}: 일정 없는 판·백로그에서는 당기지 않는다` };
  // r1 hardening: only from an open board within next ⊕ next-next of the working board (the declared pull.boards reach)
  const later = i.rows.filter(r => i.order(r.version, working.version) > 0 && open(r)).slice(0, 2).map(r => r.version);
  if (!later.includes(i.from)) return { ok: false, why: `${i.from}: 지금 판 다음·다다음의 열린 판에서만 당긴다` };
  const item = i.snapshots.get(i.from)?.find(c => c.id === i.id);
  if (!item) return { ok: false, why: `없는 칸: ${i.id}` };
  if (item.status !== 'yellow') return { ok: false, why: `${i.id}: 노랑 칸만 당긴다(지금 ${item.status})` };
  if (!unowned(item.owner)) return { ok: false, why: `${i.id}: 주인 있는 칸(${item.owner}) — 주인이 옮긴다` };
  if (!policy.priorities.includes(String(item.priority ?? '').toUpperCase())) return { ok: false, why: `${i.id}: 우선순위 ${item.priority ?? '없음'} — ${policy.priorities.join('/')} 만 당긴다` };
  const where = new Map<string, { v: string; s: string | undefined }>();
  for (const [v, items] of i.snapshots) for (const c of items) if (!where.has(c.id) || !done(where.get(c.id)!.s)) where.set(c.id, { v, s: c.status });
  for (const p of item.predecessors ?? []) {
    const w = where.get(p);
    if (w && !done(w.s) && i.order(w.v, i.to) > 0) return { ok: false, why: `${i.id}: 선행 칸 ${p}(${w.v})이 지금 판 뒤에 있다` };
  }
  return { ok: true };
}
