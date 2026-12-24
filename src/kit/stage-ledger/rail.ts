// kit/stage-ledger/rail — RAIL-ACTOR-LEDGER (0.4.1 P0 · 대표 11-30 20:4x · 우산 STAGE-LEDGER-1TO1): the rail stage on the shared
// stage-ledger kit (./index.ts · #41021). Rules in graphs/policies/stage-ledger/rail.yaml (owner = door = RELEASE-ROCKET · paths =
// which install door asked · actor sources · incident · install kinds · KPI formulas).
//
// S: 11-30 17:29 the mshq installed build went back to 13:05 (cdcf0f8a830b) and nobody could say who did it — install.json said
//    source=OP-rail-edge, rolledBackTo null, the log said «rollback: current → cdcf…». Four doors (the cron rail wrapper · the
//    on-demand rail-now · `self-update` · `side update-all`) each wrote the install without a shared record of who asked.
// C: every install / rollback / update is a request row (actor · reason · approval · host · target · door) → the work → one result
//    row (rc). A request with no actor is refused BEFORE the work runs, written as a refused row, and raised as one incident to the
//    owner. KPIs and «the last rail rc» are read from this ledger only (never grepped from a log file).
//
// 세 얼굴: 관측 = `<stateRoot>/stage-ledger/rail.jsonl` ⊕ `rail ledger [--host]` ⊕ the situation board's «마지막 설치» line /
//          판단 근거 = rail.yaml (pure functions here) / 수복과 인계 = actor-less → refused (no install) ⊕ incident
//          rail-actor-missing:<host>:<kind> to the owner (kit/incident ladder · liaison fan-out RAIL-CANARY · OP); a request row that
//          cannot be written refuses the work too (no unrecorded install); a lost result row leaves the request «open».
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync, writeSync } from 'node:fs';
import { hostname, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { AUDIT_KEEP } from '../audit-ledger/index.js';
import { withFileLockSync } from '../../storage/file-lock.js';
import { appendStage, loadStagePolicy, parseStagePolicy, pathOf, projectStage, readStage, requestId, stageLedgerPath, type StagePolicyBase, type StageRow } from './index.js';

export const RAIL_STAGE = 'rail';
/** The actor written on a refused row (the shared kit never writes an empty actor). */
export const NO_ACTOR = 'NO-ACTOR';

export type KpiAgg = 'count' | 'last_age_min';
export type RailOutcome = 'up-to-date' | 'ok' | 'failed' | 'refused';
export interface RailKpi { readonly name: string; readonly kinds: readonly string[] | null; readonly outcome: RailOutcome | null; readonly agg: KpiAgg; readonly windowH: number }
export interface RailPolicy extends StagePolicyBase {
  readonly title: string;
  readonly parkLedgerLockFile: string | null;
  /** The request kinds = the path ids (the last catch-all path is not a kind). */
  readonly kinds: readonly string[];
  readonly installKinds: readonly string[];
  readonly subscribers: readonly string[];
  readonly actorEnv: readonly string[];
  readonly terminalHuman: boolean;
  readonly incident: { readonly keyPrefix: string; readonly severity: string };
  readonly boot: { windowMs: number; pollMs: number; owner: string; severity: string };
  readonly kpis: readonly RailKpi[];
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const strs = (v: unknown): string[] | null => (Array.isArray(v) && v.every(x => typeof x === 'string') ? v as string[] : null);
const SLUG_RE = /^[a-z][a-z0-9-]{0,62}$/u;
const ADDR_RE = /^[A-Z][A-Z0-9_-]{0,63}$/u;
const ENV_RE = /^[A-Z][A-Z0-9_]{0,63}$/u;
const OUTCOMES: readonly RailOutcome[] = ['up-to-date', 'ok', 'failed', 'refused'];

export function parseRailPolicy(doc: unknown): { policy: RailPolicy | null; errors: string[] } {
  const base = parseStagePolicy(doc, RAIL_STAGE);
  const errors = [...base.errors];
  const d = isObj(doc) ? doc : {};
  const lockFile = d.park_ledger_lock_file;
  const parkLedgerLockFile = typeof lockFile === 'string' && /^[a-z][a-z0-9_-]*\.db$/u.test(lockFile) ? lockFile : null;
  if (lockFile !== undefined && !parkLedgerLockFile) errors.push('park_ledger_lock_file: a SQLite filename');
  const kinds = (base.policy?.paths ?? []).filter(p => p.match).map(p => p.id);
  const installKinds = strs(d.install_kinds) ?? [];
  for (const k of installKinds) if (!kinds.includes(k)) errors.push(`install_kinds: ${k} is not a path`);
  const subscribers = strs(d.subscribers) ?? [];
  for (const s of subscribers) if (!ADDR_RE.test(s)) errors.push(`subscribers: ${s} is not an address`);
  const actor = isObj(d.actor) ? d.actor : {};
  const actorEnv = strs(actor.env) ?? [];
  if (!actorEnv.length || !actorEnv.every(e => ENV_RE.test(e))) errors.push('actor.env: the env names that carry the actor');
  const inc = isObj(d.incident) ? d.incident : {};
  const keyPrefix = typeof inc.key_prefix === 'string' && SLUG_RE.test(inc.key_prefix) ? inc.key_prefix : null;
  if (!keyPrefix) errors.push('incident.key_prefix: a slug');
  const boot = isObj(d.boot) ? d.boot : {};
  const { window_ms: windowMs, poll_ms: pollMs, owner, severity } = boot;
  if (typeof windowMs !== 'number' || !Number.isSafeInteger(windowMs) || windowMs <= 0
    || typeof pollMs !== 'number' || !Number.isSafeInteger(pollMs) || pollMs <= 0 || pollMs > windowMs
    || typeof owner !== 'string' || !ADDR_RE.test(owner) || typeof severity !== 'string' || !severity)
    return { policy: null, errors: [...errors, 'boot: positive window_ms and poll_ms, owner and severity required'] };
  const kpis: RailKpi[] = [];
  for (const [i, raw] of (Array.isArray(d.kpis) ? d.kpis : []).entries()) {
    const k = isObj(raw) ? raw : {};
    const name = typeof k.name === 'string' && /^[a-z][a-z0-9_]{0,62}$/u.test(k.name) ? k.name : null;
    const agg = k.agg === 'count' || k.agg === 'last_age_min' ? k.agg : null;
    const windowH = typeof k.window_h === 'number' && k.window_h > 0 ? k.window_h : null;
    const kk = k.kind === undefined ? null : strs(k.kind);
    const outcome = k.outcome === undefined ? null : (OUTCOMES as readonly unknown[]).includes(k.outcome) ? k.outcome as RailOutcome : undefined;
    if (!name || !agg || !windowH || (k.kind !== undefined && !kk) || outcome === undefined) { errors.push(`kpis[${i}]: name · agg(count|last_age_min) · window_h · kind[] · outcome`); continue; }
    for (const x of kk ?? []) if (!kinds.includes(x)) errors.push(`kpis[${i}]: kind ${x} is not a path`);
    kpis.push({ name, kinds: kk, outcome, agg, windowH });
  }
  if (errors.length || !base.policy) return { policy: null, errors };
  return { errors: [], policy: { ...base.policy, title: typeof d.title === 'string' ? d.title : RAIL_STAGE, kinds, installKinds, subscribers, actorEnv, parkLedgerLockFile, boot: { windowMs, pollMs, owner, severity },
    terminalHuman: actor.terminal_human === true, incident: { keyPrefix: keyPrefix!, severity: typeof inc.severity === 'string' ? inc.severity : 'P1' }, kpis } };
}

export function loadRailPolicy(root?: string): { policy: RailPolicy | null; errors: string[] } {
  const base = loadStagePolicy(RAIL_STAGE, root);
  return base.policy ? parseRailPolicy(base.policy.doc) : { policy: null, errors: base.errors };
}

// ── actor ───────────────────────────────────────────────────────────────────────────────────────────────────────────

const ACTOR_RE = /^[A-Za-z][A-Za-z0-9._:/@-]{0,79}$/u;
/** The actor: the first set env name the YAML lists · else a person at a terminal (`human:<user>`) when the YAML allows it ·
 *  else null (refused). An env actor that is not a plain name is refused (no free text in the actor column). */
export function resolveActor(policy: Pick<RailPolicy, 'actorEnv' | 'terminalHuman'>, env: Readonly<Record<string, string | undefined>>, terminal: { tty: boolean; user: string | null }): { actor: string; basis: string } | null {
  for (const name of policy.actorEnv) {
    const v = env[name]?.trim();
    if (v) return ACTOR_RE.test(v) ? { actor: v, basis: `env:${name}` } : null;
  }
  if (!policy.terminalHuman || !terminal.tty || !terminal.user) return null;
  // A Windows account may be «홍길동» or «John Smith»: still a person at a terminal, so never refused for the name. Such a name is not
  // written (the column takes plain names only) — the person is recorded as the fixed name below.
  const named = `human:${terminal.user}`;
  return { actor: ACTOR_RE.test(named) ? named : UNNAMED_PERSON, basis: 'terminal' };
}
const UNNAMED_PERSON = 'human:terminal';

// ── the door ────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface RailIo {
  readonly stateRoot: string;
  readonly policy: RailPolicy;
  readonly host: string;
  /** The incident port (kit/incident raise) — an actor-less request opens one incident to the owner. */
  readonly incident?: (i: { key: string; owner: string; severity: string; detail: string; refs: readonly string[] }) => void;
  /** Optional process id override for the request (defaults to process.pid). */
  readonly pid?: number;
  /** Optional liveness probe override for tests/sims (defaults to OS kill(pid, 0) + Linux zombie check). */
  readonly isPidAlive?: (pid: number) => boolean;
}
export interface RailRequestInput {
  readonly kind: string;
  readonly door: string;
  readonly actor: { actor: string; basis: string } | null;
  readonly why?: string | null;
  readonly approval?: string | null;
  readonly target?: string | null;
}
export type RailRequestResult = { ok: true; id: string } | { ok: false; id: string; reason: string; incidentKey: string | null };

const clip = (s: string | null | undefined, n: number): string | undefined => (s && s.trim() ? s.trim().slice(0, n) : undefined);
const NO_REASON = '(사유 없음)';

/** Open one request at the rail door. Actor-less → a refused row ⊕ one incident (the work must not run). A request row that
 *  cannot be written refuses too (fail-closed: no unrecorded install). */
export function openRequest(io: RailIo, input: RailRequestInput, now: Date = new Date()): RailRequestResult {
  const p = io.policy;
  const id = requestId(RAIL_STAGE, now);
  if (!p.kinds.includes(input.kind)) return { ok: false, id, reason: `kind ${input.kind} is not a rail path (${p.kinds.join('|')})`, incidentKey: null };
  const target = clip(input.target, 64);
  const row = (actor: string, extra: Partial<StageRow> = {}, meta: Obj = {}): StageRow => ({ stage: RAIL_STAGE, id, phase: 'request', at: now.toISOString(), actor,
    reason: clip(input.why, 300) ?? NO_REASON, path: pathOf(p.paths, { kind: input.kind }), subject: io.host,
    ...(clip(input.approval, 200) ? { approval: clip(input.approval, 200) } : {}), ...extra,
    meta: { kind: input.kind, host: io.host, door: input.door, ...(target ? { target } : {}), ...meta } });
  if (!input.actor) {
    const reason = `no actor — set one of ${p.actorEnv.join(' · ')}${p.terminalHuman ? ' (or run it from a terminal)' : ''}`;
    appendStage(io.stateRoot, row(NO_ACTOR, { outcome: 'refused' }, { rc: null, detail: reason }));
    const key = `${p.incident.keyPrefix}:${io.host}:${input.kind}`;
    try { io.incident?.({ key, owner: p.owner, severity: p.incident.severity, refs: [`stage-ledger:${RAIL_STAGE}:${id}`],
      detail: `rail ${input.kind} 요청에 행위자 없음 — 거부(설치 안 함) · 호스트 ${io.host} · 문 ${input.door}${target ? ` · 대상 ${target.slice(0, 12)}` : ''}` }); } catch { /* the refused row is the record */ }
    return { ok: false, id, reason, incidentKey: key };
  }
  reconcileDeadRailRequests(io.stateRoot, { policy: p, localHost: io.host, isPidAlive: io.isPidAlive, now });
  const pid = io.pid ?? process.pid;
  if (!appendStage(io.stateRoot, row(input.actor.actor, {}, { actorBasis: input.actor.basis, pid }))) return { ok: false, id, reason: 'rail ledger write failed', incidentKey: null };
  persistOpenRequest(io.stateRoot, { id, kind: input.kind, door: input.door, host: io.host, actor: input.actor.actor, target: input.target ?? null, pid, at: now.toISOString() });
  return { ok: true, id };
}

function isLinuxZombie(pid: number): boolean {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const closeParen = stat.lastIndexOf(')');
    return closeParen >= 0 && stat.slice(closeParen + 2).startsWith('Z ');
  } catch {
    return false;
  }
}

