// ── Pregate GREEN receipt lookup (COND-WATCH · 11-25) ─────────────────────────────────────────────
// A pregate PASS leaves `<PREGATE-GREEN>/<PR>-<head12>-<lane>/` (RES pregate.py). The directory is configuration, not a
// literal: `ELANOUS_PREGATE_GREEN_DIR` wins, else `<ELANOUS_HQ_ROOT | ~/elanous-hq>/seat-state/RES/evidence/PREGATE-GREEN`.
// Reading it is one readdir — cheap enough for a 1/min watch and for an fs.watch trigger on the same directory.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { customerNameRefusal } from '../kit/receipt/customer-name.js';
import { projectHostReadiness } from '../resource-ledger/host-readiness.js';
import { readResourceLedgerShared, resourceLedgerPath, type ResourceLedgerEvent } from '../resource-ledger/resource-ledger.js';
import type { WorldLedgerEvent } from '../resource-ledger/world-ledger-events.js';
import { foldWorld } from '../resource-ledger/world-registry.js';

export const PREGATE_GREEN_DIR_ENV = 'ELANOUS_PREGATE_GREEN_DIR';
export const HQ_ROOT_ENV = 'ELANOUS_HQ_ROOT';

export function pregateGreenDir(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env[PREGATE_GREEN_DIR_ENV]?.trim();
  if (explicit) return explicit;
  const hq = env[HQ_ROOT_ENV]?.trim() || join(homedir(), 'elanous-hq');
  return join(hq, 'seat-state', 'RES', 'evidence', 'PREGATE-GREEN');
}

/** Align with the land receipt reader's seat-state override when no lane override is set. */
export function liveGreenDir(seatState: string, env: NodeJS.ProcessEnv = process.env): string {
  return env.ELANOUS_PREGATE_GREEN_DIR?.trim() || (env.ELANOUS_HQ_ROOT?.trim() ? pregateGreenDir(env) : join(seatState, 'RES', 'evidence', 'PREGATE-GREEN'));
}

const LANE = /^(\d+)-([0-9a-f]{12})-([\w.-]+)$/;
const LANE_TOKEN = /(?:^|\/)(\d+)-([0-9a-f]{12})-([\w.-]+)(?:$|\/|\s)/;
const UNREACHABLE_HEALTH_STATES = new Set(['unhealthy', 'dead', 'down', 'unreachable', 'off', 'stopped', 'terminated']);

export type PregateReceiptRejectReason = 'stale-receipt' | 'host-unreachable' | 'customer-name';

export interface PregateReceiptCandidate {
  lane: string;
  path: string;
  host: string;
  recordedAtMs: number;
}

export type PregateReceiptEvalResult =
  | { met: true; evidence: string; candidate: PregateReceiptCandidate }
  | { met: false; reason: PregateReceiptRejectReason; evidence: string; candidate: PregateReceiptCandidate }
  | { met: false; reason?: undefined; evidence: string };

/** Parse a timestamp encoded as ISO string, epoch ms, or epoch seconds into epoch ms. */
function parseTimestampMs(value: unknown): number | null {
  if (typeof value === 'string') {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    // Epoch values below 1e12 encode Unix seconds (10 digits) rather than milliseconds (13 digits).
    return value < 1e12 ? value * 1_000 : value;
  }
  return null;
}

/** Extract the receipt host suffix from a PREGATE-GREEN lane name, path, or evidence line. */
export function extractPregateLaneHost(laneOrEvidence: string): string | null {
  const m = LANE_TOKEN.exec(laneOrEvidence.trim());
  return m ? m[3]! : null;
}

