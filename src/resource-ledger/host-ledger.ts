import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { refuseProductionLedgerWriteInTest } from '../harness/ledger-write-guard.js';
import { acquireLockSync } from '../storage/file-lock.js';

export const HOST_LEDGER_OPS = ['add', 'tag', 'untag', 'rm'] as const;
export type HostLedgerOp = typeof HOST_LEDGER_OPS[number];
export type HostLedgerKind = 'host' | 'vm';
export type HostLedgerRowState = 'active' | 'removed';

export interface HostLedgerRow {
  readonly host: string;
  readonly kind: HostLedgerKind;
  readonly state: HostLedgerRowState;
  readonly tags: readonly string[];
  readonly updatedAt: string;
  readonly updatedBy: string;
}

export interface HostLedgerAuditLine {
  readonly seq: number;
  readonly at: string;
  readonly by: string;
  readonly op: HostLedgerOp;
  readonly host: string;
  readonly kind: HostLedgerKind;
  readonly addedTags: readonly string[];
  readonly removedTags: readonly string[];
  readonly beforeTags: readonly string[] | null;
  readonly afterTags: readonly string[];
  readonly state: HostLedgerRowState;
  readonly reason: string;
}

export interface HostLedgerState {
  readonly rows: Readonly<Record<string, HostLedgerRow>>;
  readonly audit: readonly HostLedgerAuditLine[];
}

export interface HostLedgerMutationInput {
  readonly op: HostLedgerOp;
  readonly host: string;
  readonly tags?: readonly string[];
  readonly kind?: HostLedgerKind;
  readonly by?: string;
  readonly reason?: string;
  readonly at?: string;
}

export interface HostLedgerMutationResult {
  readonly state: HostLedgerState;
  readonly row: HostLedgerRow;
  readonly audit: HostLedgerAuditLine;
  readonly line: string;
}

export interface HostLedgerFilter {
  readonly tag?: string;
  readonly includeRemoved?: boolean;
}

const HOST_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,62}$/iu;
const TAG_TOKEN_PATTERN = /^[a-z0-9][a-z0-9._:/=-]{0,127}$/iu;

/** Return a fresh empty in-memory host ledger state. */
export function emptyHostLedgerState(): HostLedgerState {
  return { rows: {}, audit: [] };
}

/** Normalize and validate a host identifier for the host ledger. */
export function normalizeHostId(host: string): string {
  const trimmed = host.trim();
  if (!HOST_NAME_PATTERN.test(trimmed)) {
    throw new Error(`host-ledger: invalid host name «${host}»`);
  }
  return trimmed;
}

/** Normalize, validate, deduplicate, and lexicographically sort tag tokens. */
export function normalizeHostTags(tags: readonly string[] = []): string[] {
  const unique = new Set<string>();
  for (const raw of tags) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (!TAG_TOKEN_PATTERN.test(trimmed)) {
      throw new Error(`host-ledger: invalid tag «${raw}»`);
    }
    unique.add(trimmed);
  }
  return [...unique].sort();
}

/** Format one host ledger audit record into a deterministic single-line summary. */
export function formatHostAuditLine(entry: HostLedgerAuditLine): string {
  const plus = entry.addedTags.join(',') || '-';
  const minus = entry.removedTags.join(',') || '-';
  const tags = entry.afterTags.join(',') || '-';
  const cleanReason = entry.reason.replace(/[\r\n]+/gu, ' ').trim();
  return `[#${entry.seq}] ${entry.at} ${entry.by} ${entry.op} ${entry.host} state=${entry.state} +[${plus}] -[${minus}] tags=[${tags}] reason=${cleanReason}`;
}

