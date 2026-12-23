// COORD-PROBE-30M — the live cycle of the federation homeostasis diagnosis (내부 문서 `FEDERATION-HOMEOSTASIS` §1 · §1b · §2).
// One door, two callers: `eln loop probe` (light CLI lane) and the fed-auditor elan's body kind coord-homeostasis.observe.
//
// observe  = the light incremental loop dump (no logs query · cursor tails) ⊕ the liaison map (owner · SLA) ⊕ situation.json (lands/h) ⊕
//            the commitments ledger (promises) ⊕ GUARDIAN's pulse world rows (§1b infra) ⊕ the previous cycle state
// classify = kit diagnose (seven vital signs ⊕ infra classes → grades · federation share · new / worse / cleared)
// prescribe = desired-state rows for GUARDIAN (<stateRoot>/coord-homeostasis/prescriptions.jsonl ⊕ desired.json) — never mail
// verify   = next cycle: open rows whose sign is ok → verified · past deadline still failing → escalated (one card to OP)
// It NEVER acts on a host or an agent: its only writes are its own home (state · page · facts · drills), the prescription ledger, and
// deduped mail (owner cards · storm cards · escalations · one COS digest). Every port is injectable (scenes); live = the existing doors.
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, renameSync, statSync, unlinkSync, writeFileSync, writeSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { AgentDump } from '../../loop-agent/v3/loop-dump.js';
import type { DumpOptions, DumpRun } from '../../loop-agent/v3/loop-dump-cli.js';
import {
  EMPTY_STATE, cardText, diagnose, digestText, escalationText, homeostasisLine, homeostasisView, parseHomeostasisPolicy, renderDrillMd, renderHomeostasisMd, stormText, vitalsOf,
  rxKey, type ConsumedRead, type ConsumedRow, type CycleState, type Diagnosis, type FleetOutcome, type HomeostasisPolicy, type InfraSource, type Vitals,
} from './index.js';

/** The elan that owns this cycle (graphs/loop-agents/fed-auditor) — its home holds the cycle state. */
export const AUDITOR_ID = 'fed-auditor';
export const AUDITOR_ADDRESS = 'FED-AUDITOR';

import { readRetiredPlacementHosts } from '../../resource-ledger/host-registry.js';

const REPO = resolve(import.meta.dir, '../../..');
export const homeostasisPolicyPath = (root = REPO): string => join(root, 'graphs', 'policies', 'coord-homeostasis.yaml');
export const loadHomeostasisPolicy = (path = homeostasisPolicyPath()): HomeostasisPolicy => parseHomeostasisPolicy(readFileSync(path, 'utf8'));
export const homeostasisHome = (stateRoot: string): string => join(stateRoot, 'loop-agents', AUDITOR_ID, 'homeostasis');
export const rollupPath = (stateRoot: string): string => join(homeostasisHome(stateRoot), 'rollup.json');

export interface CyclePorts {
  dump(o: DumpOptions): Promise<DumpRun>;
  releaseDumpDefinitions?(): void;
  /** owner (liaison `up` · null = unknown → the dump's L0) and SLA minutes of an address */
  liaison(address: string): { owner: string | null; slaMin: number | null };
  fleet(): FleetOutcome | null;
  /** open commitments of an address past checkAt + grace (null = ledger unreadable) */
  overduePromises(address: string, graceMin: number, now: Date): number | null;
  infra(): InfraSource;
  retiredHosts(now: Date): ReadonlySet<string>;
  /** OP-RX-NO-DEPUTY: whether a loop agent declares a homeostasis deputy (agent.yaml homeostasis.deputy — what GUARDIAN's agent.deputy
   *  step needs) · null = could not read (the table's action is kept) */
  hasDeputy?(agent: string): boolean | null;
  /** GUARDIAN's consumption rows (#42826 · #42836) — missing ledger = complete and empty · longer than the tail window = incomplete ·
   *  unreadable (or a malformed row) = null (the verify step then says «모름», never «없음») */
  consumed(): ConsumedRead | null;
  /** deduped mail: id · null = already sent (same key) · false = failed */
  post(key: string, to: string, body: string, kind: string): number | null | false;
  /** the deep drill page of one agent (null = could not) */
  drill(id: string, policy: HomeostasisPolicy): Promise<{ md: string; dump: AgentDump } | null>;
}