/** Enumerate GREEN receipt candidates for `pr` (optionally filtered by `head` prefix), newest first. */
export function listPregateReceiptCandidates(dir: string, pr: number, head?: string): PregateReceiptCandidate[] {
  if (!existsSync(dir)) return [];
  const want = head?.toLowerCase().slice(0, 12);
  const candidates: PregateReceiptCandidate[] = [];
  for (const lane of readdirSync(dir)) {
    const m = LANE.exec(lane);
    if (m === null || Number(m[1]) !== pr || (want !== undefined && !m[2]!.startsWith(want))) continue;
    const lanePath = join(dir, lane);
    const receiptPath = join(lanePath, 'receipt.json');
    let host = m[3]!;
    let receiptHead = m[2]!;
    let recordedAtMs: number | null = null;
    if (existsSync(receiptPath)) {
      let parsed: Record<string, unknown>;
      try {
        const raw = JSON.parse(readFileSync(receiptPath, 'utf8')) as unknown;
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
        parsed = raw as Record<string, unknown>;
      } catch {
        continue;
      }
      if (typeof parsed.head === 'string') receiptHead = parsed.head;
      if (parsed.pr !== undefined && Number(parsed.pr) !== pr) continue;
      if (want !== undefined && typeof parsed.head === 'string' && !parsed.head.toLowerCase().startsWith(want)) continue;
      // The final letters of REVIEW_REQUIRED are not a RED verdict.
      if (typeof parsed.status === 'string' && parsed.status !== 'GATES_PASS_REVIEW_REQUIRED' && /red|fail|error/i.test(parsed.status)) continue;
      const actualHost = typeof parsed.actualHost === 'string' ? parsed.actualHost.trim() : '';
      const declaredHost = typeof parsed.host === 'string' ? parsed.host.trim() : '';
      if (actualHost) host = actualHost;
      else if (declaredHost) host = declaredHost;
      recordedAtMs = parseTimestampMs(parsed.finishedAt);
      if (recordedAtMs === null && Array.isArray(parsed.steps)) {
        for (const step of parsed.steps) {
          if (!step || typeof step !== 'object') continue;
          const stepFinished = parseTimestampMs((step as Record<string, unknown>).finishedAt);
          if (stepFinished !== null && (recordedAtMs === null || stepFinished > recordedAtMs)) recordedAtMs = stepFinished;
        }
      }
      if (recordedAtMs === null) recordedAtMs = statSync(receiptPath).mtimeMs;
    } else {
      recordedAtMs = statSync(lanePath).mtimeMs;
    }
    if (customerNameRefusal(join(dirname(dir), 'PREGATE-RED'), pr, receiptHead)) continue;
    candidates.push({ lane, path: lanePath, host, recordedAtMs });
  }
  return candidates.sort((a, b) => b.recordedAtMs - a.recordedAtMs || b.lane.localeCompare(a.lane));
}

/** Resolve the resource ledger path while preserving stateRoot test isolation. */
export function resolveWatchResourceLedgerPath(stateRoot?: string): string {
  if (stateRoot !== undefined) {
    const scoped = resourceLedgerPath(stateRoot);
    if (existsSync(scoped)) return scoped;
    const explicit = process.env.RESOURCE_FACTS_LEDGER?.trim();
    return explicit || scoped;
  }
  const explicit = process.env.RESOURCE_FACTS_LEDGER?.trim();
  return explicit || resourceLedgerPath();
}

/** Determine whether `host` is reachable according to resource-ledger world sweeps, actors, and heartbeats. */
export function isLedgerHostReachable(host: string, ledgerPath: string, now: Date = new Date()): boolean {
  if (!existsSync(ledgerPath)) return true;
  const target = host.trim().toLowerCase();
  if (!target) return true;
  const events = readResourceLedgerShared(ledgerPath);
  const view = foldWorld(events as readonly (ResourceLedgerEvent | WorldLedgerEvent)[], now);
  const sweep = view.sweeps.find((s) => s.scope.toLowerCase() === target);
  if (sweep && !sweep.ok) return false;
  for (const actor of view.actors) {
    if (actor.kind !== 'host' && actor.kind !== 'vm') continue;
    const idHost = actor.id.toLowerCase();
    const actorHost = actor.host?.toLowerCase();
    if (actorHost !== target && idHost !== `host:${target}` && idHost !== `vm:${target}`) continue;
    if (actor.declaredState === 'off' || actor.state === 'zombie' || (actor.registered && actor.state === 'off')) return false;
    const health = typeof actor.meta.health === 'string' ? actor.meta.health.toLowerCase() : '';
    const regHealth = typeof actor.meta.registryHealth === 'string' ? actor.meta.registryHealth.toLowerCase() : '';
    if (actor.meta.reachable === false || UNREACHABLE_HEALTH_STATES.has(health) || UNREACHABLE_HEALTH_STATES.has(regHealth)) return false;
    if (typeof actor.reason === 'string' && /\bunreachable\b/i.test(actor.reason)) return false;
  }
  const readiness = projectHostReadiness(events as ResourceLedgerEvent[], now).find((r) => r.host.toLowerCase() === target);
  if (readiness) {
    if (readiness.failed.includes('ssh-unavailable') || readiness.failed.includes('heartbeat-down')) return false;
    if (readiness.reason === 'ssh-unavailable' || readiness.reason === 'heartbeat-down') return false;
  }
  let latestVmState: string | null = null;
  let latestVmAt = Number.NEGATIVE_INFINITY;
  for (const event of events) {
    if (event.event !== 'vm-state-observed' && event.event !== 'cloud-lifecycle') continue;
    if (event.host.toLowerCase() !== target) continue;
    const atMs = Date.parse(event.at);
    if (Number.isFinite(atMs) && atMs >= latestVmAt) {
      latestVmAt = atMs;
      latestVmState = event.state.toLowerCase();
    }
  }
  if (latestVmState !== null && UNREACHABLE_HEALTH_STATES.has(latestVmState)) return false;
  return true;
}