/** True when `pid` is a live non-zombie process on this host (ESRCH -> false; EPERM -> true). */
export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ESRCH') return false;
  }
  return !isLinuxZombie(pid);
}

const heldRailReconcileLocks = new Set<string>();

function lockPidAlive(path: string, emptyGraceMs = 200): boolean | null {
  let raw: string;
  try { raw = readFileSync(path, 'utf8').trim(); } catch { return null; }
  const pid = raw ? Number(raw) : 0;
  if (!Number.isInteger(pid) || pid <= 0) {
    try { return Date.now() - statSync(path).mtimeMs >= emptyGraceMs ? false : null; }
    catch { return null; }
  }
  return isProcessAlive(pid);
}

function tryAcquireLock(path: string): number | null {
  try {
    const fd = openSync(path, 'wx');
    writeSync(fd, String(process.pid));
    return fd;
  } catch {
    return null;
  }
}

function tryBreakAndAcquireLock(path: string, breakPath: string): number | null {
  let bfd = tryAcquireLock(breakPath);
  if (bfd === null) {
    if (lockPidAlive(breakPath, 500) === false) {
      try { unlinkSync(breakPath); } catch { /* another breaker won */ }
      bfd = tryAcquireLock(breakPath);
    }
    if (bfd === null) return null;
  }
  try {
    if (lockPidAlive(path) !== false) return null;
    try { unlinkSync(path); } catch { /* already gone */ }
    return tryAcquireLock(path);
  } finally {
    try { closeSync(bfd); } catch { /* closed */ }
    try { unlinkSync(breakPath); } catch { /* removed */ }
  }
}

