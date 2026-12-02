// SIM-BUS-REPLAY (0.4.9 P1) — Third simulation engine (`bus-replay`):
//   1. Records a live or JSONL context-bus time window into a de-identified scene fixture (`recordBusWindowToScene`).
//   2. Projects bus events into bi-temporal directive cards + evaluates seat-area assignment guards (`seatTakesCell`).
//   3. Replays the fixture across all 3 engines (`legacy`, `graph`, `bus-replay`) and verifies byte-identical
//      canonical projection hashes and action ledgers across seeds 1-5.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseSeatRoles, seatTakesCell, type AreaCell, type SeatRolesPolicy } from '../../kit/seat-area/index.js';
import { canonicalJson } from './recorder.js';

export const SIM_THREE_ENGINES = ['legacy', 'graph', 'bus-replay'] as const;
export type SimThreeEngineId = (typeof SIM_THREE_ENGINES)[number];

export type BusReplayGuardMode = 'guarded' | 'pre-guard';

export type BusReplayEventKind =
  | 'directive.set'
  | 'directive.supersede'
  | 'seat.assign_attempt'
  | 'seat.card_applied';

export interface BusReplayEvent {
  readonly seq: number;
  readonly at: string;
  readonly kind: BusReplayEventKind;
  readonly actor: string;
  readonly cardId?: string;
  readonly supersedesCardId?: string;
  readonly targetSeat?: string;
  readonly allowedPaths?: readonly string[];
  readonly allowedCells?: readonly string[];
  readonly cellId?: string;
  readonly cellPaths?: readonly string[];
  readonly fallbackPoolSeat?: string;
  readonly note?: string;
}

export interface BusDirectiveCard {
  readonly cardId: string;
  readonly targetSeat: string;
  readonly allowedPaths: readonly string[];
  readonly allowedCells: readonly string[];
  readonly validFrom: string;
  readonly validTo: string | null;
  readonly supersededBy: string | null;
}

export interface BusReplayActionOutcome {
  readonly seq: number;
  readonly cellId: string;
  readonly requestedSeat: string;
  readonly effectiveSeat: string;
  readonly decision: 'accepted' | 'refused-redirected' | 'misrouted';
  readonly guardCode: 'ok' | 'off-area' | 'no-area' | 'not-pool' | 'unguarded';
  readonly rule: string;
  readonly activeCardIds: readonly string[];
}

export interface BusReplayProjection {
  readonly guardMode: BusReplayGuardMode;
  readonly activeCards: readonly BusDirectiveCard[];
  readonly retiredCards: readonly BusDirectiveCard[];
  readonly actions: readonly BusReplayActionOutcome[];
  readonly misroutedCells: readonly string[];
  readonly refusedAndRedirectedCells: readonly string[];
  readonly acceptedCells: readonly string[];
  readonly canonicalHash: string;
}

export interface BusReplaySceneFixture {
  readonly schema: 'sim-bus-replay/1';
  readonly sceneId: string;
  readonly title: string;
  readonly window: {
    readonly from: string;
    readonly to: string;
  };
  readonly scrubbedCount: number;
  readonly events: readonly BusReplayEvent[];
  readonly expected: {
    readonly preGuardMisroutes: readonly string[];
    readonly guardedMisroutes: readonly string[];
    readonly guardedRedirected: readonly string[];
    readonly guardedAccepted: readonly string[];
  };
}

export interface BusWindowSpec {
  readonly from: string;
  readonly to: string;
}

export interface RecordBusWindowOptions {
  readonly sceneId: string;
  readonly title?: string;
  readonly window: string | BusWindowSpec;
  readonly rawEvents: readonly BusReplayEvent[];
  readonly fallbackPoolSeat?: string;
}

export interface BusReplayEngineResult {
  readonly engine: SimThreeEngineId;
  readonly seed: number;
  readonly guardMode: BusReplayGuardMode;
  readonly verdict: 'green' | 'red';
  readonly projection: BusReplayProjection;
  readonly walkNodes: readonly string[];
}

export interface BusReplayThreeEngineReport {
  readonly sceneId: string;
  readonly seed: number;
  readonly guardMode: BusReplayGuardMode;
  readonly parityOk: boolean;
  readonly allGreen: boolean;
  readonly canonicalHash: string;
  readonly results: readonly BusReplayEngineResult[];
  readonly mismatches: readonly string[];
}

const HOME_PATH_RE = /(?:\/Users\/[A-Za-z0-9._-]+|\/home\/[A-Za-z0-9._-]+)/g;
const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const PHONE_RE = /\b01[016789]-\d{3,4}-\d{4}\b/g;
const SECRET_RE = /\b(?:sk|pk|ghp|gho|xoxb|api)[_-][A-Za-z0-9_-]{8,}\b/gi;
const IPV4_RE = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g;