/** Evaluate GREEN receipts against watch-relative freshness (`sinceIso`) and ledger host reachability. */
export async function evaluatePregateReceipts(input: {
  dir: string;
  pr: number;
  head?: string;
  sinceIso?: string;
  isHostReachable?: (host: string) => boolean | Promise<boolean>;
}): Promise<PregateReceiptEvalResult> {
  const refusal = input.head && customerNameRefusal(join(dirname(input.dir), 'PREGATE-RED'), input.pr, input.head.toLowerCase());
  if (refusal) return {
    met: false, reason: 'customer-name', evidence: `customer-name: pregate RED ${refusal.dir}`,
    candidate: { lane: basename(refusal.dir), path: refusal.dir, host: refusal.host, recordedAtMs: refusal.at },
  };
  const candidates = listPregateReceiptCandidates(input.dir, input.pr, input.head);
  if (candidates.length === 0) return { met: false, evidence: '' };
  const sinceMs = input.sinceIso !== undefined ? Date.parse(input.sinceIso) : Number.NEGATIVE_INFINITY;
  if (input.sinceIso !== undefined && !Number.isFinite(sinceMs)) {
    const latest = candidates[0]!;
    return {
      met: false,
      reason: 'stale-receipt',
      evidence: `stale-receipt: receipt ${latest.lane} rejected by invalid watch timestamp ${input.sinceIso}`,
      candidate: latest,
    };
  }
  const fresh: PregateReceiptCandidate[] = [];
  const stale: PregateReceiptCandidate[] = [];
  for (const c of candidates) {
    if (c.recordedAtMs >= sinceMs) fresh.push(c);
    else stale.push(c);
  }
  let unreachableCandidate: PregateReceiptCandidate | null = null;
  for (const candidate of fresh) {
    const reachable = input.isHostReachable ? await input.isHostReachable(candidate.host) : true;
    if (reachable) {
      return { met: true, evidence: `receipt ${candidate.path}`, candidate };
    }
    unreachableCandidate ??= candidate;
  }
  if (unreachableCandidate) {
    return {
      met: false,
      reason: 'host-unreachable',
      evidence: `host-unreachable: receipt ${unreachableCandidate.lane} on unreachable host ${unreachableCandidate.host}`,
      candidate: unreachableCandidate,
    };
  }
  const newestStale = stale[0]!;
  return {
    met: false,
    reason: 'stale-receipt',
    evidence: `stale-receipt: receipt ${newestStale.lane} at ${new Date(newestStale.recordedAtMs).toISOString()} predates watch ${input.sinceIso}`,
    candidate: newestStale,
  };
}

/** The lane directory name proving a GREEN pregate for `pr` (at `head` when given — any 7..12-char prefix), or null. */
export function findPregateReceipt(dir: string, pr: number, head?: string): string | null {
  if (!existsSync(dir)) return null;
  const hits = listPregateReceiptCandidates(dir, pr, head).map(c => c.lane).sort();
  return hits.length > 0 ? hits[hits.length - 1]! : null;
}
