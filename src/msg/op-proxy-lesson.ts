import { Database } from 'bun:sqlite';
import { defaultMsgStorePath } from './msg-path.js';
import { PROXY_PRINCIPAL } from '../proxy/proxy-principal.js';

/** Only explicit, line-labelled source text is a lesson, not an inferred cause or prediction. */
function sourceLesson(body: string): { why?: string; signal?: string; action?: string } {
  const result: { why?: string; signal?: string; action?: string } = {};
  for (const line of body.split(/\r?\n/)) {
    const match = line.match(/^\s*(?:[-*]\s*)?(놓친 이유|왜 놓쳤는지|원인|다음 감지 신호|다음 신호|행동)\s*[:：]\s*(\S.*)\s*$/);
    if (!match) continue;
    const value = match[2]!.trim();
    if (['놓친 이유', '왜 놓쳤는지', '원인'].includes(match[1]!)) result.why ??= value;
    else if (['다음 감지 신호', '다음 신호'].includes(match[1]!)) result.signal ??= value;
    else result.action ??= value;
  }
  return result;
}

const AFTER_OUTCOME = /^after:\d+$/u;

function hasValidAfter(outcome: string | null | undefined): outcome is string {
  return typeof outcome === 'string' && AFTER_OUTCOME.test(outcome);
}

/** Durable draft, keyed by the originating message; blank fields are explicitly unverified. */
export function recordProxyLesson(db: Database, message: { id: number; from: string; body: string; createdAt: string }): boolean {
  if (message.from !== PROXY_PRINCIPAL || !message.body.startsWith('[Claude OP 대행]')) return false;
  const hasMessages = db.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='msg_messages'").get();
  db.exec(`CREATE TABLE IF NOT EXISTS op_proxy_lesson_drafts (
    message_id INTEGER PRIMARY KEY,
    created_at TEXT NOT NULL,
    evidence TEXT NOT NULL,
    structural_hypothesis TEXT,
    next_signal TEXT,
    action TEXT,
    outcome TEXT
  )`);
  if (hasMessages) {
    const stored = db.query('SELECT recipient FROM msg_messages WHERE id=?').get(message.id) as { recipient: string } | null;
    if (stored && stored.recipient !== 'OP' && stored.recipient !== 'ALL') return false;
  }
  const result = db.query(`INSERT OR IGNORE INTO op_proxy_lesson_drafts(message_id, created_at, evidence) VALUES (?, ?, ?)`).run(message.id, message.createdAt, `msg:${message.id}`);
  const current = db.query('SELECT structural_hypothesis, next_signal, action, outcome FROM op_proxy_lesson_drafts WHERE message_id=?').get(message.id) as { structural_hypothesis: string | null; next_signal: string | null; action: string | null; outcome: string | null };
  // Preserve existing judged fields and after-boundary bytes on repeated rescans/readbacks.
  if (current.structural_hypothesis !== null && current.next_signal !== null && current.action !== null && hasValidAfter(current.outcome)) {
    return result.changes > 0;
  }
  const source = sourceLesson(message.body);
  // A one-line notice does not establish a future signal or a judged action.
  // Only follow explicit, earlier message references OP can actually read. Never infer
  // a missed cause from an operation name or a generic notice.
  const refs = [...message.body.matchAll(/\bmsg:(\d+)\b/g)]
    .map(m => Number(m[1])).filter(id => Number.isSafeInteger(id) && id < message.id).slice(0, 20);
  const missing = { why: !current.structural_hypothesis, signal: !current.next_signal, action: !current.action };
  const evidence = new Set([`msg:${message.id}`]);
  if (hasMessages) for (const id of new Set(refs)) {
    const ref = db.query("SELECT body FROM msg_messages WHERE id=? AND recipient IN ('OP','ALL')").get(id) as { body: string } | null;
    if (!ref) continue;
    const fields = sourceLesson(ref.body);
    let used = false;
    for (const key of ['why', 'signal', 'action'] as const) {
      if (missing[key] && !source[key] && fields[key]) { source[key] = fields[key]; used = true; }
    }
    if (used) evidence.add(`msg:${id}`);
  }
  if (evidence.size > 1) db.query('UPDATE op_proxy_lesson_drafts SET evidence=? WHERE message_id=? AND evidence=?')
    .run([...evidence].join(' · '), message.id, `msg:${message.id}`);
  // Fill only missing values, so rescanning never overwrites a judged lesson.
  db.query(`UPDATE op_proxy_lesson_drafts SET
    structural_hypothesis=coalesce(structural_hypothesis, ?),
    next_signal=coalesce(next_signal, ?), action=coalesce(action, ?),
    outcome=CASE WHEN outcome IS NULL AND next_signal IS NULL AND ? IS NOT NULL THEN ? ELSE outcome END
    WHERE message_id=?`).run(source.why ?? null, source.signal ?? null, source.action ?? null,
      source.signal ?? null, `after:${message.id}`, message.id);
  return result.changes > 0;
}