function withRailReconcileLock<T>(stateRoot: string, fn: () => T, onBusy: () => T, waitMs = 3000): T {
  const path = join(dirname(stageLedgerPath(stateRoot, RAIL_STAGE)), 'rail-reconcile.lock');
  const breakPath = `${path}.break`;
  if (heldRailReconcileLocks.has(path)) return fn();
  try { mkdirSync(dirname(path), { recursive: true }); } catch { /* openSync reports failure */ }
  const until = Date.now() + waitMs;
  let fd: number | null = null;
  while (fd === null) {
    fd = tryAcquireLock(path);
    if (fd !== null) break;
    if (Date.now() > until) return onBusy();
    if (lockPidAlive(path) === false) {
      fd = tryBreakAndAcquireLock(path, breakPath);
      if (fd !== null) break;
      continue;
    }
    // Give the current lock holder time to finish before retrying, bounded by waitMs.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
  }
  heldRailReconcileLocks.add(path);
  try { return fn(); } finally {
    heldRailReconcileLocks.delete(path);
    try { closeSync(fd); } catch { /* closed */ }
    try { unlinkSync(path); } catch { /* removed */ }
  }
}

interface PersistedOpenRailRequest {
  readonly id: string;
  readonly kind: string;
  readonly door: string;
  readonly host: string;
  readonly actor: string;
  readonly target: string | null;
  readonly pid: number;
  readonly at: string;
}

