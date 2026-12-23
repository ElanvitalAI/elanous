/**
 * CONTEXT-BUS STREAM (OP-CONTEXT-BUS-MERGE · 0.4.7) — single append-only context-bus storage & write path.
 *
 * S: op-context-bus lived in a separate `<stateRoot>/op-context-bus/<SPACE>.jsonl` storage & write path alongside
 *    context-bus.
 * C: one storage directory (`<stateRoot>/context-bus/`), one stream (`stream.jsonl`) and one ack log (`acks.jsonl`),
 *    zero separate `op-context-bus` storage or write paths; OP context window is a pure `space === 'OP'` filter view
 *    over the unified stream, preserving identical digest, dedupe, conflict, rollup, lock, and watch behavior.
 * Q: where does every space's context-bus item live, and how does OP read its window?
 * A: `<stateRoot>/context-bus/stream.jsonl` (each row tagged with `space`) + `<stateRoot>/context-bus/acks.jsonl`;
 *    `readContextBus(stateRoot, { space })` and `readOpContextWindow(stateRoot)` project any space as a filter view.
 */
import { createHash, randomBytes } from 'node:crypto';
import {
  appendFileSync,
  closeSync,
  existsSync,
  fstatSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import {
  loadBusQosPolicy,
  planQosDigest,
  tryLoadBusQosPolicy,
  type BusQosMaskPolicy,
  type BusQosPolicy,
} from '../op-context-bus/qos.js';
import { saveBusDecision } from '../op-context-bus/decision-memory.js';
import { BusIndex } from './bus-index.js';
import { StreamTail } from './tail.js';

export const BUS_TYPES = ['ceo-request', 'decision', 'commitment', 'status', 'handoff', 'opinion', 'consult'] as const;
export type BusType = typeof BUS_TYPES[number];
/** Types that are never folded by the rollup and always listed first in a digest (ceo-request pinned on top). */
export const BUS_PINNED_TYPES: readonly BusType[] = ['ceo-request', 'decision', 'commitment'];
/** Types the rollup may fold. */
const FOLDABLE: ReadonlySet<string> = new Set(['status', 'opinion']);
export const BUS_DEFAULT_SPACE = 'OP';
/** The two readers whose acks bound the OP space's rollup (a row neither has seen is never folded) — other spaces: their ackers. */
export const BUS_READERS: readonly string[] = ['OP', 'DIRECTOR', 'CLAUDE-OP'];   // DIRECTOR = the OP seat (SEAT-RENAME-DIRECTOR)

export interface ContextBusStreamPolicy {
  readonly maxLines: number;
  readonly lockStaleMs: number;
  readonly lockTries: number;
  readonly lockWaitMs: number;
}

export const contextBusStreamPolicyPath = (root = resolve(import.meta.dir, '../..')): string =>
  join(root, 'graphs', 'policies', 'context-bus.yaml');

/** Pure: parse `stream:` bounds from graphs/policies/context-bus.yaml (fail-closed on missing or invalid fields). */
export function parseContextBusStreamPolicy(text: string): ContextBusStreamPolicy {
  const parsed = (parseYaml(text) ?? {}) as { version?: unknown; stream?: Record<string, unknown> };
  if (parsed.version !== 1) throw new Error('context-bus stream policy: version must be 1');
  const posInt = (key: string): number => {
    const v = parsed.stream?.[key];
    if (typeof v !== 'number' || !Number.isInteger(v) || v <= 0) {
      throw new Error(`context-bus stream policy: stream.${key} must be a positive integer`);
    }
    return v;
  };
  return {
    maxLines: posInt('max_lines'),
    lockStaleMs: posInt('lock_stale_ms'),
    lockTries: posInt('lock_tries'),
    lockWaitMs: posInt('lock_wait_ms'),
  };
}

let cachedStreamPolicy: ContextBusStreamPolicy | null = null;

export function loadContextBusStreamPolicy(path = contextBusStreamPolicyPath()): ContextBusStreamPolicy {
  if (path === contextBusStreamPolicyPath() && cachedStreamPolicy) return cachedStreamPolicy;
  const policy = parseContextBusStreamPolicy(readFileSync(path, 'utf8'));
  if (path === contextBusStreamPolicyPath()) cachedStreamPolicy = policy;
  return policy;
}

export const BUS_MAX_LINES: number = loadContextBusStreamPolicy().maxLines;

/** Authenticated human provenance attached to a verified ceo-request bus entry (never granted by seat name or bus ID alone). */
export interface BusCrownProvenance {
  readonly verified: boolean;
  readonly actorKind: 'human' | 'agent' | 'system' | 'unknown';
  readonly surface: string;
  readonly channel?: string;
  readonly sessionId?: string;
  readonly bodySha256: string;
  readonly verifiedAt?: string;
}

export interface BusEntry {
  readonly id: string;
  readonly at: string;
  readonly type: BusType | 'rollup';
  readonly from: string;
  readonly body: string;
  readonly refs: readonly string[];
  readonly space?: string;
  readonly source?: string;
  readonly dedupeKey?: string;
  readonly conflictsWith?: string;
  readonly owner?: string;
  readonly due?: string;
  readonly doneWhen?: string;
  /** CROWN-RELAY-VERIFIABLE — cryptographic & surface provenance for verified human ceo-request entries. */
  readonly provenance?: BusCrownProvenance;
}
/** A second surface of an existing CEO line (not a new item). */
export interface BusAlso {
  readonly also: string;
  readonly at: string;
  readonly source: string;
  readonly from: string;
  readonly space?: string;
}
type BusLine = BusEntry | BusAlso;

/** An item as readers see it: the entry plus every other surface it arrived on. */
export interface BusItem extends BusEntry { readonly alsoFrom: readonly string[] }
export interface BusAck { readonly id: string; readonly by: string; readonly at: string; readonly space?: string }

export const safeSpace = (space: string): string =>
  space.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '_') || BUS_DEFAULT_SPACE;