function buildNextRow(
  current: HostLedgerRow | undefined,
  host: string,
  input: HostLedgerMutationInput,
  at: string,
  by: string,
): {
  row: HostLedgerRow;
  addedTags: string[];
  removedTags: string[];
  beforeTags: readonly string[] | null;
} {
  const normalizedTags = normalizeHostTags(input.tags);
  if (input.op === 'add') {
    const baseTags = current?.state === 'active' ? current.tags : [];
    const baseSet = new Set(baseTags);
    const afterTags = normalizeHostTags([...baseTags, ...normalizedTags]);
    const addedTags = afterTags.filter((tag) => !baseSet.has(tag));
    return {
      row: {
        host,
        kind: input.kind ?? current?.kind ?? 'host',
        state: 'active',
        tags: afterTags,
        updatedAt: at,
        updatedBy: by,
      },
      addedTags,
      removedTags: [],
      beforeTags: current ? [...current.tags] : null,
    };
  }

  if (!current) {
    throw new Error(`host-ledger: host «${host}» does not exist for ${input.op}`);
  }
  if (input.op === 'rm') {
    if (current.state === 'removed') {
      throw new Error(`host-ledger: host «${host}» is already removed`);
    }
    return {
      row: {
        ...current,
        state: 'removed',
        updatedAt: at,
        updatedBy: by,
      },
      addedTags: [],
      removedTags: [],
      beforeTags: [...current.tags],
    };
  }

  if (current.state !== 'active') {
    throw new Error(`host-ledger: host «${host}» is removed; add it before ${input.op}`);
  }
  if (normalizedTags.length === 0) {
    throw new Error(`host-ledger: ${input.op} requires at least one tag`);
  }

  const beforeSet = new Set(current.tags);
  if (input.op === 'tag') {
    const afterTags = normalizeHostTags([...current.tags, ...normalizedTags]);
    const addedTags = afterTags.filter((tag) => !beforeSet.has(tag));
    return {
      row: {
        ...current,
        tags: afterTags,
        updatedAt: at,
        updatedBy: by,
      },
      addedTags,
      removedTags: [],
      beforeTags: [...current.tags],
    };
  }

  // input.op === 'untag'
  const removeSet = new Set(normalizedTags);
  const removedTags = current.tags.filter((tag) => removeSet.has(tag));
  const afterTags = current.tags.filter((tag) => !removeSet.has(tag));
  return {
    row: {
      ...current,
      tags: afterTags,
      updatedAt: at,
      updatedBy: by,
    },
    addedTags: [],
    removedTags,
    beforeTags: [...current.tags],
  };
}

/** Purely apply one add/tag/untag/rm mutation to the host ledger state and emit one audit line. */
export function applyHostMutation(
  state: HostLedgerState,
  input: HostLedgerMutationInput,
): HostLedgerMutationResult {
  if (!(HOST_LEDGER_OPS as readonly string[]).includes(input.op)) {
    throw new Error(`host-ledger: unsupported op «${String(input.op)}»`);
  }
  const host = normalizeHostId(input.host);
  const at = input.at ?? new Date().toISOString();
  if (!Number.isFinite(Date.parse(at))) {
    throw new Error(`host-ledger: invalid timestamp «${at}»`);
  }
  const by = (input.by ?? 'GUARDIAN').trim() || 'GUARDIAN';
  const reason = (input.reason ?? input.op).replace(/[\r\n]+/gu, ' ').trim() || input.op;

  const current = state.rows[host];
  const { row, addedTags, removedTags, beforeTags } = buildNextRow(current, host, input, at, by);
  const audit: HostLedgerAuditLine = {
    seq: state.audit.length + 1,
    at,
    by,
    op: input.op,
    host: row.host,
    kind: row.kind,
    addedTags,
    removedTags,
    beforeTags,
    afterTags: [...row.tags],
    state: row.state,
    reason,
  };
  const nextState: HostLedgerState = {
    rows: { ...state.rows, [host]: row },
    audit: [...state.audit, audit],
  };
  return {
    state: nextState,
    row,
    audit,
    line: formatHostAuditLine(audit),
  };
}

/** Pure helper: add or reactivate a host row with optional initial tags. */
export function addHostRow(
  state: HostLedgerState,
  input: Omit<HostLedgerMutationInput, 'op'>,
): HostLedgerMutationResult {
  return applyHostMutation(state, { ...input, op: 'add' });
}

/** Pure helper: attach one or more tags to an active host row. */
export function tagHostRow(
  state: HostLedgerState,
  input: Omit<HostLedgerMutationInput, 'op'> & { readonly tags: readonly string[] },
): HostLedgerMutationResult {
  return applyHostMutation(state, { ...input, op: 'tag' });
}

/** Pure helper: detach one or more tags from an active host row. */
export function untagHostRow(
  state: HostLedgerState,
  input: Omit<HostLedgerMutationInput, 'op'> & { readonly tags: readonly string[] },
): HostLedgerMutationResult {
  return applyHostMutation(state, { ...input, op: 'untag' });
}

/** Pure helper: mark a host row removed while preserving its audit history. */
export function rmHostRow(
  state: HostLedgerState,
  input: Omit<HostLedgerMutationInput, 'op'>,
): HostLedgerMutationResult {
  return applyHostMutation(state, { ...input, op: 'rm' });
}

/** Filter host ledger rows by optional tag selector and removal status, sorted by host id. */
export function listHostRows(
  state: HostLedgerState,
  filter: HostLedgerFilter = {},
): HostLedgerRow[] {
  const tag = filter.tag?.trim();
  return Object.values(state.rows)
    .filter((row) => filter.includeRemoved || row.state !== 'removed')
    .filter((row) => !tag || row.tags.includes(tag))
    .sort((a, b) => a.host.localeCompare(b.host));
}