const openRequestsDir = (stateRoot: string): string => join(dirname(stageLedgerPath(stateRoot, RAIL_STAGE)), 'rail-open');
const openRequestPath = (stateRoot: string, id: string): string => join(openRequestsDir(stateRoot), `${encodeURIComponent(id)}.json`);

function persistOpenRequest(stateRoot: string, req: PersistedOpenRailRequest): void {
  try {
    const file = openRequestPath(stateRoot, req.id);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(req));
  } catch { /* fail-soft: request row is already in the stage ledger */ }
}

function removeOpenRequest(stateRoot: string, id: string): void {
  try { unlinkSync(openRequestPath(stateRoot, id)); } catch { /* absent */ }
}

function readPersistedOpenRequests(stateRoot: string): PersistedOpenRailRequest[] {
  let dir: string;
  try { dir = openRequestsDir(stateRoot); } catch { return []; }
  let files: string[];
  try { files = readdirSync(dir); } catch { return []; }
  const out: PersistedOpenRailRequest[] = [];
  for (const name of files) {
    if (!name.endsWith('.json')) continue;
    try {
      const v = JSON.parse(readFileSync(join(dir, name), 'utf8')) as unknown;
      if (isObj(v) && typeof v.id === 'string' && typeof v.kind === 'string' && typeof v.door === 'string'
        && typeof v.host === 'string' && typeof v.actor === 'string' && typeof v.pid === 'number') {
        out.push({ id: v.id, kind: v.kind, door: v.door, host: v.host, actor: v.actor, target: typeof v.target === 'string' ? v.target : null, pid: v.pid, at: typeof v.at === 'string' ? v.at : '' });
      }
    } catch { /* skip malformed file */ }
  }
  return out;
}

function claimRailClose(stateRoot: string, id: string): (() => void) | null {
  try {
    const claimPath = join(dirname(stageLedgerPath(stateRoot, RAIL_STAGE)), 'rail-claims', `${encodeURIComponent(id)}.claim`);
    mkdirSync(dirname(claimPath), { recursive: true });
    let fd: number;
    try { fd = openSync(claimPath, 'wx'); }
    catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST' || lockPidAlive(claimPath) !== false) return null;
      // Called under the reconciliation lock: a dead holder may have died before appending.
      unlinkSync(claimPath);
      fd = openSync(claimPath, 'wx');
    }
    try { writeSync(fd, String(process.pid)); } finally { try { closeSync(fd); } catch { /* closed */ } }
    return () => { try { unlinkSync(claimPath); } catch { /* removed */ } };
  } catch {
    return null;
  }
}

