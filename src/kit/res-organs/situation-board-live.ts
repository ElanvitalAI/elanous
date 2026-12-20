// kit/res-organs/situation-board-live — GUARDIAN-SITUATION-BOARD-HEAL: the board's input read from the ledgers that already exist.
// No new ledger: the host registry ⊕ world actor meta (diskHold · healthNote · readiness) and host observations (resource ledger) ·
// the stage-slots snapshot (lane open/closed ⊕ freezes) · the knob ledger · the spot fleet · the brain door status · the mail store ·
// the golden image ledger. The only file this writes is the board's own first-sight memory (situation-board.json · a view cache).
// Every family is read on its own — an unreadable one is one «못 읽은 원천» line, never a silent zero.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { parseBoardPolicy, valueAt, type BoardInput, type BoardPolicy, type DrIn, type DrItem, type FreezeIn, type HostIn, type LaneIn, type LlmIn, type MailIn, type SpotIn } from './situation-board.js';
import type { HostView } from './world-rows.js';
import { remoteDr, type DrReaders } from './situation-board-dr.js';

/* eslint-disable @typescript-eslint/no-require-imports */
const REPO = join(import.meta.dir, '..', '..', '..');
export const boardPolicyPath = (): string => join(REPO, 'graphs', 'policies', 'guardian-situation-board.yaml');
export const boardSeenPath = (stateRoot: string): string => join(stateRoot, 'loop-agents', 'guardian', 'situation-board.json');

export function loadBoardPolicy(path = boardPolicyPath()): BoardPolicy {
  const r = parseBoardPolicy(readFileSync(path, 'utf8'));
  if (!r.policy) throw new Error(`guardian-situation-board.yaml: ${r.errors.join(' · ')}`);
  return r.policy;
}
const readJson = (p: string): unknown => { try { return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) as unknown : null; } catch { return null; } };
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

/** The rule values the classes name, read from their own files (`source:key` → value). */
export function readRuleValues(p: BoardPolicy, repo = REPO): Record<string, unknown> {
  const docs = new Map<string, unknown>(); const out: Record<string, unknown> = {};
  for (const c of p.classes) {
    if (!c.rule) continue;
    if (!docs.has(c.rule.source)) { try { docs.set(c.rule.source, parse(readFileSync(join(repo, c.rule.source), 'utf8')) as unknown); } catch { docs.set(c.rule.source, null); } }
    out[`${c.rule.source}:${c.rule.key}`] = valueAt(docs.get(c.rule.source), c.rule.key);
  }
  return out;
}

/** Stage-slots snapshot → closed lanes (per stage × host) ⊕ the stages whose «why» says the knob is frozen. */
export function lanesAndFreezes(snapshot: unknown, knobRows: readonly Obj[]): { lanes: LaneIn[]; freezes: FreezeIn[]; openHosts: string[] } {
  const lanes: LaneIn[] = []; const freezes: FreezeIn[] = []; const open = new Set<string>();
  const stages = isObj(snapshot) && isObj(snapshot.stages) ? snapshot.stages : {};
  for (const [stage, row] of Object.entries(stages)) {
    if (!isObj(row)) continue;
    const lane = isObj(row.lane) ? row.lane : null;
    for (const o of Array.isArray(lane?.open) ? lane!.open as unknown[] : []) if (isObj(o) && typeof o.host === 'string') open.add(o.host);
    for (const c of Array.isArray(lane?.closed) ? lane!.closed as unknown[] : []) if (isObj(c) && typeof c.host === 'string' && typeof c.why === 'string') lanes.push({ stage, host: c.host, why: c.why });
    const why = str(row.why) ?? '';
    if (why.includes('손잡이 동결')) {
      const knob = `stage-slots.${stage}.cap`;
      const frozen = knobRows.filter(k => k.knob === knob && k.status === 'frozen').map(k => str(k.at) ?? '').sort().at(-1) ?? null;
      const m = /손잡이 동결\([^·]*· ([0-9T:.\-Z]+)\)/u.exec(why);
      freezes.push({ stage, knob, at: frozen ?? m?.[1] ?? str(row.changedAt) ?? '', queue: typeof row.queueDepth === 'number' ? row.queueDepth : null, why: why.slice(why.indexOf('손잡이 동결')) });
    }
  }
  return { lanes, freezes, openHosts: [...open] };
}

