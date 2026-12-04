// kit/op-purpose live ports — OP-PURPOSE-ANCHOR-CONVENE. Reads the existing fact sources (situation.json · liaison-map · the «왜?»
// ledger · the release board · the msg store ✋ · the decision ledger · the fed-state mail facts), caches them ≤ cache_max_age_sec,
// writes the readjust ledger ({stateRoot}/<contract.ledger>) and judges the OP turn at its end. Fail-open everywhere: a broken
// reader prints «?» in its axis; the block never throws into a turn.
// Faces: observe = `eln op purpose` · `eln fed kpi` readjust line · debug `op-purpose` rows · judge = the block's contract line ·
//        heal = the next turn's «직전 누락» line (the seat closes it) · hand-off = the owner mail the contract asks for.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { REPO_ROOT, SITUATION_FILE, loadLiaisonMap, type LiaisonMap, type Situation } from '../liaison/index.js';
import {
  decideDemand, expireStale, judgeReadjust, parseOpPurposePolicy, readjustKpi, renderOpPurposeBlock,
  type OpPurposeFacts, type OpPurposePolicy, type OutMail, type ReadjustKpi, type ReadjustRow, type WhyCardState,
} from './index.js';

const req = <T>(p: string): T => require(p) as T;

export const OP_PURPOSE_POLICY_PATH = join(REPO_ROOT, 'graphs', 'policies', 'op-purpose.yaml');

/** The shipped policy (throws when missing / bad — callers fail open). */
export function liveOpPurposePolicy(path: string = OP_PURPOSE_POLICY_PATH): OpPurposePolicy {
  return parseOpPurposePolicy(parse(readFileSync(path, 'utf8')));
}

function defaultStateRoot(): string {
  return req<typeof import('../../autopilot/state-paths.js')>('../../autopilot/state-paths.js').elanousStateRoot();
}
function defaultSituationDir(): string {
  return req<typeof import('../../fed-observe/fed-observe-cli.js')>('../../fed-observe/fed-observe-cli.js').snapshotDir();
}
const windowMs = (w: string): number => req<typeof import('../../fed-state/kpi.js')>('../../fed-state/kpi.js').parseWindow(w);

// ── readjust ledger ──────────────────────────────────────────────────────────────────────────

export const readjustLedgerPath = (stateRoot: string, policy: OpPurposePolicy): string => join(stateRoot, policy.ledger);