/** Single canonical context-bus storage directory (`<stateRoot>/context-bus`). */
export function contextBusDir(stateRoot: string): string {
  return join(stateRoot, 'context-bus');
}

/** Single canonical append-only context-bus stream (`<stateRoot>/context-bus/stream.jsonl`). */
export function contextBusStreamFile(stateRoot: string): string {
  return join(contextBusDir(stateRoot), 'stream.jsonl');
}

/** Single canonical context-bus ack log (`<stateRoot>/context-bus/acks.jsonl`). */
export function contextBusAckFile(stateRoot: string): string {
  return join(contextBusDir(stateRoot), 'acks.jsonl');
}

export function busDir(stateRoot: string): string { return contextBusDir(stateRoot); }
export function busFile(stateRoot: string, _space = BUS_DEFAULT_SPACE): string { return contextBusStreamFile(stateRoot); }
export function busAckFile(stateRoot: string, _space = BUS_DEFAULT_SPACE): string { return contextBusAckFile(stateRoot); }

/** The normalized-body key of a CEO line (whitespace and case folded) — the same words from two surfaces collide. */
export function ceoDedupeKey(text: string): string {
  return createHash('sha256').update(text.normalize('NFKC').replace(/\s+/gu, ' ').trim().toLowerCase()).digest('hex').slice(0, 20);
}

/** Exact SHA-256 digest of a raw bus entry body for tamper detection. */
export function busBodySha256(body: string): string {
  return createHash('sha256').update(body, 'utf8').digest('hex');
}

const AUTHENTICATED_HUMAN_SURFACES = new Set(['telegram', 'tui', 'web', 'pwa', 'claude-code', 'codex', 'grok', 'elanous']);

/** Bus entry ID format (`b-<base36 ms>-<hex>` or synthetic `b-...` identifiers). */
export const BUS_ID_RE = /^b-[a-z0-9-]+$/i;
export function isBusCrownId(raw: string): boolean {
  return BUS_ID_RE.test(raw.trim());
}