/** World actor meta (diskHold · healthNote · readiness) ⊕ the newest failing push/ssh observation per host, over the world's host rows. */
export function hostInputs(views: readonly HostView[], actors: ReadonlyArray<{ host?: string | null; id: string; meta?: Readonly<Obj> }>, transport: ReadonlyMap<string, { signal: string; ok: boolean; rc?: number | null; at: string; detail?: string }[]>): HostIn[] {
  return views.map((h) => {
    const a = actors.find(x => x.host === h.host || x.id === `host:${h.host}` || x.id === `vm:${h.host}`);
    const meta = a?.meta ?? {};
    const hold = isObj(meta.diskHold) ? meta.diskHold : null;
    const ready = isObj(meta.readiness) ? meta.readiness : null;
    const note = hold ? `reserved (disk pressure — ${str(hold.why) ?? `free ${String(hold.freeMb)}MB`})`
      : ready && ready.verdict === 'quarantined' ? `readiness quarantined: ${str(ready.why) ?? str(ready.reason) ?? '?'}`
        : str(meta.healthNote);
    const since = hold ? str(hold.since) : ready ? str(ready.at) : null;
    const obs = transport.get(h.host) ?? [];
    const last = obs.at(-1);
    const fail = last && !last.ok && (last.signal === 'push' || last.signal === 'ssh') ? { signal: last.signal, rc: last.rc ?? null, at: last.at, detail: (last.detail ?? '').slice(0, 120) } : null;
    return { host: h.host, kind: h.hq ? 'hq' : h.spot ? 'spot' : 'local', health: h.liveHealth ?? h.health, state: h.state, note, since, transport: fail };
  });
}

/** Fleet rows → spot input (the spot fleet file of the RES graph state). */
export function spotInputs(fleet: unknown): SpotIn[] | null {
  if (!isObj(fleet) || !Array.isArray(fleet.workers)) return null;
  return fleet.workers.flatMap(w => (isObj(w) && typeof w.host === 'string' && typeof w.state === 'string'
    ? [{ host: w.host, state: w.state, stateAt: str(w.stateAt) ?? '', launchedAt: str(w.launchedAt) ?? '', why: str(w.why), instance: !!w.instanceId }] : []));
}

/** KST ledger time («YYYY-MM-DD HH:MM[:SS]» · «YYYYMMDD-HHMM») → ISO · null = not a time. */
export function kstIso(v: string): string | null {
  const a = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/u.exec(v.trim()) ?? (() => { const m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})$/u.exec(v.trim()); return m ? [m[0], m[1], m[2], m[3], m[4], m[5], '00'] as unknown as RegExpExecArray : null; })();
  if (!a) return null;
  const t = Date.parse(`${a[1]}-${a[2]}-${a[3]}T${a[4]}:${a[5]}:${a[6] ?? '00'}+09:00`);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}
/** Pure: the newest matching row of a DR ledger (tsv with a header) → its time · ok · version. */
export function drFromTsv(text: string, d: DrItem): DrIn | null {
  const lines = text.split('\n').filter(Boolean); const head = (lines.shift() ?? '').split('\t');
  const col = (row: string[], name: string | null): string | null => { if (!name) return null; const i = head.indexOf(name); return i >= 0 ? row[i] ?? null : null; };
  for (let i = lines.length - 1; i >= 0; i--) {
    const row = lines[i]!.split('\t');
    if (d.where && col(row, d.where.col) !== d.where.eq) continue;
    const ok = d.ok ? (col(row, d.ok.col) ?? '').startsWith(d.ok.prefix) : null;
    // A failed bake must be visible even when yesterday's image is still fresh.
    if (ok === false && !d.repairGraph) continue;
    const at = kstIso(col(row, d.time) ?? '');
    if (!at) continue;
    const version = col(row, d.version);
    return { id: d.id, at, ok, ...(version ? { version } : {}) };
  }
  return null;
}

// scripts/hq-backup-chain.ts writes SAME after it refreshes LATEST for an unchanged tail.
export function tailReceipt(text: string): string | null {
  for (const line of text.split('\n').reverse()) {
    const [at, kind, , , , , rc] = line.split('\t');
    if (kind === 'tail' && (rc === 'OK' || rc === 'SAME')) return kstIso(at!);
  }
  return null;
}