export function readReadjustRows(stateRoot: string, policy: OpPurposePolicy): ReadjustRow[] {
  try {
    return readFileSync(readjustLedgerPath(stateRoot, policy), 'utf8').split('\n').flatMap((l) => {
      if (!l.trim()) return [];
      try { const r = JSON.parse(l) as ReadjustRow; return typeof r.id === 'string' && typeof r.at === 'string' ? [r] : []; } catch { return []; }
    });
  } catch { return []; }
}
export function writeReadjustRows(stateRoot: string, policy: OpPurposePolicy, rows: readonly ReadjustRow[]): void {
  const p = readjustLedgerPath(stateRoot, policy);
  mkdirSync(dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  writeFileSync(tmp, rows.length ? `${rows.map((r) => JSON.stringify(r)).join('\n')}\n` : '');
  renameSync(tmp, p);
}
function appendReadjustRow(stateRoot: string, policy: OpPurposePolicy, row: ReadjustRow): void {
  const p = readjustLedgerPath(stateRoot, policy);
  mkdirSync(dirname(p), { recursive: true });
  appendFileSync(p, `${JSON.stringify(row)}\n`);
}

// ── fact readers (each fails open to null) ─────────────────────────────────────────────────────

export interface OpPurposeDeps {
  readonly now?: Date;
  readonly policy?: OpPurposePolicy;
  readonly map?: LiaisonMap | null;
  readonly stateRoot?: string;
  readonly situationDir?: string;
  /** fed-state facts path (OP inbound · COS share) · absent = the live ledger. */
  readonly fedPath?: string;
  /** msg store path (open ✋ · OP's outgoing mails) · absent = the live store. */
  readonly msgStorePath?: string;
  /** The release board items (unowned cells) · absent = the live current-version board. */
  readonly cells?: ReadonlyArray<{ status: string; owner?: string }> | null;
  /** Open decisions · absent = the live decision ledger. */
  readonly decisions?: ReadonlyArray<{ raisedAt?: string; raisedBy?: { agent?: string } }> | null;
  /** Skip the facts cache (CLI · tests). */
  readonly fresh?: boolean;
  /** false = print only (CLI · no pending row written) · default true (a turn). */
  readonly record?: boolean;
}

function readSituationFile(dir: string): Situation | null {
  try {
    const s = JSON.parse(readFileSync(join(dir, SITUATION_FILE), 'utf8')) as Situation;
    return s && typeof s.at === 'string' && s.targets ? s : null;
  } catch { return null; }
}

function readWhy(stateRoot: string): WhyCardState | null {
  try {
    const why = req<typeof import('../kpi-drop/why-live.js')>('../kpi-drop/why-live.js');
    const cards = why.readWhyCards(stateRoot, why.liveKpiWhyPolicy()).filter((c) => !c.recoveredAt);
    const c = cards[cards.length - 1];
    return c ? { to: c.to, stage: c.stage, askedAt: c.askedAt, answeredAt: c.answeredAt, escalatedAt: c.escalatedAt } : null;
  } catch { return null; }
}

function readUnownedCells(cells: OpPurposeDeps['cells']): number | null {
  try {
    let items = cells;
    if (items === undefined) {
      const { resolveCurrentVersion } = req<typeof import('../../ops-dashboard/current-version.js')>('../../ops-dashboard/current-version.js');
      const { defaultHqRoot } = req<typeof import('../../op-world/op-world.js')>('../../op-world/op-world.js');
      const { listChecklist } = req<typeof import('../../release-loop/checklist.js')>('../../release-loop/checklist.js');
      items = listChecklist(resolveCurrentVersion({ hqRoot: defaultHqRoot() }).version).items;
    }
    if (!items) return null;
    return items.filter((i) => i.status !== 'green' && i.status !== 'done' && !(i.owner ?? '').trim()).length;
  } catch { return null; }
}

const sortCounts = (m: Map<string, number>): Array<[string, number]> => [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));

function readHandsOverSla(map: LiaisonMap | null, now: Date, msgStorePath: string | undefined): OpPurposeFacts['org']['handsOverSla'] {
  try {
    if (!map) return null;
    const m = req<typeof import('../../msg/msg-store.js')>('../../msg/msg-store.js');
    const { openHands } = req<typeof import('../../msg/hand-raise-ladder.js')>('../../msg/hand-raise-ladder.js');
    const path = msgStorePath ?? m.defaultMsgStorePath();
    if (!existsSync(path)) return null;
    const store = m.openMsgStoreReadOnly(path);
    try {
      const by = new Map<string, number>();
      for (const h of openHands(store, { now: now.getTime() })) {
        const sla = map.actors.get(h.receiver.toUpperCase())?.slaMin;
        if (typeof sla === 'number' && sla > 0 && h.waitedMs > sla * 60_000) by.set(h.receiver.toUpperCase(), (by.get(h.receiver.toUpperCase()) ?? 0) + 1);
      }
      const byOwner = sortCounts(by);
      return { total: byOwner.reduce((a, [, n]) => a + n, 0), byOwner };
    } finally { try { store.close(); } catch { /* closed */ } }
  } catch { return null; }
}