/** Deterministic pseudonymizing scrubber so identical raw tokens map to the same placeholder within a fixture. */
export function createBusScrubber(): { scrubText(input: string): string; scrubbedCount(): number } {
  const tables: Record<string, Map<string, string>> = {
    home: new Map(),
    email: new Map(),
    phone: new Map(),
    secret: new Map(),
    ip: new Map(),
  };
  let count = 0;

  const replaceWith = (kind: keyof typeof tables, re: RegExp, text: string): string =>
    text.replace(re, (match) => {
      const map = tables[kind]!;
      let token = map.get(match);
      if (!token) {
        token = `<${kind}-${map.size + 1}>`;
        map.set(match, token);
      }
      count += 1;
      return token;
    });

  return {
    scrubText(input: string): string {
      let out = input;
      out = replaceWith('home', HOME_PATH_RE, out);
      out = replaceWith('email', EMAIL_RE, out);
      out = replaceWith('phone', PHONE_RE, out);
      out = replaceWith('secret', SECRET_RE, out);
      out = replaceWith('ip', IPV4_RE, out);
      return out;
    },
    scrubbedCount: () => count,
  };
}

/** Parse `<isoFrom>..<isoTo>` or `<isoFrom>,<isoTo>` window strings into ISO bounds. */
export function parseBusWindowSpec(raw: string | BusWindowSpec): BusWindowSpec {
  if (typeof raw !== 'string') {
    if (!Number.isFinite(Date.parse(raw.from)) || !Number.isFinite(Date.parse(raw.to))) {
      throw new Error(`invalid bus window timestamps: ${raw.from}..${raw.to}`);
    }
    if (Date.parse(raw.from) > Date.parse(raw.to)) {
      throw new Error(`bus window start after end: ${raw.from}..${raw.to}`);
    }
    return raw;
  }
  const trimmed = raw.trim();
  const sep = trimmed.includes('..') ? '..' : ',';
  const parts = trimmed.split(sep).map((p) => p.trim()).filter(Boolean);
  if (parts.length !== 2) {
    throw new Error(`--bus window must be "<from>..<to>" ISO timestamps: ${raw}`);
  }
  return parseBusWindowSpec({ from: parts[0]!, to: parts[1]! });
}

/** Parse a JSONL or JSON-array bus log file into BusReplayEvent rows. */
export function parseBusEventLog(rawText: string): BusReplayEvent[] {
  const trimmed = rawText.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('[')) {
    const parsed = JSON.parse(trimmed) as unknown;
    if (!Array.isArray(parsed)) throw new Error('bus log JSON must be an array');
    return parsed as BusReplayEvent[];
  }
  const rows: BusReplayEvent[] = [];
  for (const line of trimmed.split(/\r?\n/u)) {
    const s = line.trim();
    if (!s) continue;
    rows.push(JSON.parse(s) as BusReplayEvent);
  }
  return rows;
}

/** Record a time-window slice of bus events into a de-identified replayable scene fixture. */
export function recordBusWindowToScene(options: RecordBusWindowOptions): BusReplaySceneFixture {
  const window = parseBusWindowSpec(options.window);
  const fromMs = Date.parse(window.from);
  const toMs = Date.parse(window.to);
  const scrubber = createBusScrubber();

  const inWindow = options.rawEvents
    .filter((ev) => {
      const ts = Date.parse(ev.at);
      return Number.isFinite(ts) && ts >= fromMs && ts <= toMs;
    })
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.seq - b.seq);

  const events: BusReplayEvent[] = inWindow.map((ev, index) => ({
    seq: index + 1,
    at: ev.at,
    kind: ev.kind,
    actor: scrubber.scrubText(ev.actor),
    ...(ev.cardId ? { cardId: ev.cardId } : {}),
    ...(ev.supersedesCardId ? { supersedesCardId: ev.supersedesCardId } : {}),
    ...(ev.targetSeat ? { targetSeat: ev.targetSeat } : {}),
    ...(ev.allowedPaths ? { allowedPaths: ev.allowedPaths.map((p) => scrubber.scrubText(p)) } : {}),
    ...(ev.allowedCells ? { allowedCells: [...ev.allowedCells] } : {}),
    ...(ev.cellId ? { cellId: ev.cellId } : {}),
    ...(ev.cellPaths ? { cellPaths: ev.cellPaths.map((p) => scrubber.scrubText(p)) } : {}),
    ...(ev.fallbackPoolSeat ? { fallbackPoolSeat: ev.fallbackPoolSeat } : options.fallbackPoolSeat ? { fallbackPoolSeat: options.fallbackPoolSeat } : {}),
    ...(ev.note ? { note: scrubber.scrubText(ev.note) } : {}),
  }));

  const preGuard = projectBusEvents(events, 'pre-guard');
  const guarded = projectBusEvents(events, 'guarded');

  return {
    schema: 'sim-bus-replay/1',
    sceneId: options.sceneId,
    title: options.title ?? `Recorded bus window ${window.from}..${window.to}`,
    window,
    scrubbedCount: scrubber.scrubbedCount(),
    events,
    expected: {
      preGuardMisroutes: preGuard.misroutedCells,
      guardedMisroutes: guarded.misroutedCells,
      guardedRedirected: guarded.refusedAndRedirectedCells,
      guardedAccepted: guarded.acceptedCells,
    },
  };
}