/** Recover drafts missed after a committed message; safe to repeat without overwriting edits. */
export function rescanProxyLessons(db: Database): number {
  const rows = db.query(`SELECT id, sender, body, created_at FROM msg_messages
    WHERE recipient IN ('OP','ALL') AND sender = ? AND substr(body, 1, length(?)) = ?`).all(
      PROXY_PRINCIPAL, '[Claude OP 대행]', '[Claude OP 대행]',
    ) as Array<{ id: number; sender: string; body: string; created_at: string }>;
  return db.transaction(() => {
    let inserted = 0;
    for (const row of rows) {
      if (recordProxyLesson(db, { id: row.id, from: row.sender, body: row.body, createdAt: row.created_at })) inserted++;
    }
    return inserted;
  }).immediate();
}

/** Save an explicitly judged lesson while preserving any existing `after:<n>` baseline on re-fill. */
export function fillProxyLesson(db: Database, id: number, why: string, signal: string, action: string): void {
  if (![why, signal, action].every(x => x.trim().length > 0)) throw new Error('why, signal and action are required');
  const existing = db.query(`SELECT d.structural_hypothesis, d.next_signal, d.action, d.outcome
    FROM op_proxy_lesson_drafts d JOIN msg_messages m ON m.id=d.message_id
    WHERE d.message_id=? AND m.recipient IN ('OP','ALL')`).get(id) as {
      structural_hypothesis: string | null; next_signal: string | null; action: string | null; outcome: string | null;
    } | null;
  if (!existing) throw new Error(`No proxy lesson for msg:${id}`);
  const nextWhy = why.trim();
  const nextSignal = signal.trim();
  const nextAction = action.trim();
  const nextOutcome = hasValidAfter(existing.outcome)
    ? existing.outcome
    : `after:${(db.query('SELECT coalesce(max(id), 0) AS n FROM msg_messages').get() as { n: number }).n}`;
  if (
    existing.structural_hypothesis === nextWhy
    && existing.next_signal === nextSignal
    && existing.action === nextAction
    && existing.outcome === nextOutcome
  ) return;
  db.query('UPDATE op_proxy_lesson_drafts SET structural_hypothesis=?, next_signal=?, action=?, outcome=? WHERE message_id=?')
    .run(nextWhy, nextSignal, nextAction, nextOutcome, id);
}

export type ProxyLessonState = '교훈필드결손' | '원문근거부족' | '후속미관측' | '실제후속';

export interface ProxyLessonEntry {
  readonly messageId: number;
  readonly state: ProxyLessonState;
  readonly after: number | null;
  readonly hitMsgId: number | null;
  readonly line: string;
}

export interface ProxyLessonPartition {
  readonly recent1h: number;
  readonly total: number;
  readonly counts: Readonly<Record<ProxyLessonState, number>>;
  readonly entries: readonly ProxyLessonEntry[];
  readonly kpiLine: string;
}

function stateBadge(state: ProxyLessonState): string {
  switch (state) {
    case '교훈필드결손': return '미작성(교훈필드결손)';
    case '원문근거부족': return '미완(원문근거부족)';
    case '후속미관측': return '후속미관측';
    case '실제후속': return '실제후속';
  }
}

function formatKpiLine(recent1h: number, total: number, counts: Readonly<Record<ProxyLessonState, number>>): string {
  return `- 대행 KPI: 최근 1시간 ${recent1h}건 · 누적 ${total}건 · 교훈필드결손 ${counts['교훈필드결손']}건 · 원문근거부족 ${counts['원문근거부족']}건 · 후속미관측 ${counts['후속미관측']}건 · 실제후속 ${counts['실제후속']}건`;
}