export interface CycleResult {
  readonly view: ReturnType<typeof homeostasisView>;
  readonly diagnosis: Diagnosis; readonly page: string; readonly line: string;
  readonly mail: { readonly cards: number; readonly storms: number; readonly escalations: number; readonly digest: number | null | false | 'none' };
  readonly drills: readonly string[]; readonly read: DumpRun['read']; readonly ms: number; readonly rolledUp: boolean;
}

const readJson = <T>(p: string): T | null => { try { return JSON.parse(readFileSync(p, 'utf8')) as T; } catch { return null; } };
const writeAtomic = (p: string, text: string): void => { const t = `${p}.${process.pid}.tmp`; writeFileSync(t, text); renameSync(t, p); };

export interface CycleInput { stateRoot: string; now?: Date; policy?: HomeostasisPolicy; ports?: Partial<CyclePorts>; msgPath?: string; only?: readonly string[] }
/** One observed cycle (dump ⊕ diagnosis) — nothing written yet but the dump pages and cursors. `commitCycle` writes it. */
export interface PendingCycle { readonly t0: number; readonly now: Date; readonly policy: HomeostasisPolicy; readonly ports: CyclePorts; readonly home: string; readonly statePath: string;
  readonly stateCorrupt: boolean; readonly prevState: CycleState; readonly raw: Diagnosis; readonly dx: Diagnosis; readonly run: DumpRun; readonly stateRoot: string; readonly lock: CycleLock }

/** Run one cycle (observe ⊕ commit). `ports` default to the live doors over `stateRoot`. */
export async function runHomeostasisCycle(o: CycleInput): Promise<CycleResult> { return commitCycle(await observeCycle(o)); }

/** What the last finished cycle wrote, and how old it is: a reader never waits for a new one. */
export function lastCycle(stateRoot: string, nowMs = Date.now()): { at: string | null; ageMin: number | null; line: string | null; page: string | null } {
  const home = homeostasisHome(stateRoot);
  try {
    const row = JSON.parse(readFileSync(join(home, 'facts.jsonl'), 'utf8').trimEnd().split('\n').at(-1)!) as { at: string; line: string };
    return { at: row.at, ageMin: Math.round((nowMs - Date.parse(row.at)) / 60_000), line: row.line, page: readFileSync(join(home, 'latest.md'), 'utf8') }; // not-policy: ms → minutes
  } catch { return { at: null, ageMin: null, line: null, page: null }; }
}

/** Observe ⊕ classify (the elan's observe step). */
export async function observeCycle(o: CycleInput): Promise<PendingCycle> {
  const now = o.now ?? new Date();
  const policy = o.policy ?? loadHomeostasisPolicy();
  const home = homeostasisHome(o.stateRoot); mkdirSync(home, { recursive: true });
  const lock = acquireCycleLock(home, policy, now);
  try { return await observeLocked(o, now, policy, home, lock); } catch (e) { releaseCycleLock(lock); throw e; }
}