/** Read every well-formed rail row across rotated generations and the live ledger file (no 5000-row or 2MB tail cap). */
export function readAllRailRows(stateRoot: string): StageRow[] {
  let base: string;
  try { base = stageLedgerPath(stateRoot, RAIL_STAGE); } catch { return []; }
  const files: string[] = [];
  for (let i = AUDIT_KEEP; i >= 1; i--) {
    const rotated = `${base}.${i}`;
    if (existsSync(rotated)) files.push(rotated);
  }
  if (existsSync(base)) files.push(base);
  const out: StageRow[] = [];
  for (const file of files) {
    let text: string;
    try { text = readFileSync(file, 'utf8'); } catch { continue; }
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        const v = JSON.parse(line) as unknown;
        if (isObj(v) && v.stage === RAIL_STAGE && typeof v.id === 'string') out.push(v as unknown as StageRow);
      } catch { /* skip malformed line */ }
    }
  }
  return out;
}

export interface ReconcileDeadRailOpts {
  readonly policy?: RailPolicy | null;
  readonly localHost?: string;
  readonly isPidAlive?: (pid: number) => boolean;
  readonly now?: Date;
}

/** Close open rail requests on `localHost` whose owning process is dead with a single `lost` result row.
 *  Requests from another host, legacy rows without a pid, or rows whose pid is alive (including reused pids) are left open. */
export function reconcileDeadRailRequests(stateRoot: string, opts: ReconcileDeadRailOpts = {}): number {
  return withRailReconcileLock(stateRoot, () => {
    const rows = readAllRailRows(stateRoot);
    const persisted = readPersistedOpenRequests(stateRoot);
    if (!rows.length && !persisted.length) return 0;

    const closedIds = new Set<string>();
    const requestPid = new Map<string, unknown>();
    for (const r of rows) {
      if (r.phase === 'request') requestPid.set(r.id, r.meta?.pid);
      if (r.phase === 'result') closedIds.add(r.id);
    }

    const candidates = new Map<string, { id: string; kind: string; door: string; host: string; actor: string; target: string | null; pid: unknown }>();
    for (const entry of projectRail(rows).entries) {
      if (entry.outcome !== 'open') { closedIds.add(entry.id); continue; }
      candidates.set(entry.id, { id: entry.id, kind: entry.kind, door: entry.door, host: entry.host, actor: entry.actor ?? NO_ACTOR, target: entry.target, pid: requestPid.get(entry.id) });
    }
    for (const p of persisted) {
      if (closedIds.has(p.id)) { removeOpenRequest(stateRoot, p.id); continue; }
      if (!candidates.has(p.id)) candidates.set(p.id, { id: p.id, kind: p.kind, door: p.door, host: p.host, actor: p.actor, target: p.target, pid: p.pid });
    }
    if (!candidates.size) return 0;

    const policy = opts.policy ?? loadRailPolicy().policy;
    if (!policy) return 0;
    const localHost = opts.localHost ?? defaultHost();
    const isAlive = opts.isPidAlive ?? isProcessAlive;
    const now = opts.now ?? new Date();
    let count = 0;
    for (const entry of candidates.values()) {
      if (entry.host !== localHost) continue;
      const pid = entry.pid;
      if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) continue;
      if (isAlive(pid)) continue;
      const releaseClaim = claimRailClose(stateRoot, entry.id);
      if (!releaseClaim) continue;
      // A previous claimant may have appended before it died; check again after acquiring.
      if (readAllRailRows(stateRoot).some(r => r.id === entry.id && r.phase === 'result')) {
        removeOpenRequest(stateRoot, entry.id);
        continue;
      }
      if (closeRequest(
        { stateRoot, policy, host: entry.host },
        { id: entry.id, kind: entry.kind, door: entry.door, actor: entry.actor },
        { rc: null, outcome: 'failed', detail: `process ${pid} lost before closing`, target: entry.target },
        now,
      )) {
        removeOpenRequest(stateRoot, entry.id);
        count++;
      } else {
        releaseClaim();
      }
    }
    return count;
  }, () => 0);
}

