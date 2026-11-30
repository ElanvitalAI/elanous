// els layout audit — who ran a layout command (ORG-CHANGE-ALWAYS-TO-OP · 대표 11-30 11:0x «배치도 그렇고요 els»).
//
// S: the els journal (<state>/els/journal.json) is a snapshot — it shows that the TC tab now sits in the TC space, never who
//    moved it. OP's 배치 카드 must say «누가(명령 주체)».
// A: the server appends ONE line per successful layout request (new · move-tab · rename · close · close-tab · close-workspace ·
//    coordinator) to <state>/els/layout-audit.jsonl: the request's ids (ws · tab · pane · id · name · seat · title) ⊕ the
//    verified caller seat. Ids and names only — never a command line or text. kit/org-change attributes each journal diff to
//    the newest line on the same tab / space / seat (src/loop-agent/v3/org-change-kind.ts).
// 세 얼굴: 관측 = the jsonl / 판단 근거 = none here (a record) / 수복과 인계 = fail-soft: a failed append never fails the request —
//   the card then says «명령 주체 모름».
import { appendFileSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const LAYOUT_OPS: readonly string[] = ['new', 'move-tab', 'rename', 'close', 'close-tab', 'close-workspace', 'coordinator'];
export const layoutAuditPath = (stateRoot: string): string => join(stateRoot, 'els', 'layout-audit.jsonl');

const pick = (r: Record<string, unknown>, k: string): string | undefined => (typeof r[k] === 'string' && (r[k] as string).length <= 200 ? r[k] as string : undefined);

/** One line for a successful layout request · anything else (or a failed write) does nothing. */
export function recordLayout(stateRoot: string, request: { readonly op: string }, result: { readonly exitCode: number; readonly message?: string }, actor: string | undefined, now = new Date()): void {
  if (!LAYOUT_OPS.includes(request.op) || result.exitCode !== 0) return;
  try {
    const r = request as unknown as Record<string, unknown>;
    let pane: string | undefined;
    if (request.op === 'new') { try { const m = JSON.parse(result.message ?? '{}') as { pane?: unknown }; pane = typeof m.pane === 'string' ? m.pane : undefined; } catch { pane = undefined; } }
    const row: Record<string, unknown> = { at: now.toISOString(), op: request.op, actor: actor && actor !== 'unknown' ? actor : 'unknown' };
    for (const k of ['ws', 'tab', 'id', 'kind', 'name', 'title']) { const v = pick(r, k); if (v !== undefined) row[k] = v; }
    const p = pane ?? pick(r, 'pane'); if (p !== undefined) row.pane = p;
    const seat = pick(r, 'uniqueSeat') ?? pick(r, 'seat'); if (seat !== undefined) row.seat = seat;
    const file = layoutAuditPath(stateRoot);
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, `${JSON.stringify(row)}\n`);
  } catch { /* fail-soft: the layout request already happened */ }
}

/** The lines at/after `sinceMs` (the tail only · unreadable = []). */
export function readLayoutAudit(stateRoot: string, sinceMs: number, tailBytes = 256 * 1024): Array<Record<string, unknown>> {
  const file = layoutAuditPath(stateRoot);
  try {
    const size = statSync(file).size;
    const text = readFileSync(file, 'utf8');
    const tail = size > tailBytes ? text.slice(text.length - tailBytes) : text;
    return tail.split('\n').flatMap(l => { try { const r = JSON.parse(l) as Record<string, unknown>; return typeof r.at === 'string' && Date.parse(r.at) >= sinceMs ? [r] : []; } catch { return []; } });
  } catch { return []; }
}