/** Rescan and partition proxy lessons into lesson-field-missing, source-insufficient, followup-unobserved, and followup-observed states. */
export function partitionProxyLessons(db: Database, now = new Date()): ProxyLessonPartition {
  rescanProxyLessons(db);
  const emptyCounts: Record<ProxyLessonState, number> = {
    '교훈필드결손': 0,
    '원문근거부족': 0,
    '후속미관측': 0,
    '실제후속': 0,
  };
  const table = db.query("SELECT name FROM sqlite_master WHERE type='table' AND name='op_proxy_lesson_drafts'").get();
  if (!table) {
    return { recent1h: 0, total: 0, counts: emptyCounts, entries: [], kpiLine: formatKpiLine(0, 0, emptyCounts) };
  }
  const rows = db.query(`SELECT d.*, m.body FROM op_proxy_lesson_drafts d JOIN msg_messages m ON m.id=d.message_id WHERE m.recipient IN ('OP','ALL') ORDER BY d.message_id`).all() as Array<any>;
  const since = new Date(now.getTime() - 3_600_000).toISOString();
  const recent1h = rows.filter(r => r.created_at >= since && r.created_at <= now.toISOString()).length;
  const counts: Record<ProxyLessonState, number> = { ...emptyCounts };
  const entries: ProxyLessonEntry[] = rows.map(r => {
    const after = hasValidAfter(r.outcome) ? Number(r.outcome.slice(6)) : null;
    const hit = after !== null && r.next_signal
      ? db.query(`SELECT id FROM msg_messages WHERE id > ? AND recipient IN ('OP', 'ALL') AND created_at <= ? AND instr(body, ?) > 0 ORDER BY id LIMIT 1`).get(after, now.toISOString(), r.next_signal) as { id: number } | null
      : null;
    const labelled = (label: string): string | undefined => {
      const sources = [String(r.body)];
      for (const match of String(r.evidence).matchAll(/\bmsg:(\d+)\b/g)) {
        const id = Number(match[1]);
        if (id === r.message_id) continue;
        const ref = db.query("SELECT body FROM msg_messages WHERE id=? AND recipient IN ('OP','ALL')").get(id) as { body: string } | null;
        if (ref) sources.push(ref.body);
      }
      for (const text of sources) for (const line of text.split(/\r?\n/)) {
        const prefix = `${label}:`;
        if (line.trim().startsWith(prefix)) return line.trim().slice(prefix.length).trim() || undefined;
      }
      return undefined;
    };
    const previousAction = labelled('이전 행동');
    const previousResult = labelled('이전 결과');
    const hasLessonFields = Boolean(r.structural_hypothesis && r.next_signal && r.action && after !== null);
    const hasSourceEvidence = Boolean(previousAction && previousResult);
    const state: ProxyLessonState = !hasLessonFields
      ? '교훈필드결손'
      : !hasSourceEvidence
        ? '원문근거부족'
        : hit
          ? '실제후속'
          : '후속미관측';
    counts[state]++;
    const line = `- 대행 교훈 msg:${r.message_id}: ${stateBadge(state)} · 근거 ${r.evidence} · 왜 ${r.structural_hypothesis ?? '근거 없음'} · 다음 신호 ${r.next_signal ?? '근거 없음'} · 행동 ${r.action ?? '근거 없음'} · 이전 행동 ${previousAction ?? '근거 없음'} · 이전 결과 ${previousResult ?? '근거 없음'} · 관측 ${after !== null && r.next_signal ? (hit ? `msg:${hit.id}` : '아직 없음') : '신호 기준 없음'}`;
    return { messageId: r.message_id as number, state, after, hitMsgId: hit ? hit.id : null, line };
  });
  return { recent1h, total: rows.length, counts, entries, kpiLine: formatKpiLine(recent1h, rows.length, counts) };
}

/** Rescan closes the post-commit gap; report partitioned states and real subsequent mail evidence. */
export function proxyLessonReport(db: Database, now = new Date()): string[] {
  const part = partitionProxyLessons(db, now);
  return [part.kpiLine, ...part.entries.map(e => e.line)];
}

// Explicit command for OP: bun run src/msg/op-proxy-lesson.ts fill <id> <why> <literal signal> <action>
if (import.meta.main) {
  const [command, rawId, why, signal, action] = process.argv.slice(2);
  if (command !== 'fill' || !/^\d+$/.test(rawId ?? '') || !why || !signal || !action) throw new Error('usage: fill <msg-id> <why> <literal-next-signal> <action>');
  const db = new Database(defaultMsgStorePath());
  rescanProxyLessons(db);
  try { fillProxyLesson(db, Number(rawId), why, signal, action); } finally { db.close(); }
}