/** Close a request with its result (fail-soft — a missing result leaves the request «open» in the projection). */
export function closeRequest(io: Pick<RailIo, 'stateRoot' | 'policy' | 'host'>, req: { id: string; kind: string; door: string; actor: string }, r: { rc: number | null; outcome?: RailOutcome; detail?: string | null; target?: string | null; patchPaths?: readonly { host: string; patchPath: string }[]; isolatedHosts?: readonly RailIsolatedHost[]; failedHosts?: readonly RailFailedHost[]; installedHosts?: readonly string[]; namedHosts?: boolean; oldScreens?: readonly RailOldScreen[] }, now: Date = new Date()): boolean {
  const outcome: RailOutcome = r.outcome ?? (r.rc === 0 ? 'ok' : 'failed');
  const ok = appendStage(io.stateRoot, { stage: RAIL_STAGE, id: req.id, phase: 'result', at: now.toISOString(), actor: req.actor, reason: `rc=${r.rc ?? 'none'}`,
    path: pathOf(io.policy.paths, { kind: req.kind }), subject: io.host, outcome: outcome === 'up-to-date' ? 'same' : outcome === 'ok' ? 'done' : outcome === 'refused' ? 'refused' : 'lost',
    meta: { kind: req.kind, host: io.host, door: req.door, rc: r.rc, ...(clip(r.detail, 400) ? { detail: clip(r.detail, 400) } : {}), ...(clip(r.target, 64) ? { target: clip(r.target, 64) } : {}), ...(r.patchPaths?.length ? { patchPaths: r.patchPaths } : {}),
      ...(r.isolatedHosts?.length ? { isolatedHosts: r.isolatedHosts } : {}), ...(r.failedHosts?.length ? { failedHosts: r.failedHosts } : {}), ...(r.installedHosts?.length ? { installedHosts: r.installedHosts } : {}), ...(r.namedHosts ? { namedHosts: true } : {}), ...(r.oldScreens?.length ? { oldScreens: r.oldScreens } : {}) } });
  if (ok) removeOpenRequest(io.stateRoot, req.id);
  return ok;
}

/** Recover one interrupted request on takeover. Serialize recoverers and refuse unreadable or malformed ledgers. */
export function closeInterruptedRequest(io: Pick<RailIo, 'stateRoot' | 'policy' | 'host'>, req: { id: string; kind: string; door: string; actor: string }): boolean {
  const path = stageLedgerPath(io.stateRoot, RAIL_STAGE);
  try {
    return withFileLockSync(`${path}.result.lock`, () => {
      const text = readFileSync(path, 'utf8');
      const rows: StageRow[] = text.split('\n').filter(line => line.trim()).map(line => JSON.parse(line) as StageRow);
      const request = rows.find(r => r.stage === RAIL_STAGE && r.id === req.id && r.phase === 'request');
      if (!request) return false;
      if (rows.some(r => r.stage === RAIL_STAGE && r.id === req.id && r.phase === 'result')) return true;
      return closeRequest(io, req, { rc: null, outcome: 'failed', detail: 'execution interrupted; result unknown' });
    }, { breakDeadHolder: true });
  } catch { return false; }
}

/** RAIL-INSTALL-FAIL-NO-REASON r1b: every host that failed in one rail request and why (one line) — kept whatever the verdict. */
export interface RailFailedHost { readonly host: string; readonly detail: string }

/** RAIL-OLD-SCREEN-REPORTED: a host that took the new build but still serves an older web screen, because the new one did not build (null = unknown). */
export interface RailOldScreen { readonly host: string; readonly screenSha: string | null }

/** RAIL-INSTALL-FAIL-NO-REASON: a remote host left behind one rail (the pin moved on without it) — the lag the ledger keeps. */
/** Exit code of a rail that installed HQ and most hosts and left a few behind (any other failure means HQ or most hosts failed). */
export const RAIL_PARTIAL_RC = 5;
/** HQ runs the build of this rail row: every host does, or a few hosts are left behind. */
export const hqInstalled = (e: { readonly outcome?: unknown; readonly rc?: unknown }): boolean =>
  e.outcome === 'ok' && e.rc === 0 || e.outcome === 'failed' && e.rc === RAIL_PARTIAL_RC;
export interface RailIsolatedHost { readonly host: string; readonly detail: string; readonly pinnedSha: string; readonly installedSha: string | null; readonly transportRc?: number; readonly disposable?: true }

/** request → work → result in one call. The work never runs when the request is refused. */
export async function throughDoor<T>(io: RailIo, input: RailRequestInput, work: (id: string) => Promise<{ value: T; rc: number | null; detail?: string | null; target?: string | null; outcome?: RailOutcome; patchPaths?: readonly { host: string; patchPath: string }[]; isolatedHosts?: readonly RailIsolatedHost[]; failedHosts?: readonly RailFailedHost[]; installedHosts?: readonly string[]; namedHosts?: boolean }>, now: () => Date = () => new Date()):
  Promise<{ refused: true; reason: string; id: string; incidentKey: string | null } | { refused: false; id: string; value: T }> {
  const req = openRequest(io, input, now());
  if (!req.ok) return { refused: true, reason: req.reason, id: req.id, incidentKey: req.incidentKey };
  const ref = { id: req.id, kind: input.kind, door: input.door, actor: input.actor!.actor };
  // Exit handlers are synchronous; unlike finally they also run on process.exit(). SIGKILL cannot be handled here.
  const onExit = () => { closeRequest(io, ref, { rc: null, outcome: 'failed', detail: 'process exited; result unknown' }, now()); };
  process.once('exit', onExit);
  try {
    const r = await work(req.id);
    process.removeListener('exit', onExit);
    closeRequest(io, ref, r, now());
    return { refused: false, id: req.id, value: r.value };
  } catch (e) {
    process.removeListener('exit', onExit);
    closeRequest(io, ref, { rc: null, outcome: 'failed', detail: `threw: ${String(e).slice(0, 300)}` }, now());
    throw e;
  }
}

