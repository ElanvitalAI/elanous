// SESSION-REHYDRATE (0.4.2 P0) — session = actor continuity, not process lifetime.
//
// S: restarting a process, switching models (codex <-> claude), or moving seats lost working state unless a hand wrote a
//    manual HANDOFF document.
// C: an actor's continuity has three structured parts — memory projection (index + live directive cards), work set
//    (open cells · open PRs · active leases), and conversation summary (goal · last verified state · pending decisions · summary).
// A: store one actor-keyed bundle under <stateRoot>/session-rehydrate/<actorId>.json (atomic write · O_NOFOLLOW boundary ·
//    actorId integrity check · manualHandoffUsed: false) and automatically inject it on the first turn of any new process,
//    model switch, or seat move — with explicit failure records and retry on read/write faults.
import {
  closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync,
  readFileSync, readSync, realpathSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parse } from 'yaml';
import { debug, redactSecretText } from '../debug/log.js';
import { readSeatMemoryIndex } from '../seat-memory/seat-memory.js';
import { crownTurnTail } from '../seat-memory/seat-memory-layers.js';

export interface SessionRehydratePolicy {
  readonly subdir: string;
  readonly maxBundleBytes: number;
  readonly maxMemoryLines: number;
  readonly maxDirectives: number;
  readonly maxWorkItems: number;
  readonly maxPendingDecisions: number;
  readonly maxSummaryChars: number;
  readonly maxLineChars: number;
  readonly readRetries: number;
}

const fallbackPolicy = (): SessionRehydratePolicy => ({
  subdir: 'session-rehydrate',
  maxBundleBytes: 131072,
  maxMemoryLines: 24,
  maxDirectives: 12,
  maxWorkItems: 20,
  maxPendingDecisions: 12,
  maxSummaryChars: 1200,
  maxLineChars: 240,
  readRetries: 1,
});

export const sessionRehydratePolicyPath = (root = resolve(import.meta.dir, '../..')): string =>
  join(root, 'graphs', 'policies', 'session-rehydrate.yaml');

const isRec = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const posInt = (v: unknown, d: number): number => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : d);

export function loadSessionRehydratePolicy(path = sessionRehydratePolicyPath()): SessionRehydratePolicy {
  const d = fallbackPolicy();
  try {
    const raw: unknown = parse(readFileSync(path, 'utf8'));
    if (!isRec(raw)) return d;
    const store = isRec(raw.store) ? raw.store : {};
    const caps = isRec(raw.caps) ? raw.caps : {};
    const retry = isRec(raw.retry) ? raw.retry : {};
    const subdir = typeof store.subdir === 'string' && /^[a-z0-9][a-z0-9._-]{0,63}$/iu.test(store.subdir.trim())
      ? store.subdir.trim()
      : d.subdir;
    return {
      subdir,
      maxBundleBytes: posInt(store.max_bundle_bytes, d.maxBundleBytes) || d.maxBundleBytes,
      maxMemoryLines: posInt(caps.max_memory_lines, d.maxMemoryLines) || d.maxMemoryLines,
      maxDirectives: posInt(caps.max_directives, d.maxDirectives) || d.maxDirectives,
      maxWorkItems: posInt(caps.max_work_items, d.maxWorkItems) || d.maxWorkItems,
      maxPendingDecisions: posInt(caps.max_pending_decisions, d.maxPendingDecisions) || d.maxPendingDecisions,
      maxSummaryChars: posInt(caps.max_summary_chars, d.maxSummaryChars) || d.maxSummaryChars,
      maxLineChars: posInt(caps.max_line_chars, d.maxLineChars) || d.maxLineChars,
      readRetries: posInt(retry.read_retries, d.readRetries),
    };
  } catch {
    return d;
  }
}

export interface ActorWorkItem {
  readonly kind: 'cell' | 'pr' | 'lease';
  readonly id: string;
  readonly title?: string;
  readonly status?: string;
  readonly detail?: string;
}

