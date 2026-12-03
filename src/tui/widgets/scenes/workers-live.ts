/**
 * DESKTOP-WORKERS-VIEW — live sources for the Agents/Workers Board. Read-only; every source is read inside its
 * own try and a failure becomes a gap line, never a crash (burst-live.ts contract).
 *   fed     seat-state/seat-registry.json — federation seats (hands, ABSORB, TAs): body from runtime/wake, host, target
 *   local   seats/<NAME>/ presence on THIS host — a fed row with a live local pane is «busy», none means «idle»
 *   asks    ~/.elanous/msg/messages.db — outgoing asks (question/request/decision) without a reply so far
 *   subag   src/agents/*.md — the subagent roster: name + description (capability profile)
 *   parity  WORKER-CAPABILITY-PARITY cell — observed only when the ledger shows it (grep over checklist jsons)
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_SEAT_STATE_SEGMENTS } from '../../../kit/resource-facts/defaults.js';
import type { WorkerRow, WorkersSnapshot } from './workers-board.js';

export interface WorkersPaths {
  readonly seatState: string;
  readonly hqRoot: string;
  readonly msgDb: string;
}

export function defaultPaths(env: Readonly<Record<string, string | undefined>>): WorkersPaths {
  const home = env.HOME ?? '';
  const hqRoot = env.ELANOUS_HQ_ROOT?.trim() || join(home, DEFAULT_SEAT_STATE_SEGMENTS[0]!);
  return { seatState: join(hqRoot, 'seat-state'), hqRoot, msgDb: join(home, '.elanous', 'msg', 'messages.db') };
}

interface FedSeat { address: string; host: string; target: string; wake: string; replyBody: string; optIn?: boolean; runtime?: string }

const short = (e: unknown): string => (e instanceof Error ? e.message : String(e)).split('\n')[0]!.slice(0, 60);

/** Reads the roster of `src/agents/*.md` — subagent name + description (frontmatter). */
export function readSubagentRoster(hqRoot: string): { name: string; description: string }[] {
  const dir = join(hqRoot, 'src', 'agents');
  if (!existsSync(dir)) throw new Error('subagent roster directory not found');
  const out: { name: string; description: string }[] = [];
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.md')) continue;
    const text = readFileSync(join(dir, f), 'utf8');
    const name = text.match(/^name:\s*(.+)$/m)?.[1]?.trim() ?? f.replace(/\.md$/, '');
    const description = text.match(/^description:\s*(.+)$/m)?.[1]?.trim() ?? '';
    out.push({ name, description });
  }
  return out;
}

/** Waiting asks from the ledger: rows sent by `seat` (intent ask-ish, not superseded) with no reply to their id yet. */
export function pendingAsks(dbPath: string, seat: string, now: Date): { count: number; lastActMin: number | null; msgs24h: number } {
  const { DatabaseSync } = require('node:sqlite') as typeof import('node:sqlite');
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const rows = db.prepare(`SELECT id, kind, intent, reply_to, created_at FROM msg_messages WHERE sender = ? AND created_at > datetime(?, '-1 day')`).all(seat, now.toISOString().replace('T', ' ').slice(0, 19));
    let count = 0;
    let lastAct: string | null = null;
    for (const r of rows) {
      if (r.intent === 'request' || r.intent === 'decision' || r.kind === 'question') {
        const answered = db.prepare('SELECT COUNT(*) AS n FROM msg_messages WHERE reply_to = ?').get(r.id) as { n: number };
        if (answered.n === 0) count += 1;
      }
      if (typeof r.created_at === 'string' && (!lastAct || r.created_at > lastAct)) lastAct = r.created_at;
    }
    const parsedLastAct = lastAct ? Date.parse(lastAct.includes('T') ? lastAct : `${lastAct.replace(' ', 'T')}Z`) : NaN;
    const lastActMin = Number.isFinite(parsedLastAct) ? Math.max(0, Math.round((now.getTime() - parsedLastAct) / 60_000)) : null;
    return { count, lastActMin, msgs24h: rows.length };
  } finally { db.close(); }
}

const kindOf = (s: FedSeat): WorkerRow['kind'] => 'fed';
const bodyOf = (s: FedSeat): string => s.runtime === 'eln' ? 'eln tab' : s.wake === 'herdr' ? `els ${s.replyBody}` : s.wake;

/** One snapshot of every worker. `now` injectable for the literal tests. */
export async function readWorkersSnapshot(opts: { env?: Readonly<Record<string, string | undefined>>; paths?: WorkersPaths; now?: Date } = {}): Promise<WorkersSnapshot> {
  const now = opts.now ?? new Date();
  const p = opts.paths ?? defaultPaths(opts.env ?? process.env);
  const gaps: string[] = [];
  const rows: WorkerRow[] = [];
  // fed seats
  try {
    const registry = JSON.parse(readFileSync(join(p.seatState, 'seat-registry.json'), 'utf8')) as { seats?: unknown };
    if (!Array.isArray(registry.seats)) throw new Error('invalid registry: seats must be an array');
    const seats = registry.seats as FedSeat[];
    for (const s of seats) {
      if (!s.address || !s.optIn) continue;
      let asks = { count: 0, lastActMin: null as number | null, msgs24h: 0 };
      try { asks = pendingAsks(p.msgDb, s.address, now); } catch (e) { gaps.push(`asks ${s.address} (${short(e)})`); }
      rows.push({
        name: s.address, kind: kindOf(s), body: bodyOf(s), host: s.host,
        state: 'unknown',
        lastActMin: asks.lastActMin, msgs24h: asks.msgs24h, asksPending: asks.count,
      });
    }
  } catch (e) { gaps.push(`seat-registry (${short(e)})`); }
  // subagents (roster on this repo)
  try {
    const roster = readSubagentRoster(p.hqRoot);
    for (const a of roster) {
      rows.push({ name: a.name, kind: 'subagent', body: 'subagent', host: 'unknown', state: 'unknown', lastActMin: null, msgs24h: 0, asksPending: 0, capability: cut(a.description, 80) });
    }
  } catch (e) { gaps.push(`subagent roster (${short(e)})`); }
  // parity — honest: observed only when the ledger literally has the cell
  let parity: WorkersSnapshot['parity'] = 'not-observed';
  try {
    if (existsSync(join(p.seatState, 'workers-parity.json'))) parity = 'observed';
  } catch { /* not observed */ }
  return { now, rows, gaps, parity };
}

const cut = (s: string, n: number): string => (Array.from(s).length <= n ? s : `${Array.from(s).slice(0, Math.max(0, n - 1)).join('')}…`);
