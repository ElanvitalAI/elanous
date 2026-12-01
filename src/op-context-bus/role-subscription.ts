// BUS-ROLE-SUBSCRIPTION (0.4.2 P1):
// Role-based bus event subscription (keyed by `graphs/policies/seat-roles.yaml`, the same role key as memory/seat-area),
// strict YAML digest size capping (`graphs/policies/context-bus.yaml`), and overdue-commitment (`doneWhen` + `due`)
// supervision by the audit loop producing exactly 1 idempotent owner card per overdue promise.
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { readBus, withBusLock, type BusItem } from './bus.js';
import { contextBusPolicyPath, dispositions, loadBusDigestPolicy, type BusDigestPolicy } from './seat-turn.js';

export interface RoleBusSubscriptionRule {
  readonly seatKey: string;
  readonly topics: readonly string[];
  readonly types: readonly string[];
  readonly areaCells: readonly string[];
  readonly areaPaths: readonly string[];
}

export interface BusRoleSubscriptionPolicy {
  readonly fallback: RoleBusSubscriptionRule;
  readonly seats: readonly RoleBusSubscriptionRule[];
}

export interface BusRoleDeliveryResult {
  readonly ok: boolean;
  readonly seat: string;
  readonly received: readonly BusItem[];
  readonly filteredOut: readonly BusItem[];
  readonly digestText: string;
  readonly digestChars: number;
  readonly maxChars: number;
  readonly truncated: boolean;
  readonly error?: string;
}

export interface OverdueCommitmentCard {
  readonly commitmentId: string;
  readonly owner: string;
  readonly due: string;
  readonly doneWhen: string;
  readonly body: string;
  readonly space: string;
  readonly detectedAt: string;
  readonly detectedBy: string;
}

export interface OverdueAuditResult {
  readonly ok: boolean;
  readonly overdueCount: number;
  readonly createdCards: readonly OverdueCommitmentCard[];
  readonly existingCards: readonly OverdueCommitmentCard[];
  readonly totalCardsOnDisk: number;
  readonly writeFailures: ReadonlyArray<{ readonly commitmentId: string; readonly owner: string; readonly error: string }>;
}

const DEFAULT_REPO = resolve(import.meta.dir, '../..');
const up = (s: string): string => s.trim().toUpperCase();
const low = (s: string): string => s.trim().toLowerCase();

export function defaultSeatRolesPolicyPath(repoRoot = DEFAULT_REPO): string {
  return join(repoRoot, 'graphs', 'policies', 'seat-roles.yaml');
}

function globMatch(pattern: string, value: string): boolean {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '.*').replace(/\*/g, '[^/]*');
  return new RegExp(`^${escaped}$`, 'i').test(value);
}

function parseRule(seatKey: string, raw: Record<string, unknown>): RoleBusSubscriptionRule {
  const sub = (raw.bus_subscriptions ?? {}) as { topics?: unknown; types?: unknown };
  const areas = (raw.areas ?? {}) as { cells?: unknown; paths?: unknown };
  const toList = (v: unknown): string[] =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map((x) => x.trim()) : [];
  return {
    seatKey,
    topics: toList(sub.topics),
    types: toList(sub.types),
    areaCells: toList(areas.cells),
    areaPaths: toList(areas.paths),
  };
}

/**
 * Load role-based bus subscriptions from `graphs/policies/seat-roles.yaml`.
 * Fails closed (throws) when the file cannot be read or parsed so callers observe configuration errors explicitly.
 */
export function loadBusRoleSubscriptions(path = defaultSeatRolesPolicyPath()): BusRoleSubscriptionPolicy {
  const raw = parseYaml(readFileSync(path, 'utf8')) as {
    version?: number;
    default?: Record<string, unknown>;
    seats?: Record<string, Record<string, unknown>>;
  };
  if (!raw || raw.version !== 1 || !raw.seats || typeof raw.seats !== 'object') {
    throw new Error(`seat-roles subscription policy invalid at ${path}`);
  }
  const fallback = parseRule('default', raw.default ?? {});
  const seats = Object.entries(raw.seats).map(([key, val]) => parseRule(key, val ?? {}));
  return { fallback, seats };
}