export interface ActorWorkSet {
  readonly cells: readonly ActorWorkItem[];
  readonly prs: readonly ActorWorkItem[];
  readonly leases: readonly ActorWorkItem[];
}

export interface ActorContinuitySummary {
  readonly goal: string;
  readonly lastVerifiedState: string;
  readonly pendingDecisions: readonly string[];
  readonly conversationSummary: string;
}

export interface ActorMemoryProjection {
  readonly memoryIndexLines: readonly string[];
  readonly directives: readonly string[];
}

export interface SessionRehydrateBundle {
  readonly schema: 'session-rehydrate/1';
  readonly actorId: string;
  readonly updatedAt: string;
  readonly generation: number;
  readonly seat?: string;
  readonly provider?: string;
  readonly model?: string;
  readonly manualHandoffUsed: false;
  readonly projection: ActorMemoryProjection;
  readonly workSet: ActorWorkSet;
  readonly summary: ActorContinuitySummary;
}

export interface RehydrateEvent {
  readonly kind: 'saved' | 'write-failed' | 'loaded' | 'read-failed' | 'read-retry' | 'injected' | 'skipped' | 'empty-workset';
  readonly actorId: string;
  readonly detail: string;
}

export interface RehydrateStoreDeps {
  readonly stateRoot?: string;
  readonly policy?: SessionRehydratePolicy;
  readonly now?: () => Date;
  /** Optional fault-injection hook for writing the atomic temp file. */
  readonly writeAtomic?: (tmpPath: string, finalPath: string, payload: string) => void;
  /** Optional fault-injection hook for reading a bundle file. */
  readonly readBundleText?: (path: string, attempt: number) => string;
}

export interface RehydrateProcessState {
  readonly injectedKeys: Set<string>;
  readonly lastByActor: Map<string, { seat: string; provider: string; model: string; sessionId: string }>;
}

export function createRehydrateProcessState(): RehydrateProcessState {
  return { injectedKeys: new Set<string>(), lastByActor: new Map() };
}

const defaultProcessState = createRehydrateProcessState();
export function resetRehydrateProcessStateForTest(): void {
  defaultProcessState.injectedKeys.clear();
  defaultProcessState.lastByActor.clear();
}

const ACTOR_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/u;

export function normalizeActorId(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || !ACTOR_ID_RE.test(trimmed) || trimmed.includes('..')) return null;
  return trimmed;
}

function safeLine(value: string, maxChars: number): string {
  return redactSecretText(value.replace(/[\x00-\x1f\x7f]/gu, ' ').replace(/\s+/gu, ' ').trim()).slice(0, maxChars);
}

function defaultStateRoot(): string {
  const env = (process.env.ELANOUS_STATE_DIR ?? '').trim();
  if (env) return env;
  const home = (process.env.HOME ?? '').trim();
  return home ? join(home, '.elanous') : join(process.cwd(), '.elanous');
}

function verifiedStoreDir(stateRoot: string, subdir: string, create: boolean): { ok: true; dir: string } | { ok: false; error: string } {
  const base = resolve(stateRoot);
  const target = resolve(base, subdir);
  const rel = relative(base, target);
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    return { ok: false, error: 'containment-rejected' };
  }
  try {
    if (create) mkdirSync(target, { recursive: true });
    const baseStat = lstatSync(base);
    if (!baseStat.isDirectory() || baseStat.isSymbolicLink()) return { ok: false, error: 'base-not-real-dir' };
    const targetStat = lstatSync(target);
    if (!targetStat.isDirectory() || targetStat.isSymbolicLink()) return { ok: false, error: 'store-symlink-rejected' };
    const realBase = realpathSync(base);
    const realTarget = realpathSync(target);
    const realRel = relative(realBase, realTarget);
    if (!realRel || realRel === '..' || realRel.startsWith(`..${sep}`) || isAbsolute(realRel)) {
      return { ok: false, error: 'realpath-escape-rejected' };
    }
    return { ok: true, dir: realTarget };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? 'unknown';
    return { ok: false, error: `store-dir-error(${code})` };
  }
}