/** Format every audit record in the ledger as formatted one-line strings. */
export function listHostAuditLines(state: HostLedgerState): string[] {
  return state.audit.map((entry) => formatHostAuditLine(entry));
}

/** Resolve the JSONL path of the host ledger inside a state root. */
export function hostLedgerPath(stateRoot = elanousStateRoot()): string {
  return join(stateRoot, 'resource-ledger', 'host-ledger.jsonl');
}

function isAuditRecord(value: unknown): value is HostLedgerAuditLine {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const r = value as Record<string, unknown>;
  return (
    typeof r.seq === 'number' &&
    typeof r.at === 'string' &&
    typeof r.by === 'string' &&
    typeof r.op === 'string' &&
    (HOST_LEDGER_OPS as readonly string[]).includes(r.op) &&
    typeof r.host === 'string' &&
    (r.kind === 'host' || r.kind === 'vm') &&
    Array.isArray(r.addedTags) &&
    Array.isArray(r.removedTags) &&
    (r.beforeTags === null || Array.isArray(r.beforeTags)) &&
    Array.isArray(r.afterTags) &&
    (r.state === 'active' || r.state === 'removed') &&
    typeof r.reason === 'string'
  );
}

/** Fold an ordered list of audit records into the canonical host ledger state. */
export function foldHostLedgerAudit(records: readonly HostLedgerAuditLine[]): HostLedgerState {
  let state = emptyHostLedgerState();
  for (const record of records) {
    if (
      (record.op === 'tag' && record.addedTags.length === 0) ||
      (record.op === 'untag' && record.removedTags.length === 0)
    ) {
      const current = state.rows[record.host];
      if (!current || current.state !== 'active') {
        throw new Error(`host-ledger: cannot replay ${record.op} for inactive/missing host «${record.host}»`);
      }
      const row: HostLedgerRow = {
        ...current,
        tags: [...record.afterTags],
        updatedAt: record.at,
        updatedBy: record.by,
      };
      state = {
        rows: { ...state.rows, [record.host]: row },
        audit: [...state.audit, { ...record, seq: state.audit.length + 1 }],
      };
      continue;
    }
    const result = applyHostMutation(state, {
      op: record.op,
      host: record.host,
      tags: record.op === 'tag' ? record.addedTags : record.op === 'untag' ? record.removedTags : record.afterTags,
      kind: record.kind,
      by: record.by,
      reason: record.reason,
      at: record.at,
    });
    state = result.state;
  }
  return state;
}

/** Parse newline-delimited host ledger audit records into a folded state. */
export function parseHostLedgerJsonl(text: string): HostLedgerState {
  const records: HostLedgerAuditLine[] = [];
  for (const line of text.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parsed = JSON.parse(trimmed) as unknown;
    if (!isAuditRecord(parsed)) {
      throw new Error(`host-ledger: invalid audit line in ledger: ${trimmed}`);
    }
    records.push(parsed);
  }
  return foldHostLedgerAudit(records);
}

/** Read and fold a host ledger JSONL file; returns an empty state when the file does not exist yet. */
export function readHostLedgerState(filePath: string = hostLedgerPath()): HostLedgerState {
  if (!existsSync(filePath)) return emptyHostLedgerState();
  return parseHostLedgerJsonl(readFileSync(filePath, 'utf8'));
}

/** Apply one mutation to the JSONL host ledger under an exclusive lock and append one audit line. */
export function appendHostMutation(
  filePath: string,
  input: HostLedgerMutationInput,
): HostLedgerMutationResult {
  if (refuseProductionLedgerWriteInTest(dirname(filePath), 'host-ledger')) {
    throw new Error('host-ledger: refused test write to production ledger');
  }
  mkdirSync(dirname(filePath), { recursive: true });
  const release = acquireLockSync(`${filePath}.lock`);
  try {
    const current = readHostLedgerState(filePath);
    // Avoid calling no-op/duplicate add tags losing original tags while remaining deterministic on replay.
    const effectiveInput: HostLedgerMutationInput =
      input.op === 'tag'
        ? { ...input, tags: normalizeHostTags(input.tags) }
        : input.op === 'untag'
          ? { ...input, tags: normalizeHostTags(input.tags) }
          : input;
    const result = applyHostMutation(current, effectiveInput);
    appendFileSync(filePath, `${JSON.stringify(result.audit)}\n`, 'utf8');
    return result;
  } finally {
    release();
  }
}