function readDecisionsWaiting(decisions: OpPurposeDeps['decisions'], policy: OpPurposePolicy, now: Date, stateRoot: string | undefined): OpPurposeFacts['org']['decisionsWaiting'] {
  try {
    let open = decisions;
    if (open === undefined) {
      const { DecisionLedger } = req<typeof import('../../decisions/decision-ledger.js')>('../../decisions/decision-ledger.js');
      open = new DecisionLedger(stateRoot ? { stateDir: stateRoot } : {}).list({ status: 'open' });
    }
    if (!open) return null;
    const by = new Map<string, number>(); let oldest: number | null = null; let total = 0;
    for (const d of open) {
      const t = d.raisedAt ? Date.parse(d.raisedAt) : NaN;
      if (!Number.isFinite(t)) continue;
      const age = Math.round((now.getTime() - t) / 60_000);
      if (age < policy.decisionWaitMin) continue;
      total++; oldest = oldest === null ? age : Math.max(oldest, age);
      const who = (d.raisedBy?.agent ?? '?').toUpperCase();
      by.set(who, (by.get(who) ?? 0) + 1);
    }
    return { total, oldestMin: oldest, byOwner: sortCounts(by) };
  } catch { return null; }
}

function readDelivery(policy: OpPurposePolicy, now: Date, fedPath: string | undefined, seat: string): OpPurposeFacts['delivery'] {
  try {
    const { readFacts } = req<typeof import('../../fed-state/ledger.js')>('../../fed-state/ledger.js');
    const ms = windowMs(policy.window);
    const { facts } = readFacts({ since: new Date(now.getTime() - ms), until: now, ...(fedPath ? { path: fedPath } : {}) });
    const inbound = facts.filter((f) => f.type === 'mail' && f.state === 'post' && (f.to ?? '').toUpperCase() === seat);
    const viaCos = inbound.filter((f) => (f.from ?? '').toUpperCase() === 'COS').length;
    const hours = ms / 3_600_000;
    return { opInbound: inbound.length, opInboundPerH: Math.round((inbound.length / hours) * 10) / 10,
      cosSharePct: inbound.length ? Math.round((viaCos / inbound.length) * 100) : null };
  } catch { return { opInbound: null, opInboundPerH: null, cosSharePct: null }; }
}

/** Every fact the block prints (no cache). */
export function collectOpPurposeFacts(seat: string, deps: OpPurposeDeps = {}): { facts: OpPurposeFacts; map: LiaisonMap | null; policy: OpPurposePolicy } {
  const now = deps.now ?? new Date();
  const policy = deps.policy ?? liveOpPurposePolicy();
  const map = deps.map === undefined ? loadLiaisonMap() : deps.map;
  let stateRoot: string | undefined = deps.stateRoot;
  try { stateRoot ??= defaultStateRoot(); } catch { stateRoot = undefined; }
  let sitDir: string | null = deps.situationDir ?? null;
  try { sitDir ??= defaultSituationDir(); } catch { sitDir = null; }
  const facts: OpPurposeFacts = {
    at: now.toISOString(),
    org: {
      unownedCells: readUnownedCells(deps.cells),
      handsOverSla: readHandsOverSla(map, now, deps.msgStorePath),
      decisionsWaiting: readDecisionsWaiting(deps.decisions, policy, now, deps.stateRoot),
    },
    situation: sitDir ? readSituationFile(sitDir) : null,
    why: stateRoot ? readWhy(stateRoot) : null,
    delivery: readDelivery(policy, now, deps.fedPath, seat.toUpperCase()),
  };
  return { facts, map, policy };
}

let cache: { seat: string; at: number; value: ReturnType<typeof collectOpPurposeFacts> } | null = null;
export function resetOpPurposeCacheForTest(): void { cache = null; }

/**
 * The first volatile block of a purpose seat's turn ('' = not a purpose seat / unreadable). Facts are cached ≤ cache_max_age_sec;
 * the readjust decision is fresh every turn: a pending row is appended when a KPI is below want (the turn end judges it).
 */