/** One live reading. `hosts` = this pulse's world host rows (null = the world was not read). */
export function liveBoardInput(o: { readers?: DrReaders; stateRoot: string; resRoot: string | null; nowMs: number; hosts: readonly HostView[] | null; policy: BoardPolicy; seatState?: string | null; installed?: string | null }): BoardInput {
  const unreadable: string[] = []; const now = new Date(o.nowMs);
  const tryRead = <T>(name: string, f: () => T | null): T | null => { try { const v = f(); if (v === null) unreadable.push(name); return v; } catch (e) { unreadable.push(`${name}: ${String(e).slice(0, 60)}`); return null; } };
  const hosts = tryRead('호스트(원장·관측)', () => {
    if (!o.hosts) return null;
    const rl = require('../../resource-ledger/resource-ledger.js') as typeof import('../../resource-ledger/resource-ledger.js');
    const { foldWorld } = require('../../resource-ledger/world-registry.js') as typeof import('../../resource-ledger/world-registry.js');
    const ob = require('../host-liveness/observations.js') as typeof import('../host-liveness/observations.js');
    const events = rl.readResourceLedgerShared();
    const actors = foldWorld(events, now).actors as unknown as Array<{ host?: string | null; id: string; meta?: Obj }>;
    const byHost = ob.observationsByHost(events as unknown as { event: string }[], ob.loadHostObservationPolicy(), now) as unknown as Map<string, { signal: string; ok: boolean; rc?: number | null; at: string; detail?: string }[]>;
    return hostInputs(o.hosts, actors, byHost);
  });
  const lf = tryRead('stage-slots', () => {
    const snap = readJson(join(o.stateRoot, 'loop-agents', 'guardian', 'stage-slots.json'));
    if (!snap) return null;
    let knobs: Obj[] = [];
    try { const el = require('../elan-ledger/index.js') as typeof import('../elan-ledger/index.js'); knobs = el.readKnobs(el.knobPath(o.stateRoot, 'GUARDIAN', el.loadElanLedgerPolicy())) as unknown as Obj[]; } catch { knobs = []; }
    return lanesAndFreezes(snap, knobs);
  });
  const spots = tryRead('스팟 함대', () => (o.resRoot ? spotInputs(readJson(join(o.resRoot, 'spot-workers', 'fleet.json'))) : null));
  const llm = tryRead('LLM 자격(brain status)', (): LlmIn[] => {
    const bd = require('../brain-door/live.js') as typeof import('../brain-door/live.js');
    return bd.liveBrainDoor().status({}).map(r => ({ host: r.host, provider: r.provider, account: r.account, canThink: bd.statusCanThink(r),
      why: r.hold ? `held ${r.hold}` : r.signedIn === false ? 'signed out' : r.capPercent !== null && r.usedPercent !== null && r.usedPercent >= r.capPercent ? `cap ${r.usedPercent}/${r.capPercent}%` : null,
      since: r.lastFail?.at ?? r.signinAt ?? null }));
  });
  // a request to GUARDIAN from another address, inside the window, with no reply from GUARDIAN in its thread (acked ≠ answered)
  const mail = tryRead('우편(GUARDIAN)', (): MailIn[] => {
    const ms = require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js');
    const store = ms.openMsgStoreReadOnly();
    try {
      const from = new Date(o.nowMs - o.policy.mailWindowH * 3_600_000).toISOString();
      return (store.db.query(`SELECT m.id AS id, m.sender AS sender, m.created_at AS at, m.body AS body FROM msg_messages m
        WHERE m.recipient = 'GUARDIAN' AND m.sender <> 'GUARDIAN' AND m.created_at >= ? AND (m.kind = 'request' OR m.kind = 'question')
          AND NOT EXISTS (SELECT 1 FROM msg_messages r WHERE r.reply_to = m.id AND r.sender = 'GUARDIAN')
        ORDER BY m.id ASC LIMIT 50`).all(from) as Array<{ id: number; sender: string; at: string; body: string }>)
        .map(m => ({ id: m.id, from: m.sender, at: m.at, body: m.body }));
    } finally { store.close(); }
  });
  const seat = o.seatState ?? (() => { try { return (require('../../loop-agent/bodies/run-lifecycle-shared.js') as typeof import('../../loop-agent/bodies/run-lifecycle-shared.js')).seatStateRoot(); } catch { return null; } })();
  const dr: DrIn[] = o.policy.dr.flatMap(d => {
    if (!d.tsv || !d.time || !seat) return [];
    try { const v = drFromTsv(readFileSync(join(seat, d.tsv), 'utf8'), d); return v ? [v] : []; } catch { return []; }
  });
  for (const sample of remoteDr(o.policy, o.nowMs, o.readers)) {
    if (seat && sample.id === 'backup-rpo') {
      try {
        const text = readFileSync(join(seat, o.policy.backupReceipt), 'utf8');
        dr.push({ ...sample, receiptAt: tailReceipt(text) });
        continue;
      } catch { /* no proof of a completed backup */ }
    }
    dr.push(sample);
  }
  const installed = o.installed !== undefined ? o.installed : (() => { try { return (require('../../version/code-revision.js') as typeof import('../../version/code-revision.js')).packageVersion(); } catch { return null; } })();
  return { nowMs: o.nowMs, hosts, lanes: lf?.lanes ?? null, freezes: lf?.freezes ?? null, openHosts: lf?.openHosts ?? null, spots, llm, mail, dr, installed, ruleValues: readRuleValues(o.policy),
    seen: (() => { const j = readJson(boardSeenPath(o.stateRoot)); return isObj(j) && isObj(j.seen) ? j.seen as Record<string, string> : {}; })(), unreadable };
}

export function writeBoardSeen(stateRoot: string, seen: Readonly<Record<string, string>>, at: string): void {
  const p = boardSeenPath(stateRoot); mkdirSync(dirname(p), { recursive: true });
  const t = `${p}.${process.pid}.tmp`; writeFileSync(t, JSON.stringify({ at, seen })); renameSync(t, p);
}