/** Automated / non-human prompt prefixes (ACP PR review, merge judge, harness/subagent wrappers, system prompts). */
const AUTOMATED_PROMPT_RE = /^(<task-notification\b|<system-reminder\b|This session is being continued from a previous conversation|<environment_context\b|You are the FINAL MERGE JUDGE\b|You are an AI assistant accessed via an API\b|You are reviewing (?:an opened PR|PR #|a pull request|this pull request)\b|Review (?:PR #|the following PR|this pull request|an opened PR)\b|\[ACP[- ]?REVIEW\b|\[SUBAGENT\b|\[HARNESS[- ]?CHILD\b|<command-(?:name|message|args)>|<local-command-(?:stdout|stderr|caveat)>|<bash-(?:input|stdout|stderr)>|<user-prompt-submit-hook>|\[Request interrupted by user)/i;

export const AUTOMATED_ORIGINS: ReadonlySet<string> = new Set(['harness', 'acp', 'subagent', 'review', 'automated', 'system', 'cron', 'daemon']);
export const AUTOMATED_CWD_RE = /(?:^|[\\/])(?:review-acp|acp-review|subagents|acp-slots)(?:[\\/]|$)/i;

function stripDirectiveWrappers(text: string): string {
  return text.replace(/<system-reminder\b[^>]*>[\s\S]*?<\/system-reminder>/gi, '')
    .replace(/<pasted_content\b[^>]*>/gi, '').replace(/<\/pasted_content>/gi, '').trim();
}

/** True only when text looks like a direct human prompt (excludes ACP review, harness child, subagent & system wrappers). */
export function isHumanDirectiveText(text: string): boolean {
  const trimmed = text.trim();
  return Boolean(trimmed) && !AUTOMATED_PROMPT_RE.test(trimmed);
}

/** Classify why a raw directive row or text is non-human / automated pollution; null means clean. */
export function classifyPollutedDirective(row: {
  readonly text: string;
  readonly cwd?: string | null;
  readonly source_file?: string | null;
  readonly origin?: string | null;
  readonly isSubagent?: boolean;
  readonly agentId?: string | null;
  readonly parentSessionId?: string | null;
}): string | null {
  const text = stripDirectiveWrappers(row.text ?? '');
  if (!text) return 'empty-text';
  if (/^You are reviewing (?:an opened PR|PR #|a pull request|this pull request)\b|^Review (?:PR #|the following PR|this pull request|an opened PR)\b|^\[ACP[- ]?REVIEW\b/i.test(text)) {
    return 'acp-review-prompt';
  }
  if (/^\[SUBAGENT\b/i.test(text) || row.isSubagent || row.agentId || row.parentSessionId) {
    return 'subagent-prompt';
  }
  if (/^\[HARNESS[- ]?CHILD\b/i.test(text)) {
    return 'harness-child-prompt';
  }
  if (row.origin && AUTOMATED_ORIGINS.has(row.origin.trim().toLowerCase())) {
    return `automated-origin:${row.origin.trim().toLowerCase()}`;
  }
  if (row.cwd && AUTOMATED_CWD_RE.test(row.cwd)) {
    return 'automated-session-cwd';
  }
  if (row.source_file && AUTOMATED_CWD_RE.test(row.source_file)) {
    return 'automated-source-path';
  }
  if (!isHumanDirectiveText(text)) {
    return 'automated-system-prompt';
  }
  return null;
}

export type BusCrownVerifyResult =
  | { readonly ok: true; readonly entry: BusItem; readonly bodySha256: string; readonly surface: string; readonly channel: string }
  | { readonly ok: false; readonly code: 'not-ceo-request' | 'unverified-provenance' | 'unauthenticated-surface' | 'tampered'; readonly reason: string };

/**
 * CROWN-RELAY-VERIFIABLE: verify that a bus entry carries authenticated, untampered human crown provenance.
 * A bus ID or seat name (`from: OP` / `CLAUDE-OP`) alone NEVER grants human crown authority.
 */
export function verifyBusCrownProvenance(entry: BusItem): BusCrownVerifyResult {
  if (entry.type !== 'ceo-request') {
    return { ok: false, code: 'not-ceo-request', reason: `bus entry ${entry.id} has type «${entry.type}», not ceo-request` };
  }
  const prov = entry.provenance;
  if (!prov || prov.verified !== true || prov.actorKind !== 'human') {
    return { ok: false, code: 'unverified-provenance', reason: `bus entry ${entry.id} lacks verified human provenance (bus ID or seat name alone is not human authority)` };
  }
  const surface = (prov.surface || entry.source || '').trim().toLowerCase();
  if (!surface || !AUTHENTICATED_HUMAN_SURFACES.has(surface)) {
    return { ok: false, code: 'unauthenticated-surface', reason: `bus entry ${entry.id} surface «${surface || 'empty'}» is not an authenticated human input surface` };
  }
  const actualSha = busBodySha256(entry.body);
  if (prov.bodySha256 !== actualSha) {
    return { ok: false, code: 'tampered', reason: `bus entry ${entry.id} body digest mismatch (expected ${prov.bodySha256.slice(0, 12)}, got ${actualSha.slice(0, 12)})` };
  }
  return { ok: true, entry, bodySha256: actualSha, surface, channel: prov.channel ?? surface };
}

/** Monotonic ids: `b-<ms base36 padded>-<rand>` sort lexically in time order; a same-ms id still sorts after its parent read. */
export function busId(nowMs: number, after?: string): string {
  let ms = nowMs;
  const prev = after ? parseInt(after.split('-')[1] ?? '', 36) : NaN;
  if (Number.isFinite(prev) && prev >= ms) ms = prev + 1;
  return `b-${ms.toString(36).padStart(10, '0')}-${randomBytes(3).toString('hex')}`;
}

function readLines<T>(file: string): T[] {
  if (!existsSync(file)) return [];
  let text: string;
  try { text = readFileSync(file, 'utf8'); } catch (error) { log('bus.read-failed', { file, error: String(error).slice(0, 160) }); return []; }
  const out: T[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line) as T); } catch { /* a torn line is skipped */ }
  }
  return out;
}

const entrySpace = (entry: { readonly space?: string }): string =>
  entry.space ? safeSpace(entry.space) : BUS_DEFAULT_SPACE;

/**
 * Read items from the unified context-bus stream. When `opts.space` is set, projects only that space as a filter view;
 * when omitted, returns all items across all spaces in log order.
 */
export function readContextBus(stateRoot: string, opts: { readonly space?: string } = {}): BusItem[] {
  const lines = readLines<BusLine>(contextBusStreamFile(stateRoot));
  const filterSpace = opts.space !== undefined ? safeSpace(opts.space) : null;
  const items: BusItem[] = [];
  const byId = new Map<string, { item: BusEntry; also: string[] }>();
  for (const l of lines) {
    if ('also' in l) {
      const t = byId.get(l.also);
      if (t) t.also.push(l.source);
      continue;
    }
    if (typeof l.id !== 'string' || typeof l.body !== 'string') continue;
    if (filterSpace !== null && entrySpace(l) !== filterSpace) continue;
    byId.set(l.id, { item: l, also: [] });
  }
  for (const { item, also } of byId.values()) items.push({ ...item, refs: item.refs ?? [], alsoFrom: also });
  return items;
}

/** OP filter window on top of the unified context-bus stream (zero separate OP storage). */
export function readOpContextWindow(stateRoot: string): BusItem[] {
  return readContextBus(stateRoot, { space: BUS_DEFAULT_SPACE });
}

/** Every item in `space` (default OP) in log order, projected from the unified context-bus stream. */
export function readBus(stateRoot: string, space = BUS_DEFAULT_SPACE): BusItem[] {
  return readContextBus(stateRoot, { space });
}

export function readAcks(stateRoot: string, space = BUS_DEFAULT_SPACE): BusAck[] {
  const target = safeSpace(space);
  return readLines<BusAck>(contextBusAckFile(stateRoot))
    .filter((a) => typeof a.id === 'string' && typeof a.by === 'string' && entrySpace(a) === target);
}

/**
 * Append one JSONL line. A torn last line (no trailing newline — a writer died mid-write) is closed with a newline first,
 * so the new line never glues onto it (the torn fragment is then skipped by readers, the new line parses).
 */
function appendLine(file: string, line: string): void {
  closeTornLine(file);
  appendFileSync(file, `${line}\n`, { mode: 0o600 });
}

/** Under the lock nobody is in the middle of a line, so a last line without its newline is one whose writer died. */
function closeTornLine(file: string): void {
  if (!existsSync(file)) return;
  const fd = openSync(file, 'r');
  try {
    const size = fstatSync(fd).size;
    if (size > 0) {
      const last = Buffer.alloc(1);
      readSync(fd, last, 0, 1, size - 1);
      if (last[0] !== 0x0a) appendFileSync(file, '\n');
    }
  } finally { closeSync(fd); }
}

const pidAlive = (pid: number): boolean => {
  if (!Number.isSafeInteger(pid) || pid < 1) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException)?.code === 'EPERM'; }
};