/** The cycle lock (review 2): one observe → commit at a time across `eln loop probe` and the tick · a stale lock (crash) is taken over. */
export class CycleBusyError extends Error {}
interface CycleLock { readonly path: string; readonly token: string }
const lockToken = (path: string): string | null => { try { return (JSON.parse(readFileSync(path, 'utf8')) as { token?: string }).token ?? null; } catch { return null; } };
function acquireCycleLock(home: string, policy: HomeostasisPolicy, now: Date): CycleLock {
  const path = join(home, 'cycle.lock');
  const token = `${process.pid}-${now.getTime()}-${Math.random().toString(36).slice(2)}`;
  for (let i = 0; i < 2; i++) {
    try { const fd = openSync(path, 'wx'); writeSync(fd, JSON.stringify({ pid: process.pid, at: now.toISOString(), token })); closeSync(fd); return { path, token }; } catch { /* held */ }
    let at = NaN; try { at = Date.parse((JSON.parse(readFileSync(path, 'utf8')) as { at?: string }).at ?? ''); } catch { at = statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? NaN; }
    if (Number.isFinite(at) && now.getTime() - at < policy.lockStaleMin * 60_000) throw new CycleBusyError(`another homeostasis cycle is running (${path})`);
    // take a stale lock over under a guard (one taker at a time): remove it only if it is STILL the stale lock we judged
    const seen = lockToken(path);
    const guard = `${path}.takeover`;
    try {
      const gst = statSync(guard, { throwIfNoEntry: false });
      if (gst && now.getTime() - gst.mtimeMs >= policy.lockStaleMin * 60_000) unlinkSync(guard);   // a taker that crashed mid-takeover
      const g = openSync(guard, 'wx'); closeSync(g);
      try { if (lockToken(path) === seen) unlinkSync(path); } finally { unlinkSync(guard); }
    } catch { /* another taker holds the guard — race on 'wx' below */ }
  }
  throw new CycleBusyError(`another homeostasis cycle is running (${path})`);
}
/** Release only a lock we still own — a lock taken over after we went stale belongs to the new cycle. */
function releaseCycleLock(lock: CycleLock): void { try { if (lockToken(lock.path) === lock.token) unlinkSync(lock.path); } catch { /* gone */ } }
/** Drop an observed cycle that will not be committed (the body's act step did not run) — frees the lock. */
export function abandonCycle(pc: PendingCycle): void { releaseCycleLock(pc.lock); }

async function observeLocked(o0: CycleInput, now: Date, policy: HomeostasisPolicy, home: string, lock: CycleLock): Promise<PendingCycle> {
  const t0 = performance.now();
  // the message store belongs to the state root being diagnosed — a probe of another root never cards the live recipients
  const o: CycleInput = { ...o0, msgPath: o0.msgPath ?? msgStoreOf(o0.stateRoot) };
  const ports: CyclePorts = { ...liveCyclePorts(o.stateRoot, o.msgPath, policy), ...o.ports };
  const statePath = join(home, 'state.json');
  const prev = readJson<CycleState>(statePath);
  // a state file that exists but does not parse = «측정 불가» baseline: no card per finding this cycle (no flood) — one card instead
  const stateCorrupt = existsSync(statePath) && !(prev && prev.v === 1);
  const prevState: CycleState = prev && prev.v === 1 ? { ...EMPTY_STATE, ...prev } : EMPTY_STATE;
  const run = await ports.dump({ stateRoot: o.stateRoot, since: `${policy.windowMin}m`, logs: false, seats: false, out: join(home, 'dump'), ...(o.msgPath ? { msgPath: o.msgPath } : {}), ...(o.only ? { only: o.only } : {}) });
  const rows: Vitals[] = run.loops.map(d => {
    const l = ports.liaison(d.identity.address);
    return vitalsOf(d, policy, now, { owner: l.owner, slaMin: l.slaMin, overduePromises: ports.overduePromises(d.identity.address, policy.signs.promises.n.overdue_grace_min!, now) });
  });
  // a corrupt state = an empty baseline: findings card as usual this cycle (cap · storm fold · queue are the flood guard) ⊕ one note
  const raw = diagnose(rows, prevState, policy, now, ports.fleet(), ports.infra(), ports.consumed(), ports.retiredHosts(now), deputyMemo(ports));
  const dx: Diagnosis = raw;
  return { t0, now, policy, ports, home, statePath, stateCorrupt, prevState, raw, dx, run, stateRoot: o.stateRoot, lock };
}