function bundleFileName(actorId: string): string {
  return `${actorId.replace(/[:/\\]/gu, '_')}.json`;
}

function clampWorkItems(items: readonly ActorWorkItem[], kind: ActorWorkItem['kind'], policy: SessionRehydratePolicy): ActorWorkItem[] {
  return items.slice(0, policy.maxWorkItems).map((item) => ({
    kind,
    id: safeLine(item.id, policy.maxLineChars),
    ...(item.title ? { title: safeLine(item.title, policy.maxLineChars) } : {}),
    ...(item.status ? { status: safeLine(item.status, 48) } : {}),
    ...(item.detail ? { detail: safeLine(item.detail, policy.maxLineChars) } : {}),
  })).filter((item) => item.id.length > 0);
}

export interface SaveRehydrateInput {
  readonly seat?: string;
  readonly provider?: string;
  readonly model?: string;
  readonly projection: ActorMemoryProjection;
  readonly workSet: ActorWorkSet;
  readonly summary: ActorContinuitySummary;
  readonly generation?: number;
}

export interface SaveRehydrateResult {
  readonly ok: boolean;
  readonly actorId: string;
  readonly bundle?: SessionRehydrateBundle;
  readonly path?: string;
  readonly error?: string;
  readonly event: RehydrateEvent;
}

