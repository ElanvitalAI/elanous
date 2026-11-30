// KIT mail-route · sender entrance — the ONE routing step both sender entrances (CLI `msg post` · MsgPost tool) run
// before the gate: ✋ hand-block routing by root (hand-routes.yaml), then the upward-mail rule (graphs/policies/upward-mail.yaml ·
// a hand's / sub-coordinator's non-urgent mail to the HQ), then dormant-address reroute (live probe). The
// envelope is updated in place; every move is returned so the entrance logs it and tells the sender one line. A first ✋
// also gets its `hand-ask:` ref here — the post layer answers the same ask inside the dedupe window by reference.
import type { WakeDeps } from '../../loops/msg-wake.js';
import type { RerouteInput } from '../../msg/dormant-reroute.js';
import { routeDormant } from './dormant.js';
import { liveHandCellLookups, liveHandParentOf, type HandCellLookups } from './hand-cells.js';
import { cheapHandClassifier } from './hand-classifier.js';
import { routeHandMail, type HandRoot, type HandRootClassifier } from './hand-route.js';
import type { HandRoutesTable } from './hand-routes.js';
import { applyUpwardRoute, liveUpwardLadder, readUpwardMailPolicy, upwardNote, upwardRoute, type UpwardLadder, type UpwardMailPolicy } from './upward-mail.js';

export interface EntranceEnvelope extends RerouteInput {
  to: string;
  body: string;
  refs?: string[];
  readonly replyTo?: number | null;
}

export interface EntranceMove {
  /** `upward-bus` = the post is NOT stored: the caller writes one bus status line in `busSpace` instead (upward-mail.ts ②). */
  readonly kind: 'hand-route' | 'dormant-reroute' | 'upward-route' | 'upward-decision' | 'upward-fold' | 'upward-bus';
  readonly to: string;
  readonly into: string;
  readonly note: string;
  readonly digest?: boolean;
  readonly root?: HandRoot;
  readonly busSpace?: string;
}

export interface EntranceOptions {
  readonly isLive?: (address: string) => boolean;
  readonly wakeDeps?: WakeDeps;
  /** Defaults to Jev, the decision model (null under bun test); `null` = structured codes only. */
  readonly classifyHand?: HandRootClassifier | null;
  /** Defaults to the live checklist (null under bun test); `null` = no cell lookups. */
  readonly cells?: HandCellLookups | null;
  readonly table?: HandRoutesTable;
  /** The federation ladder parent of a seat — hand-routes.yaml `defaultOwner: coordinator` (live ladder; null under bun test). */
  readonly parentOf?: ((seat: string) => string | null) | null;
  /** UPWARD-MAIL — the policy (default graphs/policies/upward-mail.yaml · null = door off). */
  readonly upwardPolicy?: UpwardMailPolicy | null;
  /** UPWARD-MAIL — the federation ladder (default: live · null under bun test = door off). */
  readonly upwardLadder?: UpwardLadder | null;
}

export async function routeAtEntrance(envelope: EntranceEnvelope, opts: EntranceOptions = {}): Promise<EntranceMove[]> {
  const moves: EntranceMove[] = [];
  const classify = opts.classifyHand === undefined ? (text: string) => cheapHandClassifier(text) : opts.classifyHand;
  const cells = opts.cells === undefined ? liveHandCellLookups() : opts.cells;
  const parentOf = opts.parentOf === undefined ? liveHandParentOf() : opts.parentOf;
  const hand = await routeHandMail(envelope, classify, { ...(opts.table ? { table: opts.table } : {}), claimedCellOf: cells?.claimedCellOf ?? null, cellOwnerOf: cells?.cellOwnerOf ?? null, parentOf });
  if (hand) {
    if (hand.rerouted) moves.push({ kind: 'hand-route', to: envelope.to, into: hand.to, note: hand.note, root: hand.root });
    Object.assign(envelope, { to: hand.to, refs: hand.refs, body: hand.body });
  }
  // UPWARD-MAIL-SUBCOORD-FIRST — a hand's / sub-coordinator's non-urgent mail to the HQ (upward-mail.ts · after the ✋ owner
  // route, before the dormant probe: a rerouted coordinator with no live tab still goes to its live reader).
  const policy = opts.upwardPolicy === undefined ? readUpwardMailPolicy() : opts.upwardPolicy;
  const ladder = opts.upwardLadder === undefined ? liveUpwardLadder() : opts.upwardLadder;
  if (policy && ladder) {
    const addressed = envelope.to;
    const route = upwardRoute(policy, envelope, { ladder, claimedCellOf: cells?.claimedCellOf ?? null, cellOwnerOf: cells?.cellOwnerOf ?? null });
    if (route.action === 'bus') return [...moves, { kind: 'upward-bus', to: addressed, into: addressed, note: upwardNote(policy, route), busSpace: route.space }];
    if (route.action !== 'pass') {
      Object.assign(envelope, applyUpwardRoute(policy, envelope, route));
      if (route.action === 'coordinator') moves.push({ kind: 'upward-route', to: addressed, into: envelope.to, note: upwardNote(policy, route) });
      if (route.action === 'decision' || route.action === 'fold') moves.push({ kind: route.action === 'fold' ? 'upward-fold' : 'upward-decision', to: addressed, into: addressed, note: upwardNote(policy, route) });
    }
  }
  const dormant = routeDormant(envelope, { ...(opts.isLive ? { isLive: opts.isLive } : {}), ...(opts.wakeDeps ? { wakeDeps: opts.wakeDeps } : {}) });
  if (dormant) {
    moves.push({ kind: 'dormant-reroute', to: envelope.to, into: dormant.to, note: dormant.note, digest: dormant.digest });
    Object.assign(envelope, { to: dormant.to, refs: dormant.refs, body: dormant.body });
  }
  return moves;
}