function breakStaleLock(lock: string, lockStaleMs: number): void {
  let holder: number;
  try { holder = Number(readFileSync(lock, 'utf8').trim()); } catch { return; }
  let old = false;
  try { old = Date.now() - statSync(lock).mtimeMs > lockStaleMs; } catch { return; }
  if (!Number.isSafeInteger(holder) || holder < 1) { if (!old) return; }
  else if (pidAlive(holder) && !old) return;
  const moved = `${lock}.${randomBytes(6).toString('hex')}.stale`;
  try { renameSync(lock, moved); } catch { return; }
  let movedHolder = NaN;
  try { movedHolder = Number(readFileSync(moved, 'utf8').trim()); } catch { /* unreadable: treat as the judged one */ }
  if (Number.isFinite(movedHolder) && movedHolder !== holder) { try { linkSync(moved, lock); } catch { /* another lock exists now */ } }
  try { unlinkSync(moved); } catch { /* gone */ }
}

/** Hold the unified context-bus write lock (O_EXCL file holding the writer pid) for `fn`. */
export function withBusLock<T>(file: string, fn: () => T): T {
  const { lockStaleMs, lockTries, lockWaitMs } = loadContextBusStreamPolicy();
  const lock = `${file}.lock`;
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  for (let i = 0; i < lockTries; i++) {
    let fd: number;
    try { fd = openSync(lock, 'wx', 0o600); }
    catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'EEXIST') throw error;
      breakStaleLock(lock, lockStaleMs);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, lockWaitMs);
      continue;
    }
    try { writeSync(fd, String(process.pid)); } finally { closeSync(fd); }
    try { return fn(); } finally { try { unlinkSync(lock); } catch { /* already gone */ } }
  }
  throw new Error('bus: write lock busy');
}