/** Save one actor's rehydration bundle atomically (no manual HANDOFF file). Fails loudly with an event on write error. */
export function saveRehydrateBundle(
  rawActorId: string,
  input: SaveRehydrateInput,
  deps: RehydrateStoreDeps = {},
): SaveRehydrateResult {
  const actorId = normalizeActorId(rawActorId);
  if (!actorId) {
    const event: RehydrateEvent = { kind: 'write-failed', actorId: rawActorId, detail: 'invalid-actor-id' };
    try { debug.log('session.rehydrate', 'write-failed', { actorId: rawActorId, error: 'invalid-actor-id' }); } catch { /* fail-soft */ }
    return { ok: false, actorId: rawActorId, error: 'invalid-actor-id', event };
  }
  const policy = deps.policy ?? loadSessionRehydratePolicy();
  const root = deps.stateRoot ?? defaultStateRoot();
  const dirCheck = verifiedStoreDir(root, policy.subdir, true);
  if (!dirCheck.ok) {
    const event: RehydrateEvent = { kind: 'write-failed', actorId, detail: dirCheck.error };
    try { debug.log('session.rehydrate', 'write-failed', { actorId, error: dirCheck.error }); } catch { /* fail-soft */ }
    return { ok: false, actorId, error: dirCheck.error, event };
  }
  const finalPath = join(dirCheck.dir, bundleFileName(actorId));
  let priorGen = 0;
  try {
    const existing = loadRehydrateBundle(actorId, { ...deps, stateRoot: root, policy });
    if (existing.ok && existing.bundle) priorGen = existing.bundle.generation;
  } catch { /* no prior bundle */ }
  const now = (deps.now ?? (() => new Date()))();
  const bundle: SessionRehydrateBundle = {
    schema: 'session-rehydrate/1',
    actorId,
    updatedAt: now.toISOString(),
    generation: input.generation ?? priorGen + 1,
    ...(input.seat ? { seat: safeLine(input.seat, 64) } : {}),
    ...(input.provider ? { provider: safeLine(input.provider, 64) } : {}),
    ...(input.model ? { model: safeLine(input.model, 96) } : {}),
    manualHandoffUsed: false,
    projection: {
      memoryIndexLines: input.projection.memoryIndexLines.map((l) => safeLine(l, policy.maxLineChars)).filter(Boolean).slice(0, policy.maxMemoryLines),
      directives: input.projection.directives.map((d) => safeLine(d, policy.maxLineChars)).filter(Boolean).slice(0, policy.maxDirectives),
    },
    workSet: {
      cells: clampWorkItems(input.workSet.cells, 'cell', policy),
      prs: clampWorkItems(input.workSet.prs, 'pr', policy),
      leases: clampWorkItems(input.workSet.leases, 'lease', policy),
    },
    summary: {
      goal: safeLine(input.summary.goal, policy.maxSummaryChars),
      lastVerifiedState: safeLine(input.summary.lastVerifiedState, policy.maxSummaryChars),
      pendingDecisions: input.summary.pendingDecisions.map((d) => safeLine(d, policy.maxLineChars)).filter(Boolean).slice(0, policy.maxPendingDecisions),
      conversationSummary: safeLine(input.summary.conversationSummary, policy.maxSummaryChars),
    },
  };
  const payload = `${JSON.stringify(bundle, null, 2)}\n`;
  if (Buffer.byteLength(payload, 'utf8') > policy.maxBundleBytes) {
    const event: RehydrateEvent = { kind: 'write-failed', actorId, detail: `bundle-over-limit(${Buffer.byteLength(payload, 'utf8')}>${policy.maxBundleBytes})` };
    try { debug.log('session.rehydrate', 'write-failed', { actorId, error: event.detail }); } catch { /* fail-soft */ }
    return { ok: false, actorId, path: finalPath, error: event.detail, event };
  }
  const tmpPath = join(dirCheck.dir, `.${bundleFileName(actorId)}.tmp-${process.pid}-${now.getTime()}-${Math.floor(Math.random() * 1e6)}`);
  try {
    // Reject writing onto a symlink target
    try {
      if (lstatSync(finalPath).isSymbolicLink()) throw new Error('target-symlink-rejected');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
    if (deps.writeAtomic) {
      deps.writeAtomic(tmpPath, finalPath, payload);
    } else {
      writeFileSync(tmpPath, payload, { encoding: 'utf8', mode: 0o600 });
      renameSync(tmpPath, finalPath);
    }
    const event: RehydrateEvent = { kind: 'saved', actorId, detail: `gen=${bundle.generation} cells=${bundle.workSet.cells.length} prs=${bundle.workSet.prs.length} leases=${bundle.workSet.leases.length}` };
    try { debug.log('session.rehydrate', 'saved', { actorId, generation: bundle.generation, path: finalPath }); } catch { /* fail-soft */ }
    return { ok: true, actorId, bundle, path: finalPath, event };
  } catch (error) {
    try { rmSync(tmpPath, { force: true }); } catch { /* ignore cleanup error */ }
    const msg = error instanceof Error ? error.message : String(error);
    const event: RehydrateEvent = { kind: 'write-failed', actorId, detail: msg };
    try { debug.log('session.rehydrate', 'write-failed', { actorId, error: msg }); } catch { /* fail-soft */ }
    return { ok: false, actorId, path: finalPath, error: msg, event };
  }
}

/** Assemble one actor's bundle directly from a live seat-memory directory (projection + crown directives) + workSet + summary, and persist it. */
export function buildRehydrateBundleForActor(
  actorId: string,
  sources: {
    readonly seat?: string;
    readonly provider?: string;
    readonly model?: string;
    readonly seatMemoryDir?: string;
    readonly extraDirectives?: readonly string[];
    readonly extraMemoryLines?: readonly string[];
    readonly workSet: ActorWorkSet;
    readonly summary: ActorContinuitySummary;
  },
  deps: RehydrateStoreDeps = {},
): SaveRehydrateResult {
  const nowMs = (deps.now ?? (() => new Date()))().getTime();
  const memoryIndexLines: string[] = [...(sources.extraMemoryLines ?? [])];
  const directives: string[] = [...(sources.extraDirectives ?? [])];
  if (sources.seatMemoryDir) {
    try {
      const idx = readSeatMemoryIndex(sources.seatMemoryDir);
      for (const line of idx.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('- ['))) {
        memoryIndexLines.push(line);
      }
      const tail = crownTurnTail(
        { seat: sources.seat ?? actorId, dir: sources.seatMemoryDir, nowMs, snapshot: null },
        { prefix: 'crown-', turnMaxCards: 12, turnMaxChars: 2400, turnCardChars: 160, updateMaxChars: 0 },
      );
      if (tail) {
        for (const line of tail.text.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('- crown-'))) {
          directives.push(line.slice(2).trim());
        }
      }
    } catch { /* fail-soft: keep explicit memory/directives */ }
  }
  return saveRehydrateBundle(actorId, {
    ...(sources.seat ? { seat: sources.seat } : {}),
    ...(sources.provider ? { provider: sources.provider } : {}),
    ...(sources.model ? { model: sources.model } : {}),
    projection: {
      memoryIndexLines: [...new Set(memoryIndexLines)],
      directives: [...new Set(directives)],
    },
    workSet: sources.workSet,
    summary: sources.summary,
  }, deps);
}