// ── projection ──────────────────────────────────────────────────────────────────────────────────────────────────────

export interface RailEntry {
  readonly id: string; readonly kind: string; readonly host: string; readonly door: string;
  readonly actor: string | null; readonly why: string | null; readonly approval: string | null; readonly target: string | null;
  readonly requestedAt: string; readonly endedAt: string | null; readonly rc: number | null;
  readonly outcome: RailOutcome | 'open'; readonly detail: string | null;
  readonly patchPaths?: readonly { host: string; patchPath: string }[];
  readonly isolatedHosts?: readonly RailIsolatedHost[];
  readonly failedHosts?: readonly RailFailedHost[];
  /** The servers this rail put the build on. A row from before 12-23 17:00 does not say. */
  readonly installedHosts?: readonly string[];
  /** This rail was for the hosts it was given, so its rc says nothing about the others. */
  readonly namedHosts?: true;
  readonly oldScreens?: readonly RailOldScreen[];
  /** FLEET-LEAD-INSTALLED-SHA (kind rail): what this rail did on its own host, whatever its rc — one failed remote host makes the rail rc 1/5. */
  readonly hq?: { readonly outcome: RailEntry['outcome']; readonly target: string | null };
}
export interface RailProjection {
  readonly entries: readonly RailEntry[];
  readonly last: RailEntry | null;
  readonly lastByHost: Readonly<Record<string, RailEntry>>;
  readonly lastByKind: Readonly<Record<string, RailEntry>>;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
export function readRailRows(stateRoot: string, limit = 5000): StageRow[] { return readStage(stateRoot, RAIL_STAGE, limit); }

/** A row about the build of its own host. A rail and an update-all row judge the whole fleet. */
const ownInstall = (e: RailEntry): boolean => e.kind !== 'rail' && e.kind !== 'update-all';
/** The build this ledger's host runs: the target of its newest own install that ended ok (12 to 40 hex) — null = none on file. */
export function hqInstalledSha(proj: RailProjection): string | null {
  for (const e of [...proj.entries].reverse()) if (ownInstall(e) && e.outcome === 'ok') {
    const sha = /([0-9a-f]{12,40})$/u.exec(e.target ?? '')?.[1];
    if (sha) return sha;
  }
  return null;
}

/** The shared projection (one line per request) read as rail entries (kind · host · door · rc from meta). */
/** Disposable hosts the newest install could not update → the build they missed. The next install that includes the host settles it. */
export function spotsLeftBehind(proj: RailProjection): ReadonlyMap<string, string> {
  const last = [...proj.entries].reverse().find(e => e.kind === 'rail' && hqInstalled(e));
  return new Map((last?.isolatedHosts ?? []).filter(h => h.disposable).map(h => [h.host, h.pinnedSha]));
}

export function projectRail(rows: readonly StageRow[], filter: { host?: string | null } = {}): RailProjection {
  const entries: RailEntry[] = projectStage(rows).lines.map((l): RailEntry => {
    const m = l.meta as Obj;
    return { id: l.id, kind: str(m.kind) ?? l.path, host: str(m.host) ?? l.subject, door: str(m.door) ?? '?',
      actor: l.actor === NO_ACTOR ? null : l.actor, why: l.reason === NO_REASON ? null : l.reason, approval: l.approval ?? null, target: str(m.target),
      requestedAt: l.at, endedAt: l.doneAt ?? null, rc: typeof m.rc === 'number' ? m.rc : null,
      outcome: l.outcome === 'same' ? 'up-to-date' : l.outcome === 'done' ? 'ok' : l.outcome === 'refused' ? 'refused' : l.outcome ? 'failed' : 'open', detail: str(m.detail),
      ...(Array.isArray(m.patchPaths) ? { patchPaths: m.patchPaths.filter((p): p is { host: string; patchPath: string } => isObj(p) && typeof p.host === 'string' && typeof p.patchPath === 'string') } : {}),
      ...(Array.isArray(m.isolatedHosts) ? { isolatedHosts: m.isolatedHosts.filter((h): h is RailIsolatedHost => isObj(h) && typeof h.host === 'string' && typeof h.detail === 'string' && typeof h.pinnedSha === 'string') } : {}),
      ...(Array.isArray(m.failedHosts) ? { failedHosts: m.failedHosts.filter((h): h is RailFailedHost => isObj(h) && typeof h.host === 'string' && typeof h.detail === 'string') } : {}),
      ...(Array.isArray(m.installedHosts) ? { installedHosts: m.installedHosts.filter((h): h is string => typeof h === 'string') } : {}),
      ...(m.namedHosts === true ? { namedHosts: true as const } : {}),
      ...(Array.isArray(m.oldScreens) ? { oldScreens: m.oldScreens.filter((h): h is RailOldScreen => isObj(h) && typeof h.host === 'string') } : {}) };
  }).filter(e => !filter.host || e.host === filter.host).sort((a, b) => a.requestedAt.localeCompare(b.requestedAt));
  for (const [i, e] of entries.entries()) if (e.kind === 'rail') {
    const own = entries.slice(i + 1).find(x => x.host === e.host && ownInstall(x) && (!e.endedAt || x.requestedAt <= e.endedAt));
    if (own) entries[i] = { ...e, hq: { outcome: own.outcome, target: own.target } };
  }
  const lastByHost: Record<string, RailEntry> = {}; const lastByKind: Record<string, RailEntry> = {};
  for (const e of entries) { lastByHost[e.host] = e; lastByKind[e.kind] = e; }
  return { entries, last: entries.at(-1) ?? null, lastByHost, lastByKind };
}

/** The KPI numbers, every formula from rail.yaml. last_age_min = minutes since the newest matching entry (null = none). */
export function railKpis(policy: RailPolicy, proj: RailProjection, now: Date): Record<string, number | null> {
  const out: Record<string, number | null> = {};
  for (const k of policy.kpis) {
    const since = now.getTime() - k.windowH * 3_600_000;
    const hit = proj.entries.filter(e => (!k.kinds || k.kinds.includes(e.kind)) && (!k.outcome || e.outcome === k.outcome) && Date.parse(e.requestedAt) >= since);
    out[k.name] = k.agg === 'count' ? hit.length : hit.length ? Math.round((now.getTime() - Date.parse(hit.at(-1)!.endedAt ?? hit.at(-1)!.requestedAt)) / 60_000) : null;
  }
  return out;
}

/** The newest install-kind entry (the situation board's «마지막 설치»). */
export function lastInstall(policy: RailPolicy, proj: RailProjection): RailEntry | null {
  return proj.entries.filter(e => policy.installKinds.includes(e.kind)).at(-1) ?? null;
}

/** A target shown short: the trailing commit (12) of a sha or a version dir «versions/<판>-dev.<sha12>», else the first 32 chars. */
export const shortTarget = (t: string): string => /([0-9a-f]{12,40})$/u.exec(t)?.[1]?.slice(0, 12) ?? t.slice(0, 32);

export const entryLine = (e: RailEntry): string =>
  `${e.requestedAt.slice(5, 16).replace('T', ' ')}Z ${e.host} ${e.kind} ${e.outcome}${e.rc !== null ? ` rc=${e.rc}` : ''} · 행위자 ${e.actor ?? '없음'}${e.why ? ` · 사유 ${e.why.slice(0, 60)}` : ''}${e.target ? ` · 대상 ${shortTarget(e.target)}` : ''}${e.hq && e.outcome === 'failed' ? ` · 본부 ${e.hq.outcome === 'ok' ? '설치됨' : e.hq.outcome}${e.hq.target ? ` ${shortTarget(e.hq.target)}` : ''}` : ''}${e.oldScreens?.length ? ` · 화면은 옛 판 ${e.oldScreens.map(h => `${h.host}(${h.screenSha?.slice(0, 12) ?? '모름'})`).join(', ')}` : ''}${e.failedHosts?.length ? ` · 실패 호스트 ${e.failedHosts.map(h => h.host).join(', ')}` : ''} · 문 ${e.door}`;

/** One line for the situation board: «마지막 설치 11-30 17:29Z <host> rollback ok · 행위자 RAIL-CANARY · <sha12>». */
export const lastInstallLine = (e: { at: string; host: string; kind: string; outcome: string; actor: string | null; target: string | null } | null | undefined): string =>
  e ? `마지막 설치 ${e.at.slice(5, 16).replace('T', ' ')}Z ${e.host} ${e.kind} ${e.outcome} · 행위자 ${e.actor ?? '없음'}${e.target ? ` · ${shortTarget(e.target)}` : ''}` : '';

export function defaultHost(): string { return (hostname().split('.')[0] || 'unknown').toLowerCase(); }
export function terminalOf(): { tty: boolean; user: string | null } {
  let user: string | null = null;
  try { user = userInfo().username; } catch { user = process.env.USER ?? null; }
  return { tty: process.stdin.isTTY === true && process.stdout.isTTY === true, user };
}