export interface BusPostInput {
  readonly type: BusType;
  readonly from: string;
  readonly body: string;
  readonly refs?: readonly string[];
  readonly source?: string;
  readonly owner?: string;
  readonly due?: string;
  readonly doneWhen?: string;
  /** CONTEXT-BUS-FEDERATION — an idempotency key for a non-CEO item (a loop agent's notice key): the same key twice in the
   *  space is a `duplicate`, never a second row. Stored as the entry's `dedupeKey`. */
  readonly key?: string;
  /** CROWN-RELAY-VERIFIABLE — authenticated human provenance for ceo-request entries (stamped with exact bodySha256). */
  readonly humanProvenance?: { readonly verified: boolean; readonly actorKind?: 'human' | 'agent' | 'system' | 'unknown'; readonly surface?: string; readonly channel?: string; readonly sessionId?: string };
}

export type BusPostResult =
  | { readonly kind: 'posted'; readonly entry: BusEntry; readonly conflict?: string }
  | { readonly kind: 'also'; readonly id: string; readonly source: string }
  | { readonly kind: 'duplicate'; readonly id: string };

/** Validate a post (closed type set · a commitment names its owner and done-when · a ceo-request names its surface). */
export function busPostError(input: BusPostInput): string | null {
  if (!(BUS_TYPES as readonly string[]).includes(input.type)) return `bus post: unknown --type ${JSON.stringify(input.type)} (${BUS_TYPES.join('|')})`;
  if (!input.body.trim()) return 'bus post: empty body';
  if (input.body.length > 8_000) return 'bus post: body over 8000 chars — put the long text in a file and ref it';
  if (input.type === 'commitment' && (!input.owner || !input.doneWhen)) return 'bus post: a commitment needs --owner and --done-when';
  if (input.type === 'ceo-request' && !input.source) return 'bus post: a ceo-request needs --source <surface> (telegram · tui · web · …)';
  return null;
}

let known: { readonly file: string; readonly index: BusIndex } | null = null;

/**
 * This process's index of the stream (./bus-index.ts): only the lines added since the last call are read. Throws when they
 * cannot be read, also on a second try: with an old index a post could repeat a CEO line or take an id before the last one.
 */
function busIndex(stateRoot: string): BusIndex {
  const file = contextBusStreamFile(stateRoot);
  if (known?.file !== file) known = { file, index: new BusIndex(file, contextBusAckFile(stateRoot), entrySpace, FOLDABLE) };
  try { known.index.refresh(); }
  catch (error) {
    log('bus.read-failed', { file, error: String(error).slice(0, 160) });
    known.index.refresh();
  }
  return known.index;
}

/** The first read of a long stream, before the lock so that the others do not wait for it. The read under the lock decides. */
function warmBusIndex(stateRoot: string): void {
  try { busIndex(stateRoot); } catch { /* logged; read again under the lock */ }
}

/**
 * Append one item into the unified context-bus stream under the lock. Every space writes to the single stream tagged
 * with `space`; dedupe, conflict detection, and rollup stay scoped to that space's filter view.
 */