/** OP-RX-NO-DEPUTY: one agent.yaml read per agent per cycle (diagnose asks per finding and per open prescription). */
function deputyMemo(ports: CyclePorts): ((agent: string) => boolean | null) | null {
  if (!ports.hasDeputy) return null;
  const seen = new Map<string, boolean | null>();
  return agent => { if (!seen.has(agent)) seen.set(agent, ports.hasDeputy!(agent)); return seen.get(agent)!; };
}

/** Prescribe ⊕ verify ⊕ report (the elan's act step): drills · desired-state rows · page · cards · digest · rollup · state · fact row. */
export async function commitCycle(pc: PendingCycle): Promise<CycleResult> {
  try { return await commitLocked(pc); } finally { releaseCycleLock(pc.lock); }
}
async function commitLocked(pc: PendingCycle): Promise<CycleResult> {
  // a cycle whose lock was taken over (it went stale) writes nothing — the newer cycle owns the state
  if (lockToken(pc.lock.path) !== pc.lock.token) throw new CycleBusyError(`homeostasis cycle lock was taken over (${pc.lock.path}) — this cycle writes nothing`);
  const { t0, now, policy, ports, home, statePath, stateCorrupt, prevState, raw, dx, run } = pc; const o = { stateRoot: pc.stateRoot };
  // drills first (cards cite them)
  const drills = new Map<string, string>();
  for (const f of dx.outbox.drills) {
    try {
      const r = await ports.drill(f.id, policy);
      if (!r) continue;
      const dir = join(home, 'drill'); mkdirSync(dir, { recursive: true });
      const file = join(dir, `${now.toISOString().replace(/[:.]/gu, '-')}-${f.id}.md`);
      writeFileSync(file, renderDrillMd(f, r.md, drillExtras(o.stateRoot, f.id, r.dump, policy)));
      drills.set(f.key, file);
    } catch { /* a drill that fails leaves the card without a page */ }
  }
  ports.releaseDumpDefinitions?.();
  const page = join(home, 'latest.md');
  const line = homeostasisLine(dx);
  // ── send BEFORE commit (review fix 5): a card / storm / escalation is recorded as sent only when the post succeeded (id) or the
  //    dedup ledger confirms it was already sent (null). A failed post (false) stays retryable: its finding is not marked carded (it
  //    queues for the next cycle) and a failed escalation keeps its prescription open (it escalates again next cycle).
  const minute = now.toISOString().slice(0, 16);
  const sentOk = (r: number | null | false): boolean => r !== false;
  let cards = 0; let storms = 0; let esc = 0;
  const unsent = new Set<string>();
  if (stateCorrupt) {
    const ok = sentOk(ports.post(`homeostasis:state-unmeasurable:${minute.slice(0, 13)}`, policy.digestTo,
      `[${AUDITOR_ADDRESS} · 측정 불가] 항상성 상태 원장 손상(${statePath}) — 빈 기준선에서 다시 시작 · 이번 주기 징후 ${raw.newFindings.length}건은 평소대로 카드(주기 상한 ${policy.cardsPerCycleMax} · 나머지는 다음 주기) · 한 장: ${page}`, 'info'));
    if (ok) cards += 1;
  }
  for (const c of dx.outbox.cards) {
    const drill = drills.get(c.finding.key) ?? [...drills.entries()].find(([k]) => k.startsWith(`${c.finding.id}:`))?.[1] ?? null;
    const r = ports.post(`homeostasis:card:${c.finding.key}:${minute}`, c.to, cardText(c.finding, policy, drill, AUDITOR_ADDRESS, c.also, dx.state.prescriptions[c.finding.key]?.action), c.finding.state === 'fail' ? 'request' : 'info');
    if (sentOk(r)) cards += 1; else for (const f of [c.finding, ...(c.also ?? [])]) unsent.add(f.key);
  }
  for (const st of dx.outbox.storms) {
    if (sentOk(ports.post(`homeostasis:storm:${st.sign}:${minute}`, st.to, stormText(st, AUDITOR_ADDRESS), 'request'))) storms += 1;
    else for (const f of st.findings) unsent.add(f.key);
  }
  const escFailed = new Set<string>();
  for (const p of dx.outbox.escalations) {
    if (sentOk(ports.post(`homeostasis:escalate:${p.finding}:${p.openedAt}`, policy.escalateTo, escalationText(p, AUDITOR_ADDRESS), 'decision'))) esc += 1;
    else escFailed.add(rxKey(p));
  }
  const carded = Object.fromEntries(Object.entries(dx.state.carded).filter(([k, t]) => !(unsent.has(k) && t === dx.at)));
  const prescriptions = { ...dx.state.prescriptions };
  for (const k of escFailed) { const before = prevState.prescriptions[k]; if (before) prescriptions[k] = before; else delete prescriptions[k]; }
  const rows = dx.prescriptions.filter(p => !(p.state === 'escalated' && escFailed.has(rxKey(p))));
  // ── commit: prescriptions → GUARDIAN's desired-state ledger (rows, not mail) · page · digest · rollup · state
  const ledger = join(o.stateRoot, policy.ledger);
  mkdirSync(join(ledger, '..'), { recursive: true });
  for (const p of rows) appendFileSync(ledger, `${JSON.stringify(p)}\n`);
  writeAtomic(join(ledger, '..', 'desired.json'), JSON.stringify({ v: 1, at: dx.at, by: AUDITOR_ADDRESS, restorer: policy.restorer, rows: Object.values(prescriptions) }, null, 1));
  // A rejected escalation remains open everywhere until the handoff succeeds.
  const committed: Diagnosis = {
    ...dx, prescriptions: rows, state: { ...dx.state, carded, prescriptions },
    outbox: { ...dx.outbox, escalations: dx.outbox.escalations.filter(p => !escFailed.has(rxKey(p))) },
  };
  const view = homeostasisView(committed);
  writeAtomic(page, renderHomeostasisMd(committed, view));
  // the digest is sent before commit too: a failed one is kept and sent again next cycle (even if nothing changes then)
  const dgNow = digestText(committed, AUDITOR_ADDRESS, page);
  const dg = dgNow ?? prevState.pendingDigest ?? null;
  const digest = dg ? ports.post(`homeostasis:digest:${minute}`, policy.digestTo, dg, 'info') : 'none';
  const pendingDigest = digest === false ? dg : null;
  // hourly rollup (fed snapshot line)
  const lastRoll = Date.parse(prevState.lastRollupAt ?? '');
  const rolledUp = !Number.isFinite(lastRoll) || now.getTime() - lastRoll >= policy.rollupEveryMin * 60_000;
  if (rolledUp) writeAtomic(rollupPath(o.stateRoot), JSON.stringify({ v: 1, at: dx.at, line, federation: dx.federation }));
  const state: CycleState = { ...committed.state, lastRollupAt: rolledUp ? dx.at : prevState.lastRollupAt, pendingDigest };
  writeAtomic(statePath, JSON.stringify(state));
  const ms = Math.round(performance.now() - t0);
  appendFileSync(join(home, 'facts.jsonl'), `${JSON.stringify({ at: dx.at, line, federation: dx.federation, new: dx.newFindings.map(f => f.key), cleared: dx.cleared,
    rx: rows.map(p => `${p.state}:${p.finding}`), unsent: [...unsent], mail: { cards, storms, esc, digest }, read: run.read, ms, overBudget: ms > policy.lightBudgetMs || run.read.bytes > policy.lightBudgetReadBytes })}\n`);
  return { diagnosis: { ...committed, state }, view, page, line, mail: { cards, storms, escalations: esc, digest }, drills: [...drills.values()], read: run.read, ms, rolledUp };
}