export interface LoadRehydrateResult {
  readonly ok: boolean;
  readonly actorId: string;
  readonly bundle?: SessionRehydrateBundle;
  readonly notFound?: boolean;
  readonly error?: string;
  readonly event: RehydrateEvent;
}

function readRegularFileNoFollow(filePath: string, maxBytes: number): { ok: true; text: string } | { ok: false; code: string; error: string } {
  let fd: number;
  try { fd = openSync(filePath, constants.O_RDONLY | constants.O_NOFOLLOW); }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? 'unknown';
    return { ok: false, code, error: `open-failed(${code})` };
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) return { ok: false, code: 'EINVAL', error: 'not-regular-file' };
    if (stat.size > maxBytes) return { ok: false, code: 'EFBIG', error: `bundle-too-large(${stat.size}>${maxBytes})` };
    const buf = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < buf.length) {
      const n = readSync(fd, buf, offset, buf.length - offset, null);
      if (n === 0) break;
      offset += n;
    }
    return { ok: true, text: buf.subarray(0, offset).toString('utf8') };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? 'unknown';
    return { ok: false, code, error: `read-failed(${code})` };
  } finally {
    closeSync(fd);
  }
}

/** Load and validate one actor's bundle with O_NOFOLLOW boundary and strict actorId verification. */
export function loadRehydrateBundle(
  rawActorId: string,
  deps: RehydrateStoreDeps = {},
  attempt = 0,
): LoadRehydrateResult {
  const actorId = normalizeActorId(rawActorId);
  if (!actorId) {
    const event: RehydrateEvent = { kind: 'read-failed', actorId: rawActorId, detail: 'invalid-actor-id' };
    return { ok: false, actorId: rawActorId, error: 'invalid-actor-id', event };
  }
  const policy = deps.policy ?? loadSessionRehydratePolicy();
  const root = deps.stateRoot ?? defaultStateRoot();
  const dirCheck = verifiedStoreDir(root, policy.subdir, false);
  if (!dirCheck.ok) {
    const notFound = dirCheck.error === 'store-dir-error(ENOENT)';
    const event: RehydrateEvent = { kind: 'read-failed', actorId, detail: dirCheck.error };
    if (!notFound) { try { debug.log('session.rehydrate', 'read-failed', { actorId, error: dirCheck.error }); } catch { /* fail-soft */ } }
    return { ok: false, actorId, notFound, error: dirCheck.error, event };
  }
  const filePath = join(dirCheck.dir, bundleFileName(actorId));
  let text: string;
  if (deps.readBundleText) {
    try { text = deps.readBundleText(filePath, attempt); }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      const msg = error instanceof Error ? error.message : String(error);
      const event: RehydrateEvent = { kind: 'read-failed', actorId, detail: msg };
      try { debug.log('session.rehydrate', 'read-failed', { actorId, attempt, error: msg }); } catch { /* fail-soft */ }
      return { ok: false, actorId, notFound: code === 'ENOENT', error: msg, event };
    }
  } else {
    const read = readRegularFileNoFollow(filePath, policy.maxBundleBytes);
    if (!read.ok) {
      const notFound = read.code === 'ENOENT';
      const event: RehydrateEvent = { kind: 'read-failed', actorId, detail: read.error };
      if (!notFound) { try { debug.log('session.rehydrate', 'read-failed', { actorId, attempt, error: read.error }); } catch { /* fail-soft */ } }
      return { ok: false, actorId, notFound, error: read.error, event };
    }
    text = read.text;
  }
  let parsed: unknown;
  try { parsed = JSON.parse(text); }
  catch (error) {
    const msg = `corrupt-json(${error instanceof Error ? error.message.slice(0, 80) : String(error)})`;
    const event: RehydrateEvent = { kind: 'read-failed', actorId, detail: msg };
    try { debug.log('session.rehydrate', 'read-failed', { actorId, attempt, error: msg }); } catch { /* fail-soft */ }
    return { ok: false, actorId, error: msg, event };
  }
  if (!isRec(parsed) || parsed.schema !== 'session-rehydrate/1' || parsed.actorId !== actorId) {
    const mismatch = isRec(parsed) && typeof parsed.actorId === 'string' && parsed.actorId !== actorId
      ? `actor-mismatch(expected=${actorId},got=${parsed.actorId})`
      : 'invalid-bundle-schema';
    const event: RehydrateEvent = { kind: 'read-failed', actorId, detail: mismatch };
    try { debug.log('session.rehydrate', 'read-failed', { actorId, attempt, error: mismatch }); } catch { /* fail-soft */ }
    return { ok: false, actorId, error: mismatch, event };
  }
  const bundle = parsed as unknown as SessionRehydrateBundle;
  const event: RehydrateEvent = { kind: 'loaded', actorId, detail: `gen=${bundle.generation}` };
  return { ok: true, actorId, bundle, event };
}