export function busPost(stateRoot: string, input: BusPostInput, opts: { space?: string; now?: number; maxLines?: number } = {}): BusPostResult {
  const err = busPostError(input);
  if (err) throw new Error(err);
  const space = safeSpace(opts.space ?? BUS_DEFAULT_SPACE);
  const file = contextBusStreamFile(stateRoot);
  const now = opts.now ?? Date.now();
  const maxLines = opts.maxLines ?? loadContextBusStreamPolicy().maxLines;
  warmBusIndex(stateRoot);
  const result = withBusLock(file, (): BusPostResult => {
    closeTornLine(file);
    const index = busIndex(stateRoot);
    const at = new Date(now).toISOString();
    const refs = [...new Set((input.refs ?? []).map((r) => r.trim()).filter(Boolean))];
    let dedupeKey: string | undefined;
    if (input.type === 'ceo-request') {
      dedupeKey = ceoDedupeKey(input.body);
      const first = index.byKey(space, dedupeKey);
      if (first?.type === 'ceo-request') {
        const source = input.source ?? 'unknown';
        if (first.sources.includes(source)) return { kind: 'duplicate', id: first.id };
        appendLine(file, JSON.stringify({ also: first.id, at, source, from: input.from, space } satisfies BusAlso));
        return { kind: 'also', id: first.id, source };
      }
    }
    if (input.type !== 'ceo-request' && input.key?.trim()) {
      dedupeKey = `k:${input.key.trim().slice(0, 200)}`;
      const same = index.byKey(space, dedupeKey);
      if (same) return { kind: 'duplicate', id: same.id };
    }
    const conflictsWith = input.type === 'decision' ? index.conflictOf(space, refs, input.body) : undefined;
    const provenance: BusCrownProvenance | undefined = input.humanProvenance
      ? {
        verified: input.humanProvenance.verified === true,
        actorKind: input.humanProvenance.actorKind ?? (input.humanProvenance.verified ? 'human' : 'unknown'),
        surface: (input.humanProvenance.surface ?? input.source ?? '').trim(),
        ...(input.humanProvenance.channel ? { channel: input.humanProvenance.channel } : {}),
        ...(input.humanProvenance.sessionId ? { sessionId: input.humanProvenance.sessionId } : {}),
        bodySha256: busBodySha256(input.body),
        verifiedAt: at,
      }
      : undefined;
    const entry: BusEntry = {
      id: busId(now, index.lastId), at, type: input.type, from: input.from.trim().toUpperCase(), body: input.body, refs, space,
      ...(input.source ? { source: input.source } : {}), ...(dedupeKey ? { dedupeKey } : {}), ...(conflictsWith ? { conflictsWith } : {}),
      ...(input.owner ? { owner: input.owner } : {}), ...(input.due ? { due: input.due } : {}), ...(input.doneWhen ? { doneWhen: input.doneWhen } : {}),
      ...(provenance ? { provenance } : {}),
    };
    const undoCard = saveBusDecision(stateRoot, space, entry);
    try { appendLine(file, JSON.stringify(entry)); }
    catch (error) {
      try { undoCard?.(); } catch (undoError) { log('bus.decision-card-undo-failed', { space, id: entry.id, error: String(undoError).slice(0, 160) }); }
      throw error;
    }
    try {
      const today = new Date(now).toISOString().slice(0, 10);
      if (busIndex(stateRoot).wouldFold(space, maxLines, today, space === BUS_DEFAULT_SPACE ? BUS_READERS : null)) rollupLocked(stateRoot, space, maxLines, now);
    }
    catch (error) { log('bus.rollup-failed', { space, error: String(error).slice(0, 160) }); }
    return { kind: 'posted', entry, ...(conflictsWith ? { conflict: conflictsWith } : {}) };
  });
  log('bus.post', { space, type: input.type, from: input.from, result: result.kind });
  return result;
}

/**
 * Past `maxLines` raw lines in `space`, fold status/opinion rows of `space` older than today into one rollup row per
 * day. Rows belonging to other spaces, pinned types, handoffs, consults, today's rows and «also» rows stay untouched.
 */
