import { isRecord } from '../../primitives/guards.js';
import { createHash } from 'node:crypto';
import { closeSync, constants, existsSync, fstatSync, ftruncateSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import type { GraphCapabilityProviderDeclaration, GraphCapabilityRegistry } from '../../graph-runner/capabilities.js';
import {
  registerGraphCapabilityContract,
  registerGraphCapabilityProviderDeclaration,
  STORE_EVENTS_CONTRACT,
} from '../../graph-runner/capabilities.js';
import { createDefaultMarketDataRegistry } from '../../graph-runner/capability-providers/market-data/registry.js';
import { createComputerUseCapabilityRegistry } from '../../graph-runner/capability-providers/computer-use.js';
import { withPrivateFileLock } from './private-file-lock.js';
import { openToOthers } from '../../platform/private-mode.js';

export interface MemberEvent {
  readonly type: string;
  readonly memberId: string;
  readonly [key: string]: unknown;
}

export interface MemberEventQuery {
  readonly memberId: string;
  readonly type: string;
  readonly since?: string;
}

interface ClaimClock { readonly now: () => Date; readonly leaseMs: number }

function claimDecisionTime(clock: ClaimClock): { at: string; since: number } {
  const now = clock.now();
  if (!Number.isFinite(now.getTime()) || !Number.isFinite(clock.leaseMs) || clock.leaseMs <= 0) throw new Error('invalid claim clock');
  return { at: now.toISOString(), since: now.getTime() - clock.leaseMs };
}

export interface MemberEventStore {
  append(event: unknown): Promise<void>;
  /** Atomically dedupe by key and reserve capacity under the private journal lock. */
  reserveUniqueEvent?(event: unknown, limit: { type: string; key: string; since: string; max: number }):
    Promise<{ status: 'appended' | 'existing' | 'limited'; event?: MemberEvent }>;
  /** One process may generate an unsettled request during the lease window. */
  claimPendingEvent?(event: unknown, limit: { resultType: string; key: string } & ClaimClock):
    Promise<'claimed' | 'renewed' | 'busy' | 'settled'>;
  /** Append a result only while the caller still owns the newest generation claim. */
  appendClaimedResult?(event: unknown, claim: { claimType: string; key: string; claimId: string } & ClaimClock):
    Promise<{ status: 'appended' | 'existing' | 'stale'; event?: MemberEvent }>;
  scan(request: { type: string }): Promise<readonly MemberEvent[]>;
  query(request: MemberEventQuery): Promise<readonly MemberEvent[]>;
  subscribe(listener: (event: MemberEvent) => void): () => void;
}

const MEMBER_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/;
const EVENT_TYPE = /^[A-Za-z][A-Za-z0-9._:-]{0,127}$/;

function validMemberId(value: unknown): value is string {
  return typeof value === 'string' && MEMBER_ID.test(value);
}

function memberFile(directory: string, memberId: string): string {
  const digest = createHash('sha256').update(memberId).digest('hex');
  return join(directory, `member-${digest}.jsonl`);
}

function ensurePrivateDirectory(directory: string): void {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stat = lstatSync(directory);
  if (!stat.isDirectory() || openToOthers(stat.mode)) throw new Error('member event directory must be a private directory');
}

function parseEvent(value: unknown, memberId: string): MemberEvent {
  if (!isRecord(value) || value.memberId !== memberId || typeof value.type !== 'string' || !EVENT_TYPE.test(value.type)) {
    throw new Error('member event must include its owning memberId and a valid type');
  }
  return value as MemberEvent;
}

/** Write one complete record or restore the prior journal length before surfacing an error. */
export function appendJournalRecord(
  fd: number,
  serialized: Uint8Array,
  write: (fd: number, buffer: Uint8Array, offset: number, length: number) => number =
    (file, buffer, offset, length) => writeSync(file, buffer, offset, length),
): void {
  const originalSize = fstatSync(fd).size;
  let offset = 0;
  try {
    while (offset < serialized.byteLength) {
      const written = write(fd, serialized, offset, serialized.byteLength - offset);
      if (written <= 0) throw new Error('member event journal write made no progress');
      offset += written;
    }
    fsyncSync(fd);
  } catch (error) {
    try {
      ftruncateSync(fd, originalSize);
      fsyncSync(fd);
    } catch { throw new Error('member event journal append failed and rollback failed'); }
    throw error;
  }
}

function readMemberEvents(directory: string, memberId: string): MemberEvent[] {
  const path = memberFile(directory, memberId);
  if (!existsSync(path)) return [];
  const stat = lstatSync(path);
  if (!stat.isFile() || openToOthers(stat.mode)) throw new Error('member event journal must be a private regular file');
  const contents = readFileSync(path, 'utf8');
  if (!contents) return [];
  return contents.split('\n').filter(Boolean).map(line => {
    let value: unknown;
    try { value = JSON.parse(line); }
    catch { throw new Error('member event journal contains invalid JSON'); }
    return parseEvent(value, memberId);
  });
}

/** Append-only per-member JSONL journal; lock files and journals follow ingest-token's private flock ledger rules. */
export function createJsonlMemberEventStore(directory: string): MemberEventStore {
  ensurePrivateDirectory(directory);
  const listeners = new Set<(event: MemberEvent) => void>();

  return {
    async append(value) {
      if (!isRecord(value) || !validMemberId(value.memberId)) throw new Error('memberId is required for event append');
      const event = parseEvent(value, value.memberId);
      ensurePrivateDirectory(directory);
      const path = memberFile(directory, event.memberId);
      const lockPath = `${path}.lock`;
      const serialized = Buffer.from(`${JSON.stringify(event)}\n`, 'utf8');
      withPrivateFileLock(lockPath, () => {
        const flags = constants.O_CREAT | constants.O_APPEND | constants.O_WRONLY | constants.O_NOFOLLOW;
        const fd = openSync(path, flags, 0o600);
        try {
          const stat = fstatSync(fd);
          if (!stat.isFile() || openToOthers(stat.mode)) throw new Error('member event journal must be a private regular file');
          appendJournalRecord(fd, serialized);
        } finally { closeSync(fd); }
      }, 'nexus.member-event-store', true);
      for (const listener of listeners) {
        try { listener(event); } catch { /* one subscriber cannot break journal append */ }
      }
    },

    async reserveUniqueEvent(value, limit) {
      if (!isRecord(value) || !validMemberId(value.memberId)) throw new Error('memberId is required for event append');
      const event = parseEvent(value, value.memberId);
      const since = Date.parse(limit.since);
      if (!EVENT_TYPE.test(limit.type) || event.type !== limit.type
        || !/^[A-Za-z][A-Za-z0-9]*$/.test(limit.key) || typeof event[limit.key] !== 'string'
        || !Number.isFinite(since) || !Number.isSafeInteger(limit.max) || limit.max < 1) {
        throw new Error('invalid member event limit');
      }
      ensurePrivateDirectory(directory);
      const path = memberFile(directory, event.memberId);
      const reservation = withPrivateFileLock(`${path}.lock`, () => {
        const rows = readMemberEvents(directory, event.memberId);
        const existing = rows.find(row => row.type === limit.type && row[limit.key] === event[limit.key]);
        if (existing) return { status: 'existing' as const, event: existing };
        const used = rows.filter(row => row.type === limit.type
          && typeof row.at === 'string' && Number.isFinite(Date.parse(row.at)) && Date.parse(row.at) >= since).length;
        if (used >= limit.max) return { status: 'limited' as const };
        const serialized = Buffer.from(`${JSON.stringify(event)}\n`, 'utf8');
        const fd = openSync(path, constants.O_CREAT | constants.O_APPEND | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
        try {
          const stat = fstatSync(fd);
          if (!stat.isFile() || openToOthers(stat.mode)) throw new Error('member event journal must be a private regular file');
          appendJournalRecord(fd, serialized);
        } finally { closeSync(fd); }
        return { status: 'appended' as const };
      }, 'nexus.member-event-store', true);
      if (reservation.status === 'appended') for (const listener of listeners) {
        try { listener(event); } catch { /* one subscriber cannot break journal append */ }
      }
      return reservation;
    },

    async claimPendingEvent(value, limit) {
      if (!isRecord(value) || !validMemberId(value.memberId)) throw new Error('memberId is required for event claim');
      let event = parseEvent(value, value.memberId);
      if (!EVENT_TYPE.test(limit.resultType) || !/^[A-Za-z][A-Za-z0-9]*$/.test(limit.key)
        || typeof event[limit.key] !== 'string' || typeof event.claimId !== 'string' || !event.claimId
        || typeof event.at !== 'string'
        || !Number.isFinite(Date.parse(event.at)) || typeof limit.now !== 'function') throw new Error('invalid member event claim');
      ensurePrivateDirectory(directory);
      const path = memberFile(directory, event.memberId);
      const claimed = withPrivateFileLock(`${path}.lock`, () => {
        const { at, since } = claimDecisionTime(limit);
        event = { ...event, at };
        const rows = readMemberEvents(directory, event.memberId);
        if (rows.some(row => row.type === limit.resultType && row[limit.key] === event[limit.key])) return 'settled' as const;
        const latest = rows.slice().reverse().find(row => row.type === event.type && row[limit.key] === event[limit.key]);
        if (latest) {
          const latestAt = typeof latest.at === 'string' ? Date.parse(latest.at) : NaN;
          if (!Number.isFinite(latestAt)) return 'busy' as const;
          // An expired owner cannot revive its claim, even before another worker takes over.
          if (latest.claimId === event.claimId ? latestAt <= since : latestAt > since) return 'busy' as const;
        }
        const serialized = Buffer.from(`${JSON.stringify(event)}\n`, 'utf8');
        const fd = openSync(path, constants.O_CREAT | constants.O_APPEND | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
        try {
          const stat = fstatSync(fd);
          if (!stat.isFile() || openToOthers(stat.mode)) throw new Error('member event journal must be a private regular file');
          appendJournalRecord(fd, serialized);
        } finally { closeSync(fd); }
        return latest?.claimId === event.claimId ? 'renewed' as const : 'claimed' as const;
      }, 'nexus.member-event-store', true);
      if (claimed === 'claimed' || claimed === 'renewed') for (const listener of listeners) {
        try { listener(event); } catch { /* one subscriber cannot break journal append */ }
      }
      return claimed;
    },

    async appendClaimedResult(value, claim) {
      if (!isRecord(value) || !validMemberId(value.memberId)) throw new Error('memberId is required for claimed result');
      const event = parseEvent(value, value.memberId);
      if (!EVENT_TYPE.test(claim.claimType) || !/^[A-Za-z][A-Za-z0-9]*$/.test(claim.key)
        || typeof event[claim.key] !== 'string' || !claim.claimId || typeof claim.now !== 'function') throw new Error('invalid claimed result');
      ensurePrivateDirectory(directory);
      const path = memberFile(directory, event.memberId);
      const appended = withPrivateFileLock(`${path}.lock`, () => {
        const { since } = claimDecisionTime(claim);
        const rows = readMemberEvents(directory, event.memberId);
        const existing = rows.find(row => row.type === event.type && row[claim.key] === event[claim.key]);
        if (existing) return { status: 'existing' as const, event: existing };
        const latest = rows.slice().reverse().find(row => row.type === claim.claimType && row[claim.key] === event[claim.key]);
        if (!latest || latest.claimId !== claim.claimId || typeof latest.at !== 'string'
          || !Number.isFinite(Date.parse(latest.at)) || Date.parse(latest.at) <= since) {
          return { status: 'stale' as const };
        }
        const serialized = Buffer.from(`${JSON.stringify(event)}\n`, 'utf8');
        const fd = openSync(path, constants.O_CREAT | constants.O_APPEND | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
        try {
          const stat = fstatSync(fd);
          if (!stat.isFile() || openToOthers(stat.mode)) throw new Error('member event journal must be a private regular file');
          appendJournalRecord(fd, serialized);
        } finally { closeSync(fd); }
        return { status: 'appended' as const };
      }, 'nexus.member-event-store', true);
      if (appended.status === 'appended') for (const listener of listeners) {
        try { listener(event); } catch { /* one subscriber cannot break journal append */ }
      }
      return appended;
    },

    async query(request) {
      if (!validMemberId(request.memberId) || !EVENT_TYPE.test(request.type)) throw new Error('memberId and type are required for event query');
      ensurePrivateDirectory(directory);
      const path = memberFile(directory, request.memberId);
      const events = withPrivateFileLock(`${path}.lock`, () => readMemberEvents(directory, request.memberId), 'nexus.member-event-store', true);
      const since = request.since === undefined ? undefined : Date.parse(request.since);
      if (since !== undefined && (!Number.isFinite(since) || !/^\d{4}-\d{2}-\d{2}T/.test(request.since!))) throw new Error('since must be an ISO timestamp');
      return events.filter(event => event.type === request.type
        && (since === undefined || (typeof event.at === 'string' && Number.isFinite(Date.parse(event.at)) && Date.parse(event.at) >= since)));
    },

    async scan(request) {
      if (!EVENT_TYPE.test(request.type)) throw new Error('type is required for event scan');
      ensurePrivateDirectory(directory);
      const rows: MemberEvent[] = [];
      for (const name of readdirSync(directory)) {
        if (!/^member-[a-f0-9]{64}\.jsonl$/.test(name)) continue;
        const path = join(directory, name);
        if (lstatSync(path).isSymbolicLink()) throw new Error('member event journal must not be a symlink');
        const events = withPrivateFileLock(`${path}.lock`, () => {
          const firstLine = readFileSync(path, 'utf8').split('\n', 1)[0];
          if (!firstLine) return [];
          const first: unknown = JSON.parse(firstLine);
          if (!isRecord(first) || !validMemberId(first.memberId) || memberFile(directory, first.memberId) !== path) {
            throw new Error('member event journal identity mismatch');
          }
          return readMemberEvents(directory, first.memberId);
        }, 'nexus.member-event-store', true);
        rows.push(...events.filter(event => event.type === request.type));
      }
      return rows;
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

export function storeEventsProvider(store: MemberEventStore): GraphCapabilityProviderDeclaration {
  return {
    id: 'nexus-jsonl-event-store',
    provides: ['store.events@1'],
    tier: 'free',
    invoke: async context => {
      if (!isRecord(context.input) || !validMemberId(context.input.memberId)) {
        return { ok: false, outcome: 'failed', error: 'invalid-input' };
      }
      const memberId = context.input.memberId;
      try {
        if (context.input.operation === 'append') {
          if (!isRecord(context.input.event) || context.input.event.memberId !== memberId) {
            return { ok: false, outcome: 'failed', error: 'member-mismatch' };
          }
          await store.append(context.input.event);
          return { ok: true, outcome: 'ok', result: { appended: true } };
        }
        if (context.input.operation === 'query') {
          if (typeof context.input.type !== 'string') return { ok: false, outcome: 'failed', error: 'invalid-input' };
          if (context.input.since !== undefined && typeof context.input.since !== 'string') return { ok: false, outcome: 'failed', error: 'invalid-input' };
          const events = await store.query({
            memberId,
            type: context.input.type,
            ...(typeof context.input.since === 'string' ? { since: context.input.since } : {}),
          });
          return { ok: true, outcome: 'ok', result: { events } };
        }
        return { ok: false, outcome: 'failed', error: 'invalid-operation' };
      } catch {
        return { ok: false, outcome: 'failed', error: 'store-error' };
      }
    },
  };
}

export function createNexusCapabilityRegistry(store: MemberEventStore,
  computerUse?: Parameters<typeof createComputerUseCapabilityRegistry>[0]): GraphCapabilityRegistry {
  let registry = registerGraphCapabilityContract(createDefaultMarketDataRegistry(), STORE_EVENTS_CONTRACT);
  registry = registerGraphCapabilityProviderDeclaration(registry, storeEventsProvider(store));
  // Without a trusted host this provider stops without sending screen input.
  return createComputerUseCapabilityRegistry(computerUse, registry);
}