export type RehydrateTransition = 'restart' | 'model-switch' | 'seat-move' | 'already-injected';

/** Render a deterministic first-turn rehydration prompt block (no manual HANDOFF document needed). */
export function renderRehydrateFirstTurnBlock(bundle: SessionRehydrateBundle, transition: Exclude<RehydrateTransition, 'already-injected'>): string {
  const formatItems = (items: readonly ActorWorkItem[]) =>
    items.length ? items.map((i) => `${i.id}${i.title ? ` (${i.title})` : ''}${i.status ? ` [${i.status}]` : ''}${i.detail ? ` — ${i.detail}` : ''}`).join(' · ') : '없음';
  const emptyWork = bundle.workSet.cells.length === 0 && bundle.workSet.prs.length === 0 && bundle.workSet.leases.length === 0;
  return [
    `## 세션 자동 복원 (SESSION-REHYDRATE · actor=${bundle.actorId} · gen=${bundle.generation} · transition=${transition} · 수기 HANDOFF=0)`,
    `- 목표: ${bundle.summary.goal || '없음'}`,
    `- 마지막 확인 상태: ${bundle.summary.lastVerifiedState || '없음'}`,
    `- 남은 결정: ${bundle.summary.pendingDecisions.length ? bundle.summary.pendingDecisions.join(' | ') : '없음'}`,
    `- 대화 요약: ${bundle.summary.conversationSummary || '없음'}`,
    `- 메모리 투영: ${bundle.projection.memoryIndexLines.length ? bundle.projection.memoryIndexLines.join(' | ') : '없음'}`,
    `- 유효 지시 카드: ${bundle.projection.directives.length ? bundle.projection.directives.join(' | ') : '없음'}`,
    emptyWork
      ? '- 작업 집합: 빈 작업 집합 (열린 칸 0 · 열린 PR 0 · 임대 0)'
      : [
          `- 작업 집합 · 열린 칸: ${formatItems(bundle.workSet.cells)}`,
          `- 작업 집합 · 열린 PR: ${formatItems(bundle.workSet.prs)}`,
          `- 작업 집합 · 임대: ${formatItems(bundle.workSet.leases)}`,
        ].join('\n'),
  ].join('\n');
}