function rollupLocked(stateRoot: string, space: string, maxLines: number, nowMs: number): number {
  const targetSpace = safeSpace(space);
  const file = contextBusStreamFile(stateRoot);
  const raw = readFileSync(file, 'utf8').split('\n').filter((l) => l.trim());
  const parsedRows: Array<{ line: string; parsed: BusLine }> = [];
  let spaceLineCount = 0;
  for (const line of raw) {
    let parsed: BusLine;
    try { parsed = JSON.parse(line) as BusLine; } catch { continue; }
    parsedRows.push({ line, parsed });
    if (entrySpace(parsed) === targetSpace) spaceLineCount++;
  }
  if (spaceLineCount <= maxLines) return 0;
  const today = new Date(nowMs).toISOString().slice(0, 10);
  const acks = readAcks(stateRoot, targetSpace);
  const readers = targetSpace === BUS_DEFAULT_SPACE ? BUS_READERS : [...new Set(acks.map((a) => a.by))];
  if (readers.length === 0) return 0;
  const cursors = readers.map((seat) => ackCursor(acks, seat));
  if (cursors.some((c) => c === null)) return 0;
  const floor = cursors.reduce((a, b) => (a! < b! ? a : b))!;
  const days = new Map<string, BusEntry[]>();
  const keep: string[] = [];
  for (const { line, parsed } of parsedRows) {
    if (!('also' in parsed) && entrySpace(parsed) === targetSpace && FOLDABLE.has(parsed.type) && parsed.at.slice(0, 10) < today && parsed.id <= floor) {
      const day = parsed.at.slice(0, 10);
      (days.get(day) ?? days.set(day, []).get(day)!).push(parsed);
      continue;
    }
    keep.push(line);
  }
  if (days.size === 0) return 0;
  const rollups = [...days.entries()].map(([day, rows]) => JSON.stringify({
    id: `${rows[0]!.id}-r`, at: `${day}T23:59:59.999Z`, type: 'rollup', from: 'BUS', space: targetSpace,
    refs: [...new Set(rows.flatMap((r) => r.refs))].slice(0, 20),
    body: `${rows.length} status/opinion rows on ${day}: ${rows.map((r) => `${r.from}: ${r.body.replace(/\s+/gu, ' ').slice(0, 60)}`).join(' | ').slice(0, 1500)}`,
  } satisfies BusEntry));
  const all = [...keep, ...rollups].map((l) => ({ l, id: (JSON.parse(l) as { id?: string; also?: string }).id ?? (JSON.parse(l) as { also?: string }).also ?? '' }));
  const ordered = all.map((x, i) => ({ ...x, i })).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : a.i - b.i)).map((x) => x.l);
  const tmp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  writeFileSync(tmp, `${ordered.join('\n')}\n`, { mode: 0o600, flag: 'wx' });
  renameSync(tmp, file);
  const folded = [...days.values()].reduce((n, r) => n + r.length, 0);
  log('bus.rollup', { space: targetSpace, folded, days: days.size });
  return folded;
}

/** Record that `by` has seen everything up to and including `id` in `space` (the cursor) — append-only. */
export function busAck(stateRoot: string, id: string, by: string, opts: { space?: string; now?: number } = {}): BusAck {
  const space = safeSpace(opts.space ?? BUS_DEFAULT_SPACE);
  const ack: BusAck = { id, by: by.trim().toUpperCase(), at: new Date(opts.now ?? Date.now()).toISOString(), space };
  warmBusIndex(stateRoot);
  withBusLock(contextBusStreamFile(stateRoot), () => {
    closeTornLine(contextBusStreamFile(stateRoot));
    if (!busIndex(stateRoot).has(space, id)) throw new Error(`bus ack: no item ${id}`);
    appendLine(contextBusAckFile(stateRoot), JSON.stringify(ack));
  });
  log('bus.ack', { space, by: ack.by });
  return ack;
}

/** The highest id `seat` acked (its cursor), or null. */
export function ackCursor(acks: readonly BusAck[], seat: string): string | null {
  const s = seat.trim().toUpperCase();
  let best: string | null = null;
  for (const a of acks) if (a.by === s && (best === null || a.id > best)) best = a.id;
  return best;
}

/** Items after `id` (exclusive) in log order; `id` null = everything. */
export function busSince(items: readonly BusItem[], id: string | null): BusItem[] {
  return id === null ? [...items] : items.filter((i) => i.id > id);
}

/** Catch-up after a restart: the items after `seat`'s own last ack in `space`. */
export function catchUp(stateRoot: string, seat: string, space = BUS_DEFAULT_SPACE): BusItem[] {
  return busSince(readContextBus(stateRoot, { space }), ackCursor(readAcks(stateRoot, space), seat));
}

export interface DigestOptions {
  readonly forSeat: string;
  readonly other?: string;
  readonly maxChars?: number;
  readonly sinceId?: string | null;
  readonly policy?: BusQosPolicy;
  readonly policyPath?: string;
  readonly overrideMask?: Partial<BusQosMaskPolicy>;
  readonly strictPolicy?: boolean;
}

const oneLine = (s: string, n: number): string => { const f = s.replace(/\s+/gu, ' ').trim(); return f.length <= n ? f : `${f.slice(0, n - 1)}…`; };

/**
 * The compact digest a turn envelope carries: items in `space`'s filter view after `forSeat`'s cursor (or `sinceId`),
 * ordered by YAML QoS lanes (interrupt -> high -> medium -> low, newest first within each band).
 */