/** The drill extras from the agent home (cases tail · inbox oldest · KPI history · lessons). */
function drillExtras(stateRoot: string, id: string, d: AgentDump, policy: HomeostasisPolicy): Parameters<typeof renderDrillMd>[2] {
  const home = join(stateRoot, 'loop-agents', id);
  const jsonlTail = <T>(p: string, n: number): T[] => {
    try {
      if (!existsSync(p)) return [];
      const { readJsonlTail } = require('../../loop-agent/v3/loop-dump.js') as typeof import('../../loop-agent/v3/loop-dump.js');
      return readJsonlTail<T>(p, 2_000_000).slice(-n);
    } catch { return []; }
  };
  const st = readJson<{ kpiHistory?: Array<{ at?: unknown; v?: unknown }> }>(join(home, 'state.json'));
  return {
    cases: jsonlTail<{ at: string; kind: string; subject: string; why: string }>(join(home, 'cases.jsonl'), policy.drillCases).reverse(),
    inboxOldest: [...d.inbox.unreadRows].sort((a, b) => a.id - b.id).slice(0, policy.drillMailRows),
    kpiHistory: (st?.kpiHistory ?? []).slice(-policy.drillKpiPoints).map(h => ({ at: String(h.at ?? ''), v: typeof h.v === 'number' ? h.v : null })),
    lessons: jsonlTail<{ id: string; status: string; text: string }>(join(home, 'lessons.jsonl'), policy.drillLessons),
  };
}

