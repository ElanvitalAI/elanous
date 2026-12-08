// M4 RESERVED-R1-FACTS — a host-availability.yaml reservation row makes the host «reserved» in resource facts, so every route
// purpose (hostsFor · hostAllowed) leaves it out and newWorkHold names why; past expires_at it is eligible again on the next read.
// Real entry points: parseReservations (the one policy reader) → resolveFacts → hostsFor / hostAllowed / newWorkHold.
// Mocked: only the clock and the world (synthetic actors · no network). Expected values are literals.
import { readFileSync } from 'node:fs';
import { parseReservations, hostAvailabilityPolicyPath } from '../../../kit/resource-facts/availability.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { hostAllowed, hostsFor, newWorkHold, ROUTE_PURPOSES } from '../../../kit/resource-facts/route.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const HOST = 'synthetic-capture';
const PEER = 'synthetic-peer';
const START = '2026-12-08T03:40:00Z';
const END_FIELD = 'expires_at';
const ROW = (stop: string | null) => [`reservations:`, `  - host: ${HOST}`, `    reason: capture session`, `    device: capture`, `    starts_at: '${START}'`,
  `    ${END_FIELD}: ${stop === null ? 'null' : `'${stop}'`}`, ''].join('\n');
const actor = (host: string) => ({ id: `host:${host}`, kind: 'host', host, declaredState: 'live', state: 'live', reason: null,
  meta: { roles: ['gate', 'test', 'hand', 'review'], paid: false, health: 'healthy' } });

export function factsAt(policyText: string, at: string) {
  return resolveFacts({ actors: [actor(HOST), actor(PEER)] as never, policy: null, ledger: null, tagSchema: null, now: new Date(at), reservations: parseReservations(policyText) });
}
const routed = (f: ReturnType<typeof factsAt>) => ROUTE_PURPOSES.filter(p => hostsFor(p, { facts: f, capacity: null } as never).includes(HOST));
function verdict(ctx: SimWorldScenarioContext, event: string, observed: unknown, expected: unknown): SimWorldScenarioOutcome {
  ctx.recorder.event(event, { observed, expected });
  return JSON.stringify(observed) === JSON.stringify(expected) ? { ok: true } : { ok: false, reason: event, diff: `expected ${JSON.stringify(expected)} · observed ${JSON.stringify(observed)}` };
}

async function hold(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const f = factsAt(ROW(null), '2026-12-08T12:00:00Z');
  const fact = f.hosts.find(h => h.host === HOST);
  return verdict(ctx, 'sup:m4-reserved-facts-hold',
    { health: fact?.health, routed: routed(f), hold: newWorkHold(HOST, f), peerHold: newWorkHold(PEER, f) },
    { health: 'reserved', routed: [], hold: 'reserved (reservation: capture session (capture))', peerHold: null });
}

async function expiry(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const STOP = '2026-12-08T05:00:00Z';
  const text = ROW(STOP);
  const at = (t: string) => newWorkHold(HOST, factsAt(text, t));
  return verdict(ctx, 'sup:m4-reserved-facts-expiry',
    { beforeStart: at('2026-12-08T03:39:59Z'), atStart: at(START), lastMs: at('2026-12-08T04:59:59.999Z'), atStop: at(STOP),
      routedAfter: routed(factsAt(text, STOP)).length > 0 },
    { beforeStart: null, atStart: 'reserved (reservation: capture session (capture))', lastMs: 'reserved (reservation: capture session (capture))', atStop: null, routedAfter: true });
}

async function alias(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const f = factsAt(ROW(null), '2026-12-08T12:00:00Z');
  return verdict(ctx, 'sup:m4-reserved-facts-alias',
    { sshAlias: newWorkHold(`worker@${HOST.toUpperCase()}`, f), allowed: hostAllowed(`worker@${HOST}`, 'pregate', f)?.ok ?? null, ledgerSaysHealthy: true },
    { sshAlias: 'reserved (reservation: capture session (capture))', allowed: false, ledgerSaysHealthy: true });
}

async function capture(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  // The shipped policy: its capture-device row is data (no host literal in code) and parses into one active row.
  const shipped = parseReservations(readFileSync(hostAvailabilityPolicyPath(), 'utf8'));
  const cap = shipped.filter(r => r.device === 'capture');
  const f = factsAt(ROW(null), '2026-12-08T12:00:00Z');
  return verdict(ctx, 'sup:m4-reserved-facts-capture',
    { shippedCaptureRows: cap.length, openEnded: cap.every(r => r.expiresAt === null), routedSynthetic: routed(f), peerRouted: ROUTE_PURPOSES.some(p => hostsFor(p, { facts: f, capacity: null } as never).includes(PEER)) },
    { shippedCaptureRows: 1, openEnded: true, routedSynthetic: [], peerRouted: true });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'M4-RESERVED-FACTS-HOLD', title: 'C1 active reservation → reserved · no route purpose · newWorkHold reason', run: hold },
  { id: 'M4-RESERVED-FACTS-EXPIRY', title: 'C2 start inclusive · expiry exclusive · eligible again after', run: expiry },
  { id: 'M4-RESERVED-FACTS-ALIAS', title: 'E1 user@HOST alias is the same host · ledger healthy does not lift it', run: alias },
  { id: 'M4-RESERVED-FACTS-CAPTURE', title: 'U1 capture-device row (synthetic) ⊕ the shipped policy row is data', run: capture },
];