export function busDigest(stateRoot: string, opts: DigestOptions, space = BUS_DEFAULT_SPACE): string {
  const policy = opts.policy ?? (opts.strictPolicy
    ? loadBusQosPolicy(opts.policyPath)
    : (() => {
      const loaded = tryLoadBusQosPolicy(opts.policyPath);
      return loaded.ok ? loaded.policy : null;
    })());
  if (!policy) return '';
  const items = readContextBus(stateRoot, { space });
  const acks = readAcks(stateRoot, space);
  const since = opts.sinceId !== undefined ? opts.sinceId : ackCursor(acks, opts.forSeat);
  const fresh = busSince(items, since);
  if (fresh.length === 0) return '';
  const other = (opts.other ?? (opts.forSeat.toUpperCase() === 'OP' ? 'CLAUDE-OP' : 'OP')).toUpperCase();
  const otherCursor = ackCursor(acks, other);
  const plan = planQosDigest(fresh, policy, {
    ...(opts.overrideMask ? { overrideMask: opts.overrideMask } : {}),
  });
  const max = opts.maxChars ?? 2000;
  const head = `<op_context_bus space="${safeSpace(space)}" new="${fresh.length}">`;
  const lines: string[] = [head];
  let used = head.length;
  let shown = 0;
  for (const { item: i, count } of plan.entries) {
    const seen = otherCursor !== null && i.id <= otherCursor ? '✓' : '·';
    const mark = i.conflictsWith ? ` ⚠ conflicts ${i.conflictsWith}` : '';
    const where = i.source ? `@${i.source}${i.alsoFrom.length ? `+${i.alsoFrom.join('+')}` : ''}` : '';
    const extra = i.type === 'commitment' ? ` (owner ${i.owner ?? '?'}${i.due ? ` · due ${i.due}` : ''} · done when ${oneLine(i.doneWhen ?? '?', 60)})` : '';
    const refs = i.refs.length ? ` [${i.refs.slice(0, 4).join(' ')}]` : '';
    const repeat = count > 1 ? ` (×${count})` : '';
    let line = `${seen} ${i.id} ${i.type} ${i.from}${where}${mark}: ${oneLine(i.body, i.type === 'ceo-request' ? 400 : 160)}${extra}${refs}${repeat}`;
    const room = max - 40 - used - 1;
    if (line.length > room) {
      if (i.type !== 'ceo-request' || room < 60) break;
      line = `${line.slice(0, room - 1)}…`;
    }
    lines.push(line);
    used += line.length + 1;
    shown++;
  }
  const totalOverflow = (plan.entries.length - shown) + plan.overflowCount;
  if (plan.maskedCount > 0) lines.push(`… masked ${plan.maskedCount}`);
  if (totalOverflow > 0) lines.push(`… ${totalOverflow} more (eln bus since ${since ?? '-'})`);
  lines.push('</op_context_bus>');
  return lines.join('\n');
}

/**
 * The capture hook a CEO surface calls with the CEO's own words (Telegram · TUI · web chat).
 */
export function captureCeoLine(surface: string, text: string): BusPostInput | null {
  const body = text.trim();
  if (!body) return null;
  return { type: 'ceo-request', from: 'CEO', body, source: surface.trim().toLowerCase() || 'unknown' };
}

/** The items in some whole lines, with every other surface named in the same lines. */
function parseTail(text: string): { space: string; item: BusItem }[] {
  const byId = new Map<string, { space: string; item: BusEntry; also: string[] }>();
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let l: BusLine;
    try { l = JSON.parse(line) as BusLine; } catch { continue; } // a torn line is skipped
    if (!l || typeof l !== 'object') continue;
    if ('also' in l) { byId.get(l.also)?.also.push(l.source); continue; }
    if (typeof l.id === 'string' && typeof l.body === 'string') byId.set(l.id, { space: entrySpace(l), item: l, also: [] });
  }
  return [...byId.values()].map(({ space, item, also }) => ({ space, item: { ...item, refs: item.refs ?? [], alsoFrom: also } }));
}

const tails = new Map<string, StreamTail<BusItem>>();

/**
 * Event-driven reader: call `onItems` with the new items in `space`'s filter view each time the unified context-bus
 * stream changes. Returns a stop function. No polling loop. All watchers of this process share one reader (./tail.ts).
 */
export function watchBus(stateRoot: string, onItems: (items: BusItem[]) => void, opts: { space?: string; fromId?: string | null } = {}): () => void {
  const file = contextBusStreamFile(stateRoot);
  let tail = tails.get(file);
  if (!tail) { tail = new StreamTail<BusItem>(file, parseTail, () => { tails.delete(file); }, { log }); tails.set(file, tail); }
  return tail.subscribe(safeSpace(opts.space ?? BUS_DEFAULT_SPACE), onItems, opts.fromId);
}

function log(event: string, data: Record<string, unknown>): void {
  try { (require('../debug/log.js') as typeof import('../debug/log.js')).debug.log('bus', event, data); } catch { /* fail-open */ }
}