/** Resolve the subscription rule for `seat` (exact match -> longest glob -> default). */
export function resolveBusRoleSubscription(seat: string, policy: BusRoleSubscriptionPolicy): RoleBusSubscriptionRule {
  const target = up(seat);
  const exact = policy.seats.find((s) => up(s.seatKey) === target);
  if (exact) return exact;
  const globs = policy.seats
    .filter((s) => s.seatKey.includes('*') && globMatch(s.seatKey, target))
    .sort((a, b) => b.seatKey.length - a.seatKey.length);
  return globs[0] ?? policy.fallback;
}

/** Determine whether a bus item matches a subscriber's role subscription. */
export function itemMatchesRoleSubscription(item: BusItem, seat: string, rule: RoleBusSubscriptionRule): boolean {
  const targetSeat = up(seat);
  // Wildcard subscriber (e.g. OP) receives all items.
  if (rule.topics.includes('*') && (rule.types.length === 0 || rule.types.includes('*'))) return true;

  // Type gate (when types are declared and not '*').
  if (rule.types.length > 0 && !rule.types.includes('*') && !rule.types.map(low).includes(low(item.type))) {
    return false;
  }

  const refs = item.refs.map((r) => r.trim());
  const topicRefs = refs.filter((r) => /^topic:/i.test(r)).map((r) => low(r.slice('topic:'.length)));
  const cellRefs = refs.filter((r) => /^cell:/i.test(r)).map((r) => r.slice('cell:'.length).trim());
  const pathRefs = refs.filter((r) => /^path:/i.test(r)).map((r) => r.slice('path:'.length).trim());

  const hasScopedRule = rule.topics.length > 0 || rule.areaCells.length > 0 || rule.areaPaths.length > 0;
  if (hasScopedRule) {
    // Scoped role (e.g. MK = docs/website/release-notes/marketing): every declared topic/cell/path ref must match scope.
    let matchedAny = false;
    if (topicRefs.length > 0) {
      const allowedTopics = new Set(rule.topics.map(low));
      if (topicRefs.every((t) => allowedTopics.has(t))) matchedAny = true;
      else return false;
    }
    if (cellRefs.length > 0) {
      if (rule.areaCells.length > 0 && cellRefs.every((c) => rule.areaCells.some((g) => globMatch(g, c)))) matchedAny = true;
      else return false;
    }
    if (pathRefs.length > 0) {
      if (rule.areaPaths.length > 0 && pathRefs.every((p) => rule.areaPaths.some((g) => globMatch(g, p)))) matchedAny = true;
      else return false;
    }
    if (matchedAny) return true;
    // If no topic/cell/path refs were present, fall back to explicit owner/seat addressing.
    return (item.owner !== undefined && up(item.owner) === targetSeat) || refs.some((r) => up(r) === `SEAT:${targetSeat}`);
  }

  // General role without topic/area scope receives items explicitly addressed to it.
  return (item.owner !== undefined && up(item.owner) === targetSeat) || refs.some((r) => up(r) === `SEAT:${targetSeat}`);
}

