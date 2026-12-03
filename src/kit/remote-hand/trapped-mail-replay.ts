// REMOTE-SEAT-MAIL-HQ — mail already trapped in a remote host's own ledger (before the TUI used HQ) goes to HQ exactly once.
//
// S: 12-03 gcp3's ledger held 180 rows its hands and the UX pilot posted (UX→HAND-33 #172 · UX→TC #176 · HAND-33→COS ✋ #175 …);
//    HQ never saw them. C: a fix of the live path alone leaves those words lost. A: each row is re-posted to HQ through the
//    seat's own wrapper (the same door every remote post now takes) with its origin named in the body head
//    («<host> 원장에 갇혔던 우편 #<id>»), and a marker file on this host records it — a second run (or the next TUI boot) skips it.
//    A local reply id means nothing on HQ: it is named in the body, not sent as replyTo.
// 세 얼굴: 관측 = the marker file ⊕ debug `remote-hand.mail replay-trapped` · 판단 근거 = this host's ledger rows ⊕ the marker ·
//          수복과 인계 = a row HQ refused is reported (not marked) · HQ unreachable stops the run with nothing marked past it.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Message } from '../../msg/msg-store.js';

export interface TrappedRow {
  readonly id: number;
  readonly from: string;
  readonly to: string;
  readonly body: string;
  readonly createdAt: string;
  readonly kind?: string | null;
  readonly intent?: string | null;
  readonly replyTo?: number | null;
  readonly refs?: readonly string[] | null;
  readonly doneWhen?: string | null;
}

/** The msg_post args one trapped row becomes on HQ (pure). */
export function replayPostArgs(row: TrappedRow, host: string): Record<string, unknown> {
  const head = `[${host} 원장에 갇혔던 우편 #${row.id} · ${row.createdAt}${row.replyTo ? ` · 답장 대상 ${host}#${row.replyTo}` : ''} · HQ 로 재전송]`;
  return {
    from: row.from, to: row.to, body: `${head}\n${row.body}`,
    ...(row.kind ? { kind: row.kind } : {}),
    // An OP «request» needs a watch on HQ (dispatchMsgPost) — a replayed one is reported as info, its text unchanged.
    ...(row.intent && !(row.from.toUpperCase() === 'OP' && row.intent === 'request') ? { intent: row.intent } : {}),
    ...(row.doneWhen ? { doneWhen: row.doneWhen } : {}),
  };
}

/** Rows still to replay (pure): not marked · newer than `sinceMs` · (optionally) sent by `seat`. Oldest first. */
export function selectTrapped(rows: readonly TrappedRow[], opts: { replayed: ReadonlySet<number>; sinceMs: number; seat?: string }): TrappedRow[] {
  const seat = opts.seat?.trim().toUpperCase();
  return rows
    .filter((r) => !opts.replayed.has(r.id))
    .filter((r) => { const t = Date.parse(r.createdAt); return Number.isFinite(t) && t >= opts.sinceMs; })
    .filter((r) => seat === undefined || r.from.toUpperCase() === seat)
    .sort((a, b) => a.id - b.id);
}

export interface ReplayMarker { read(): Set<number>; add(ids: readonly number[]): void }

export function fileReplayMarker(path: string): ReplayMarker {
  const read = (): Set<number> => {
    try { return new Set(((JSON.parse(readFileSync(path, 'utf8')) as { ids?: unknown }).ids as number[] ?? []).filter((n) => Number.isSafeInteger(n))); }
    catch { return new Set(); }
  };
  return {
    read,
    add(ids) {
      const all = read();
      for (const id of ids) all.add(id);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(`${path}.tmp`, JSON.stringify({ ids: [...all].sort((a, b) => a - b) }));
      renameSync(`${path}.tmp`, path);
    },
  };
}

export interface ReplayOutcome { readonly replayed: number[]; readonly refused: Array<{ id: number; error: string }>; readonly stoppedAt: number | null; readonly planned: number }

/** Replay `rows` in order through `post`; marks each one HQ took. Unreachable → stop (nothing past it is marked). */
export async function replayTrapped(rows: readonly TrappedRow[], deps: {
  host: string;
  post: (row: TrappedRow, args: Record<string, unknown>) => Promise<unknown>;
  marker: ReplayMarker;
  dryRun?: boolean;
  isUnreachable?: (e: unknown) => boolean;
}): Promise<ReplayOutcome> {
  const replayed: number[] = [];
  const refused: Array<{ id: number; error: string }> = [];
  if (deps.dryRun) return { replayed, refused, stoppedAt: null, planned: rows.length };
  const unreachable = deps.isUnreachable ?? ((e: unknown) => e instanceof Error && (e.name === 'HqLedgerUnreachable' || e.name === 'HqLedgerIndeterminate'));
  for (const row of rows) {
    try {
      await deps.post(row, replayPostArgs(row, deps.host));
      replayed.push(row.id);
      deps.marker.add([row.id]);
    } catch (error) {
      if (unreachable(error)) return { replayed, refused, stoppedAt: row.id, planned: rows.length };
      refused.push({ id: row.id, error: String(error).slice(0, 200) });
    }
  }
  return { replayed, refused, stoppedAt: null, planned: rows.length };
}

/** This host's ledger rows as TrappedRow (read-only). */
export function readLocalRows(msgPath: string, sinceIso: string): TrappedRow[] {
  const mod = require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js');
  const store = new mod.MsgStore(msgPath, { readOnly: true });
  try {
    const ids = store.db.query('SELECT id FROM msg_messages WHERE created_at >= ? ORDER BY id').all(sinceIso) as Array<{ id: number }>;
    const out: TrappedRow[] = [];
    for (const { id } of ids) {
      const m = store.getMessage(id) as Message | null;
      if (!m) continue;
      out.push({ id: m.id, from: m.from, to: m.to, body: m.body, createdAt: m.createdAt, kind: m.kind ?? null, intent: m.intent ?? null,
        replyTo: m.replyTo ?? null, refs: m.refs ?? null, doneWhen: m.doneWhen ?? null });
    }
    return out;
  } finally { store.close(); }
}

/** Live paths: this host's ledger and the marker beside it. */
export function liveTrappedPaths(): { msgPath: string; markerPath: string } {
  const { defaultMsgStorePath } = require('../../msg/msg-path.js') as typeof import('../../msg/msg-path.js');
  const { effectiveInstanceRoot } = require('../../instance/resolve.js') as typeof import('../../instance/resolve.js');
  const { join } = require('node:path') as typeof import('node:path');
  return { msgPath: defaultMsgStorePath(), markerPath: join(effectiveInstanceRoot(), 'remote-hand', 'trapped-replayed.json') };
}