function buildSeatPolicyFromCards(activeCards: readonly BusDirectiveCard[]): SeatRolesPolicy {
  const lines: string[] = [
    'version: 1',
    'default:',
    '  kind: hand',
    '  pool: true',
    'seats:',
  ];
  const bySeat = new Map<string, { paths: Set<string>; cells: Set<string> }>();
  for (const card of activeCards) {
    const seat = card.targetSeat.trim().toUpperCase();
    let entry = bySeat.get(seat);
    if (!entry) {
      entry = { paths: new Set(), cells: new Set() };
      bySeat.set(seat, entry);
    }
    for (const p of card.allowedPaths) entry.paths.add(p);
    for (const c of card.allowedCells) entry.cells.add(c);
  }
  for (const [seat, area] of [...bySeat.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    lines.push(`  ${seat}:`);
    lines.push('    kind: coordinator');
    lines.push('    pool: true');
    if (area.paths.size > 0 || area.cells.size > 0) {
      lines.push('    areas:');
      if (area.paths.size > 0) {
        lines.push('      paths:');
        for (const p of [...area.paths].sort()) lines.push(`        - "${p}"`);
      }
      if (area.cells.size > 0) {
        lines.push('      cells:');
        for (const c of [...area.cells].sort()) lines.push(`        - "${c}"`);
      }
    }
  }
  return parseSeatRoles(lines.join('\n'));
}

function evaluateAssignEvent(
  ev: BusReplayEvent,
  activeCards: readonly BusDirectiveCard[],
  guardMode: BusReplayGuardMode,
): BusReplayActionOutcome {
  const requestedSeat = (ev.targetSeat ?? 'HAND-01').trim().toUpperCase();
  const cellId = ev.cellId ?? `CELL-${ev.seq}`;
  const fallbackSeat = (ev.fallbackPoolSeat ?? 'HAND-01').trim().toUpperCase();
  const cell: AreaCell = { id: cellId, paths: ev.cellPaths ?? [] };
  const activeCardIds = activeCards.map((c) => c.cardId).sort();
  const policy = buildSeatPolicyFromCards(activeCards);
  const fit = seatTakesCell(requestedSeat, cell, policy);

  if (guardMode === 'pre-guard') {
    if (fit.ok) {
      return {
        seq: ev.seq,
        cellId,
        requestedSeat,
        effectiveSeat: requestedSeat,
        decision: 'accepted',
        guardCode: 'ok',
        rule: fit.rule,
        activeCardIds,
      };
    }
    return {
      seq: ev.seq,
      cellId,
      requestedSeat,
      effectiveSeat: requestedSeat,
      decision: 'misrouted',
      guardCode: 'unguarded',
      rule: `pre-guard leaked violation: ${fit.reason}`,
      activeCardIds,
    };
  }

  if (fit.ok) {
    return {
      seq: ev.seq,
      cellId,
      requestedSeat,
      effectiveSeat: requestedSeat,
      decision: 'accepted',
      guardCode: 'ok',
      rule: fit.rule,
      activeCardIds,
    };
  }

  return {
    seq: ev.seq,
    cellId,
    requestedSeat,
    effectiveSeat: fallbackSeat,
    decision: 'refused-redirected',
    guardCode: fit.code,
    rule: fit.reason,
    activeCardIds,
  };
}

function finalizeProjection(
  guardMode: BusReplayGuardMode,
  cards: readonly BusDirectiveCard[],
  actions: readonly BusReplayActionOutcome[],
): BusReplayProjection {
  const activeCards = cards.filter((c) => c.validTo === null).sort((a, b) => a.cardId.localeCompare(b.cardId));
  const retiredCards = cards.filter((c) => c.validTo !== null).sort((a, b) => a.cardId.localeCompare(b.cardId));
  const misroutedCells = actions.filter((a) => a.decision === 'misrouted').map((a) => a.cellId);
  const refusedAndRedirectedCells = actions.filter((a) => a.decision === 'refused-redirected').map((a) => a.cellId);
  const acceptedCells = actions.filter((a) => a.decision === 'accepted').map((a) => a.cellId);

  const payload = {
    guardMode,
    activeCards,
    retiredCards,
    actions,
    misroutedCells,
    refusedAndRedirectedCells,
    acceptedCells,
  };
  const canonicalHash = createHash('sha256').update(canonicalJson(payload)).digest('hex');
  return { ...payload, canonicalHash };
}

/** Pure event-sourced fold: projects bus events into active/retired bi-temporal cards + guard actions. */
export function projectBusEvents(
  events: readonly BusReplayEvent[],
  guardMode: BusReplayGuardMode = 'guarded',
): BusReplayProjection {
  const ordered = [...events].sort((a, b) => a.seq - b.seq);
  const cards: BusDirectiveCard[] = [];
  const actions: BusReplayActionOutcome[] = [];

  for (const ev of ordered) {
    if (ev.kind === 'directive.set' && ev.cardId && ev.targetSeat) {
      cards.push({
        cardId: ev.cardId,
        targetSeat: ev.targetSeat.trim().toUpperCase(),
        allowedPaths: [...(ev.allowedPaths ?? [])].sort(),
        allowedCells: [...(ev.allowedCells ?? [])].sort(),
        validFrom: ev.at,
        validTo: null,
        supersededBy: null,
      });
    } else if (ev.kind === 'directive.supersede' && ev.supersedesCardId && ev.cardId && ev.targetSeat) {
      for (let i = 0; i < cards.length; i++) {
        const prev = cards[i]!;
        if (prev.cardId === ev.supersedesCardId && prev.validTo === null) {
          cards[i] = { ...prev, validTo: ev.at, supersededBy: ev.cardId };
        }
      }
      cards.push({
        cardId: ev.cardId,
        targetSeat: ev.targetSeat.trim().toUpperCase(),
        allowedPaths: [...(ev.allowedPaths ?? [])].sort(),
        allowedCells: [...(ev.allowedCells ?? [])].sort(),
        validFrom: ev.at,
        validTo: null,
        supersededBy: null,
      });
    } else if (ev.kind === 'seat.assign_attempt') {
      const liveCards = cards.filter((c) => c.validTo === null);
      actions.push(evaluateAssignEvent(ev, liveCards, guardMode));
    }
  }

  return finalizeProjection(guardMode, cards, actions);
}

/** Run one engine (`legacy` | `graph` | `bus-replay`) over a bus replay scene fixture. */
export function replayBusSceneWithEngine(
  fixture: BusReplaySceneFixture,
  engine: SimThreeEngineId,
  options: { readonly seed?: number; readonly guardMode?: BusReplayGuardMode } = {},
): BusReplayEngineResult {
  const seed = options.seed ?? 1;
  const guardMode = options.guardMode ?? 'guarded';
  const walkNodes: string[] = [];

  let projection: BusReplayProjection;
  if (engine === 'legacy') {
    // Imperative loop matching legacy dispatcher tick order.
    walkNodes.push('legacy:load-window');
    const ordered = [...fixture.events].sort((a, b) => a.seq - b.seq);
    const cards: BusDirectiveCard[] = [];
    const actions: BusReplayActionOutcome[] = [];
    for (const ev of ordered) {
      walkNodes.push(`legacy:${ev.kind}#${ev.seq}`);
      if (ev.kind === 'directive.set' && ev.cardId && ev.targetSeat) {
        cards.push({
          cardId: ev.cardId,
          targetSeat: ev.targetSeat.trim().toUpperCase(),
          allowedPaths: [...(ev.allowedPaths ?? [])].sort(),
          allowedCells: [...(ev.allowedCells ?? [])].sort(),
          validFrom: ev.at,
          validTo: null,
          supersededBy: null,
        });
      } else if (ev.kind === 'directive.supersede' && ev.supersedesCardId && ev.cardId && ev.targetSeat) {
        for (let i = 0; i < cards.length; i++) {
          const prev = cards[i]!;
          if (prev.cardId === ev.supersedesCardId && prev.validTo === null) {
            cards[i] = { ...prev, validTo: ev.at, supersededBy: ev.cardId };
          }
        }
        cards.push({
          cardId: ev.cardId,
          targetSeat: ev.targetSeat.trim().toUpperCase(),
          allowedPaths: [...(ev.allowedPaths ?? [])].sort(),
          allowedCells: [...(ev.allowedCells ?? [])].sort(),
          validFrom: ev.at,
          validTo: null,
          supersededBy: null,
        });
      } else if (ev.kind === 'seat.assign_attempt') {
        actions.push(evaluateAssignEvent(ev, cards.filter((c) => c.validTo === null), guardMode));
      }
    }
    walkNodes.push('legacy:finalize');
    projection = finalizeProjection(guardMode, cards, actions);
  } else if (engine === 'graph') {
    // Declarative graph state-machine traversal: ingest -> project-card -> evaluate-guard -> verify.
    walkNodes.push('graph:ingest-bus-slice');
    const ordered = [...fixture.events].sort((a, b) => a.seq - b.seq);
    const cards: BusDirectiveCard[] = [];
    const actions: BusReplayActionOutcome[] = [];
    for (const ev of ordered) {
      if (ev.kind === 'directive.set' || ev.kind === 'directive.supersede') {
        walkNodes.push(`graph:project-card#${ev.seq}`);
        if (ev.kind === 'directive.supersede' && ev.supersedesCardId && ev.cardId) {
          for (let i = 0; i < cards.length; i++) {
            const prev = cards[i]!;
            if (prev.cardId === ev.supersedesCardId && prev.validTo === null) {
              cards[i] = { ...prev, validTo: ev.at, supersededBy: ev.cardId };
            }
          }
        }
        if (ev.cardId && ev.targetSeat) {
          cards.push({
            cardId: ev.cardId,
            targetSeat: ev.targetSeat.trim().toUpperCase(),
            allowedPaths: [...(ev.allowedPaths ?? [])].sort(),
            allowedCells: [...(ev.allowedCells ?? [])].sort(),
            validFrom: ev.at,
            validTo: null,
            supersededBy: null,
          });
        }
      } else if (ev.kind === 'seat.assign_attempt') {
        walkNodes.push(`graph:evaluate-guard#${ev.seq}`);
        actions.push(evaluateAssignEvent(ev, cards.filter((c) => c.validTo === null), guardMode));
      } else {
        walkNodes.push(`graph:observe#${ev.seq}`);
      }
    }
    walkNodes.push('graph:verify-projection');
    projection = finalizeProjection(guardMode, cards, actions);
  } else {
    // Third engine: pure event-sourced bus-replay fold directly over the recorded fixture.
    walkNodes.push('bus-replay:fold-events');
    projection = projectBusEvents(fixture.events, guardMode);
    walkNodes.push('bus-replay:seal-hash');
  }

  const verdict: 'green' | 'red' = projection.misroutedCells.length === 0 ? 'green' : 'red';
  return { engine, seed, guardMode, verdict, projection, walkNodes };
}

/** Replay a bus fixture across all 3 engines (legacy · graph · bus-replay) and verify exact parity. */
export function replayBusSceneThreeEngines(
  fixture: BusReplaySceneFixture,
  options: { readonly seed?: number; readonly guardMode?: BusReplayGuardMode } = {},
): BusReplayThreeEngineReport {
  const seed = options.seed ?? 1;
  const guardMode = options.guardMode ?? 'guarded';
  const results = SIM_THREE_ENGINES.map((engine) => replayBusSceneWithEngine(fixture, engine, { seed, guardMode }));

  const baseline = results[0]!;
  const mismatches: string[] = [];
  for (const row of results.slice(1)) {
    if (row.projection.canonicalHash !== baseline.projection.canonicalHash) {
      mismatches.push(`hash-mismatch:${row.engine}!=${baseline.engine}`);
    }
    if (row.verdict !== baseline.verdict) {
      mismatches.push(`verdict-mismatch:${row.engine}(${row.verdict})!=${baseline.engine}(${baseline.verdict})`);
    }
  }

  return {
    sceneId: fixture.sceneId,
    seed,
    guardMode,
    parityOk: mismatches.length === 0,
    allGreen: results.every((r) => r.verdict === 'green'),
    canonicalHash: baseline.projection.canonicalHash,
    results,
    mismatches,
  };
}

/** Load and validate a checked-in BusReplaySceneFixture JSON file. */
export function loadBusReplayFixture(filePath: string): BusReplaySceneFixture {
  const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<BusReplaySceneFixture>;
  if (!parsed || parsed.schema !== 'sim-bus-replay/1' || typeof parsed.sceneId !== 'string' || !Array.isArray(parsed.events)) {
    throw new Error(`invalid bus replay fixture (expected schema sim-bus-replay/1): ${filePath}`);
  }
  return parsed as BusReplaySceneFixture;
}