/** Format a role-filtered bus digest strictly capped by `graphs/policies/context-bus.yaml`. */
export function buildRoleBusDigest(input: {
  readonly seat: string;
  readonly items: readonly BusItem[];
  readonly isOwnSpace?: boolean;
  readonly seatRolesPath?: string;
  readonly contextBusPath?: string;
  readonly digestPolicy?: BusDigestPolicy;
}): BusRoleDeliveryResult {
  const seat = up(input.seat);
  let rolePolicy: BusRoleSubscriptionPolicy;
  try {
    rolePolicy = loadBusRoleSubscriptions(input.seatRolesPath);
  } catch (error) {
    return {
      ok: false,
      seat,
      received: [],
      filteredOut: [...input.items],
      digestText: '',
      digestChars: 0,
      maxChars: 0,
      truncated: false,
      error: `role subscription config read failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }

  let digestPolicy: BusDigestPolicy;
  try {
    digestPolicy = input.digestPolicy ?? loadBusDigestPolicy(input.contextBusPath ?? contextBusPolicyPath());
  } catch (error) {
    return {
      ok: false,
      seat,
      received: [],
      filteredOut: [...input.items],
      digestText: '',
      digestChars: 0,
      maxChars: 0,
      truncated: false,
      error: `context-bus digest policy read failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }

  const maxChars = input.isOwnSpace ? digestPolicy.ownMaxChars : digestPolicy.otherMaxChars;
  const rule = resolveBusRoleSubscription(seat, rolePolicy);

  const received: BusItem[] = [];
  const filteredOut: BusItem[] = [];
  for (const item of input.items) {
    if (itemMatchesRoleSubscription(item, seat, rule)) received.push(item);
    else filteredOut.push(item);
  }

  if (received.length === 0) {
    return {
      ok: true,
      seat,
      received: [],
      filteredOut,
      digestText: '',
      digestChars: 0,
      maxChars,
      truncated: false,
    };
  }

  const header = `<bus_role_digest seat="${seat}">\n`;
  const footer = '\n</bus_role_digest>';
  const lines: string[] = [];
  let truncated = false;
  let omitted = 0;

  for (let i = 0; i < received.length; i++) {
    const it = received[i]!;
    const rawLine = `- [${it.type}] ${it.id} (${it.from}): ${it.body.replace(/\s+/gu, ' ').trim()}`;
    const remaining = received.length - i;
    const omitSuffix = remaining > 1 ? `\n… (+${remaining} omitted)` : '\n… (+1 omitted)';
    const candidate = `${header}${[...lines, rawLine].join('\n')}${footer}`;
    const budgetWithOmit = `${header}${[...lines, rawLine].join('\n')}${omitSuffix}${footer}`;
    const isLast = i === received.length - 1;

    if ((isLast && candidate.length <= maxChars) || (!isLast && budgetWithOmit.length <= maxChars)) {
      lines.push(rawLine);
    } else {
      // Fit a clipped single line if nothing fit yet, otherwise mark remaining omitted.
      if (lines.length === 0) {
        const room = Math.max(0, maxChars - header.length - footer.length - omitSuffix.length);
        if (room > 4) lines.push(`${rawLine.slice(0, room - 1)}…`);
      }
      omitted = received.length - lines.length;
      truncated = true;
      break;
    }
  }

  const bodyLines = omitted > 0 ? [...lines, `… (+${omitted} omitted)`] : lines;
  let digestText = `${header}${bodyLines.join('\n')}${footer}`;
  if (digestText.length > maxChars) {
    digestText = digestText.slice(0, maxChars);
    truncated = true;
  }

  return {
    ok: true,
    seat,
    received,
    filteredOut,
    digestText,
    digestChars: digestText.length,
    maxChars,
    truncated,
  };
}

export function overdueCardsDir(stateRoot: string): string {
  return join(stateRoot, 'bus-audit', 'owner-cards');
}

export function overdueAuditLedgerPath(stateRoot: string): string {
  return join(stateRoot, 'bus-audit', 'audit-ledger.jsonl');
}

export function listOverdueCommitmentCards(stateRoot: string): OverdueCommitmentCard[] {
  const dir = overdueCardsDir(stateRoot);
  if (!existsSync(dir)) return [];
  const out: OverdueCommitmentCard[] = [];
  for (const file of readdirSync(dir).sort()) {
    if (!file.endsWith('.json')) continue;
    try {
      out.push(JSON.parse(readFileSync(join(dir, file), 'utf8')) as OverdueCommitmentCard);
    } catch {
      /* skip corrupt card in listing */
    }
  }
  return out;
}

/**
 * Audit loop overdue-promise monitor:
 * Scans `commitment` items in `space` whose `due` timestamp has passed (`Date.parse(due) < nowMs`) and are not yet
 * dispositioned as `handled`, creating exactly ONE idempotent owner card per overdue commitment under `withBusLock`.
 * - Concurrent detections serialize under the lock -> 1 card.
 * - Audit loop restart reads persisted cards on disk -> 1 card (0 duplicates).
 * - Owner card write failure is caught, logged to `audit-ledger.jsonl`, and returned in `writeFailures` (never counted).
 */
export function auditOverdueCommitments(input: {
  readonly stateRoot: string;
  readonly space: string;
  readonly nowMs: number;
  readonly auditor?: string;
  readonly writeCard?: (cardPath: string, card: OverdueCommitmentCard) => void;
}): OverdueAuditResult {
  const auditor = (input.auditor ?? 'AUDIT-LOOP').trim().toUpperCase();
  const cardsDir = overdueCardsDir(input.stateRoot);
  const ledgerFile = overdueAuditLedgerPath(input.stateRoot);
  const lockTarget = join(input.stateRoot, 'bus-audit', 'overdue-commitments');
  mkdirSync(dirname(ledgerFile), { recursive: true });

  const logAudit = (row: Record<string, unknown>): void => {
    try {
      appendFileSync(ledgerFile, `${JSON.stringify({ at: new Date(input.nowMs).toISOString(), auditor, ...row })}\n`, 'utf8');
    } catch {
      /* audit log best-effort when disk itself is read-only */
    }
  };

  return withBusLock(lockTarget, () => {
    const items = readBus(input.stateRoot, input.space);
    const disp = dispositions(items);
    const overdue = items.filter((item) => {
      if (item.type !== 'commitment' || !item.due || !item.owner) return false;
      const dueMs = Date.parse(item.due);
      if (!Number.isFinite(dueMs) || dueMs >= input.nowMs) return false;
      if (disp.get(item.id)?.handled) return false;
      return true;
    });

    const createdCards: OverdueCommitmentCard[] = [];
    const existingCards: OverdueCommitmentCard[] = [];
    const writeFailures: Array<{ commitmentId: string; owner: string; error: string }> = [];

    for (const item of overdue) {
      const safeId = item.id.replace(/[^A-Za-z0-9_.-]/g, '_');
      const cardPath = join(cardsDir, `overdue-${safeId}.json`);
      if (existsSync(cardPath)) {
        try {
          existingCards.push(JSON.parse(readFileSync(cardPath, 'utf8')) as OverdueCommitmentCard);
          continue;
        } catch {
          /* unreadable prior card: attempt clean rewrite below */
        }
      }
      const card: OverdueCommitmentCard = {
        commitmentId: item.id,
        owner: up(item.owner!),
        due: item.due!,
        doneWhen: item.doneWhen ?? '',
        body: item.body,
        space: up(input.space),
        detectedAt: new Date(input.nowMs).toISOString(),
        detectedBy: auditor,
      };
      try {
        if (input.writeCard) {
          input.writeCard(cardPath, card);
        } else {
          mkdirSync(cardsDir, { recursive: true });
          writeFileSync(cardPath, `${JSON.stringify(card, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
        }
        createdCards.push(card);
        logAudit({ kind: 'overdue-card-created', commitmentId: card.commitmentId, owner: card.owner, due: card.due });
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        writeFailures.push({ commitmentId: item.id, owner: up(item.owner!), error: msg });
        logAudit({ kind: 'card-write-failure', commitmentId: item.id, owner: up(item.owner!), error: msg });
      }
    }

    const totalCardsOnDisk = listOverdueCommitmentCards(input.stateRoot).length;
    return {
      ok: writeFailures.length === 0,
      overdueCount: overdue.length,
      createdCards,
      existingCards,
      totalCardsOnDisk,
      writeFailures,
    };
  });
}