export interface RehydrateFirstTurnInput {
  readonly actorId: string;
  readonly sessionId: string;
  readonly seat?: string;
  readonly provider?: string;
  readonly model?: string;
}

export interface RehydrateFirstTurnResult {
  readonly ok: boolean;
  readonly injected: boolean;
  readonly actorId: string;
  readonly transition: RehydrateTransition;
  readonly manualHandoffUsed: false;
  readonly emptyWorkSet?: boolean;
  readonly bundle?: SessionRehydrateBundle;
  readonly text: string | null;
  readonly error?: string;
  readonly events: readonly RehydrateEvent[];
}

/**
 * First-turn automatic rehydration for a process restart, model switch (codex <-> claude), or seat move.
 * Retries transient read failures per policy, records all events, and never blocks or throws.
 */
export function rehydrateActorFirstTurn(
  input: RehydrateFirstTurnInput,
  deps: RehydrateStoreDeps & { readonly processState?: RehydrateProcessState } = {},
): RehydrateFirstTurnResult {
  const state = deps.processState ?? defaultProcessState;
  const seat = input.seat ?? '';
  const provider = input.provider ?? '';
  const model = input.model ?? '';
  const key = `${input.actorId}|${input.sessionId}|${provider}|${model}|${seat}`;
  if (state.injectedKeys.has(key)) {
    return {
      ok: true,
      injected: false,
      actorId: input.actorId,
      transition: 'already-injected',
      manualHandoffUsed: false,
      text: null,
      events: [{ kind: 'skipped', actorId: input.actorId, detail: 'already-injected' }],
    };
  }
  const prev = state.lastByActor.get(input.actorId);
  const transition: Exclude<RehydrateTransition, 'already-injected'> = !prev
    ? 'restart'
    : (prev.seat !== seat && seat !== '') ? 'seat-move'
    : (prev.provider !== provider || prev.model !== model) ? 'model-switch'
    : 'restart';

  const policy = deps.policy ?? loadSessionRehydratePolicy();
  const events: RehydrateEvent[] = [];
  let loaded: LoadRehydrateResult = loadRehydrateBundle(input.actorId, { ...deps, policy }, 0);
  events.push(loaded.event);
  for (let attempt = 1; !loaded.ok && !loaded.notFound && attempt <= policy.readRetries; attempt += 1) {
    events.push({ kind: 'read-retry', actorId: input.actorId, detail: `attempt=${attempt}` });
    loaded = loadRehydrateBundle(input.actorId, { ...deps, policy }, attempt);
    events.push(loaded.event);
  }
  if (!loaded.ok || !loaded.bundle) {
    return {
      ok: false,
      injected: false,
      actorId: input.actorId,
      transition,
      manualHandoffUsed: false,
      text: null,
      ...(loaded.error ? { error: loaded.error } : {}),
      events,
    };
  }
  const bundle = loaded.bundle;
  const emptyWorkSet = bundle.workSet.cells.length === 0 && bundle.workSet.prs.length === 0 && bundle.workSet.leases.length === 0;
  if (emptyWorkSet) events.push({ kind: 'empty-workset', actorId: bundle.actorId, detail: 'cells=0 prs=0 leases=0' });
  const text = renderRehydrateFirstTurnBlock(bundle, transition);
  state.injectedKeys.add(key);
  state.lastByActor.set(input.actorId, { seat, provider, model, sessionId: input.sessionId });
  events.push({ kind: 'injected', actorId: bundle.actorId, detail: `transition=${transition} gen=${bundle.generation}` });
  try { debug.log('session.rehydrate', 'injected', { actorId: bundle.actorId, transition, generation: bundle.generation, emptyWorkSet }); } catch { /* fail-soft */ }
  return {
    ok: true,
    injected: true,
    actorId: bundle.actorId,
    transition,
    manualHandoffUsed: false,
    emptyWorkSet,
    bundle,
    text,
    events,
  };
}