/** The live doors (no CLI spawn except the drill's one logs query · no logs.db). */
/** The message store of a state root (the same layout as src/msg/msg-path.ts defaultMsgStorePath under that root). */
export const msgStoreOf = (stateRoot: string): string => join(stateRoot, 'msg', 'messages.db');

export function liveCyclePorts(stateRoot: string, msgPath: string = msgStoreOf(stateRoot), selected?: HomeostasisPolicy): CyclePorts {
  let collector: Promise<CyclePorts['dump']> | undefined;
  const dump: CyclePorts['dump'] = async options => {
    collector ??= import('../../loop-agent/v3/loop-dump-cli.js').then(module => module.createLoopDumpCollector());
    return (await collector)(options);
  };
  return {
    dump,
    releaseDumpDefinitions() {
      if (!collector) return;
      collector = undefined;
      // Reclaim the overview and drill definitions before opening the mail ledger.
      Bun.gc(true);
    },
    liaison(address) {
      try {
        const { loadLiaisonMap } = require('../liaison/index.js') as typeof import('../liaison/index.js');
        const a = loadLiaisonMap()?.actors.get(address.toUpperCase());
        return { owner: a?.up ?? null, slaMin: a && a.slaMin > 0 ? a.slaMin : null };
      } catch { return { owner: null, slaMin: null }; }
    },
    fleet() {
      const s = readJson<{ landsPerH?: number | null; targets?: { lands_per_hour?: number } }>(join(stateRoot, 'fed-state', 'snapshots', 'situation.json'));
      return s ? { landsPerH: typeof s.landsPerH === 'number' ? s.landsPerH : null, target: typeof s.targets?.lands_per_hour === 'number' ? s.targets.lands_per_hour : null } : null;
    },
    overduePromises(address, graceMin, now) {
      const p = join(stateRoot, 'commitments', `${address.toUpperCase()}.json`);
      if (!existsSync(p)) return 0;
      const j = readJson<{ entries?: Array<{ status?: string; checkAt?: string }> }>(p);
      if (!j || !Array.isArray(j.entries)) return null;
      return j.entries.filter(e => e.status === 'open' && typeof e.checkAt === 'string' && now.getTime() - Date.parse(e.checkAt) > graceMin * 60_000).length;
    },
    retiredHosts: now => readRetiredPlacementHosts(stateRoot, now),
    hasDeputy(agent) {
      // the same read as the consumer (src/kit/homeostasis/live.ts deputy: loadAgentHomeostasis(agent).spec?.deputy)
      try { return !!(require('../homeostasis/spec.js') as typeof import('../homeostasis/spec.js')).loadAgentHomeostasis(agent).spec?.deputy; } catch { return null; }
    },
    infra() {
      const policy = selected ?? loadHomeostasisPolicy();
      const p = join(stateRoot, policy.infra.source);
      if (!existsSync(p)) return { ok: false, why: `${policy.infra.source} 없음` };
      const j = readJson<{ at?: unknown; world?: unknown }>(p);
      if (!j || typeof j.at !== 'string' || !Array.isArray(j.world)) return { ok: false, why: `${policy.infra.source} 손상(읽기·형식)` };
      return { ok: true, at: j.at, rows: (j.world as Array<Record<string, unknown>>).filter(r => r && typeof r.kind === 'string' && typeof r.id === 'string')
        .map(r => ({ kind: String(r.kind), id: String(r.id), status: String(r.status ?? ''), lastSeen: typeof r.lastSeen === 'string' ? r.lastSeen : null,
          ...(r.facts && typeof r.facts === 'object' ? { facts: r.facts as Record<string, unknown> } : {}), ...(r.meta && typeof r.meta === 'object' ? { meta: r.meta as Record<string, unknown> } : {}) })) };
    },
    consumed() {
      const policy = selected ?? loadHomeostasisPolicy();
      const p = join(stateRoot, policy.consumed);
      if (!existsSync(p)) return { rows: [], complete: true };
      try {
        const size = statSync(p).size;
        const fd = openSync(p, 'r');
        let text: string;
        try { const len = Math.min(size, policy.consumedTailBytes); const buf = Buffer.alloc(len); readSync(fd, buf, 0, len, size - len); text = buf.toString('utf8'); if (len < size) text = text.slice(text.indexOf('\n') + 1); }
        finally { closeSync(fd); }
        const parsed: Record<string, unknown>[] = [];
        for (const l of text.split('\n')) { if (!l.trim()) continue; const v = JSON.parse(l) as unknown; if (!v || typeof v !== 'object') return null; parsed.push(v as Record<string, unknown>); }   // a malformed row = unreadable
        // a row without the contract fields (finding · executed · a parseable at) is one we cannot read — the read is then not complete
        const valid = (r: Record<string, unknown>): boolean => typeof r.finding === 'string' && typeof r.executed === 'boolean' && typeof r.at === 'string' && Number.isFinite(Date.parse(r.at)) && typeof r.by === 'string' && Array.isArray(r.trail);
        const bad = parsed.some(r => !valid(r));
        const rows = parsed
          .filter(valid)
          .map(r => ({ finding: String(r.finding), executed: r.executed === true, by: String(r.by), trail: (r.trail as unknown[]).map(String), at: String(r.at),
            ...('before' in r ? { before: r.before == null ? null : String(r.before), after: r.after == null ? null : String(r.after) } : {}) }));
        return { rows, complete: !bad && size <= policy.consumedTailBytes };
      } catch { return null; }
    },
    post(key, to, body, kind) {
      try {
        const { appendOnce } = require('../../msg/append-once.js') as typeof import('../../msg/append-once.js');
        const { openMsgStore } = require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js');
        const store = openMsgStore(msgPath);
        try {
          const w = appendOnce(store, key, () => ({ from: AUDITOR_ADDRESS, to, body, kind, intent: 'info', refs: [key.slice(0, 200)] }));
          return w.fresh ? w.mail.id : null;
        } finally { store.close(); }
      } catch { return false; }
    },
    async drill(id) {
      const { renderAgentMd, loadLoopDumpPolicy } = await import('../../loop-agent/v3/loop-dump.js');
      const r = await dump({ stateRoot, agent: id, write: false, seats: false, ...(msgPath ? { msgPath } : {}) });
      const d = r.loops[0];
      return d ? { md: renderAgentMd(d, loadLoopDumpPolicy()), dump: d } : null;
    },
  };
}

/** The fed snapshot line (`eln fed snapshot`) — the newest hourly rollup · '' = none / unreadable. */
export function homeostasisRollupLine(stateRoot: string): string {
  const r = readJson<{ at?: string; line?: string }>(rollupPath(stateRoot));
  return r && typeof r.line === 'string' ? r.line : '';
}