export function opPurposeBlockForSeatTurn(seat: string, session: string | null, deps: OpPurposeDeps = {}): string {
  try {
    const policy = deps.policy ?? liveOpPurposePolicy();
    const S = seat.toUpperCase();
    if (!policy.seats.includes(S)) return '';
    const now = deps.now ?? new Date();
    let v: ReturnType<typeof collectOpPurposeFacts>;
    if (!deps.fresh && cache && cache.seat === S && now.getTime() - cache.at < policy.cacheMaxAgeSec * 1000) v = cache.value;
    else { v = collectOpPurposeFacts(S, { ...deps, policy, now }); cache = { seat: S, at: now.getTime(), value: v }; }
    const stateRoot = deps.stateRoot ?? defaultStateRoot();
    const before = readReadjustRows(stateRoot, policy);
    const rows = expireStale(before, policy, now);
    const decision = decideDemand({ facts: v.facts, map: v.map, policy, rows, seat: S, session, now });
    if (deps.record === false) { /* print only */ }
    else if (rows.some((r, i) => r.outcome !== before[i]!.outcome)) writeReadjustRows(stateRoot, policy, decision.demand ? [...rows, decision.demand] : rows);
    else if (decision.demand) appendReadjustRow(stateRoot, policy, decision.demand);
    return renderOpPurposeBlock({ facts: v.facts, map: v.map, policy, decision, now });
  } catch { return ''; }
}

/** OP's outgoing mails since `sinceIso` (the msg store · read-only) · [] = unreadable. */
export function readOutMails(seat: string, sinceIso: string, msgStorePath?: string): OutMail[] {
  try {
    const m = req<typeof import('../../msg/msg-store.js')>('../../msg/msg-store.js');
    const path = msgStorePath ?? m.defaultMsgStorePath();
    if (!existsSync(path)) return [];
    const store = m.openMsgStoreReadOnly(path);
    try {
      const since = new Date(Date.parse(sinceIso) - 1_000).toISOString();
      return (store.db.query('SELECT id, recipient, body, created_at FROM msg_messages WHERE sender = ? AND created_at >= ? ORDER BY id LIMIT 500')
        .all(seat.toUpperCase(), since) as Array<{ id: number; recipient: string; body: string; created_at: string }>)
        .map((r) => ({ id: r.id, to: r.recipient, body: r.body, at: r.created_at }));
    } finally { try { store.close(); } catch { /* closed */ } }
  } catch { return []; }
}

export type TurnJudgeResult = ReadonlyArray<ReadjustRow>;

/** Turn end: judge this seat's pending rows (this session's, or any of the seat's when no session) against the reply ⊕ OP's mails. */
export function judgeOpPurposeTurn(seat: string, session: string | null, reply: string, deps: OpPurposeDeps & { mails?: readonly OutMail[] } = {}): TurnJudgeResult {
  try {
    const policy = deps.policy ?? liveOpPurposePolicy();
    const S = seat.toUpperCase();
    if (!policy.seats.includes(S)) return [];
    const now = deps.now ?? new Date();
    const stateRoot = deps.stateRoot ?? defaultStateRoot();
    const rows = readReadjustRows(stateRoot, policy);
    const pend = rows.filter((r) => r.seat === S && r.outcome === 'pending' && (session === null || r.session === session || r.session === null));
    if (!pend.length) return [];
    const oldest = pend.map((r) => r.at).sort()[0]!;
    const mails = deps.mails ?? readOutMails(S, oldest, deps.msgStorePath);
    const judged = new Map(pend.map((r) => [r.id, judgeReadjust(r, reply, mails, policy, now)]));
    writeReadjustRows(stateRoot, policy, rows.map((r) => judged.get(r.id) ?? r));
    const out = [...judged.values()];
    try {
      const { debug } = req<typeof import('../../debug/log.js')>('../../debug/log.js');
      for (const r of out) debug.log('op-purpose', 'readjust-judged', { seat: S, stage: r.stage, owner: r.owner, outcome: r.outcome, ref: r.ref }, r.outcome === 'missed' ? { level: 'warn' } : undefined);
    } catch { /* log only */ }
    return out;
  } catch { return []; }
}

/** The fed kpi readjust numbers for [start, end) · null = policy / ledger unreadable. */
export function liveReadjustKpi(start: Date, end: Date, stateRoot?: string): ReadjustKpi | null {
  try {
    const policy = liveOpPurposePolicy();
    return readjustKpi(readReadjustRows(stateRoot ?? defaultStateRoot(), policy), start, end);
  } catch { return null; }
}
