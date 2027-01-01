// The review door selects a reviewer/account and execution host before any review work.
// POOL-CAPS and inflight/load order govern remote work. The brain-door status ledger supplies host/account eligibility.
// HQ can hold a policy-bounded slot for Claude ACP. SSH refusals try the next eligible host, then mixed reviews try
// the next policy reviewer on the same PR. Placement polling is interruptible.
// Observation: self-review.placement logs the reviewer, host and fallback. Saved results and stage rows return in the outbox.
import { isRoutePurpose, type RoutePurpose } from '../kit/resource-facts/route.js';
import { gatewayHost } from '../kit/compute-grant/spot-hq.js';
import { gatePlacement } from '../kit/gate-desk/placement.js';
import { recordHostDispatch } from '../kit/resource-facts/host-spread.js';
import { KNOB, knobOf, liveKnobLookup } from '../kit/resource-facts/cap-knobs.js';
import { readOpReviewOverCapAllow, readOpReviewOverCapReason, REVIEW_OVERCAP_REASONS_ENV, JUD_SIGN_OUTBOX_FILE } from './review-transfer.js';
import { PR_VIEW_FIELDS, prViewFile } from './pr-view-rest.js';
import { overlapToSend } from './review-context-pack.js';
import { giveReviewHead, givenHeadFile, givenHeadNow, type GaveHead, type GivenHead } from './review-head-road.js';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { parse } from 'yaml';
import { clampOpsNumber, withOpsValues } from '../kit/ops-values/reader.js';
import { REVIEW_HOST_CAPS_POLICY_FILE } from '../kit/review-host-caps/index.js';
import { reviewHostIsPreemptible } from '../kit/review-host-caps/live.js';
import { REVIEW_BRAIN_ENV, RELAY_REVIEW_ACCOUNT, RELAY_REVIEW_REFUSAL, explicitReviewerOf, relayFailureCode, type PlacedReviewBrain, type ReviewBrainRequest } from './review-brain-placement.js';
import { readAuthorSource, reviewAuthors } from '../kit/review-mix/author.js';
import { authorFamilies, decideReviewer, loadReviewMixPolicy, reviewerModel, weightOf, type ReviewMixPolicy, type Reviewer, type StickyReview } from '../kit/review-mix/index.js';
import { OVERLOAD_RE } from '../kit/review-loop/index.js';
import { liveGrokQuotaIo, weeklyPlacementBlock, livePrHeadRetrySpent, liveReviewFailureBlocks, liveStickyReview, reconcileStickyReassignment, recordStickyReassignment, type GrokQuotaIo, type ReassignmentRemote, type ReassignmentState } from '../kit/review-mix/live.js';
import { projectLegacyReviewResult, projectReviewLedger } from '../kit/stage-ledger/review.js';
import type { StageRow } from '../kit/stage-ledger/index.js';
import { redactSecretText } from '../debug/log.js';
import { recordPlacementFallback } from '../kit/review-mix/fallback-ledger.js';
import type { BrainChoice } from '../kit/brain-door/door.js';
import { DEFAULT_HQ_REPO_SEGMENTS } from '../kit/resource-facts/defaults.js';

export const REVIEW_PLACED_ENV = 'ELANOUS_REVIEW_PLACED';
export const REVIEW_LOOP_MIX_ENV = 'ELANOUS_REVIEW_LOOP_MIX';
// REVIEW-NO-HARDCODED-REVIEWERS B3a: a placement key names a reviewer by its review.yaml key — checked here by form only (the parse is
//   on the CLI's start path · reading the review policy there cost the SIGTERM scene its one-second bound); that every shipped key IS a
//   policy reviewer is the static guard in review-placement.test (placement keys ⊆ review.yaml reviewers).
//   #47157 r1 should ①: a key naming a FORBIDDEN family (the llm pack's uses.forbid — GLM …) is refused here too — the forbid list is read
//   from the raw pack (one cached read · the cheap part · the composed review policy is the slow one).
const REVIEWER_KEY = /^[a-z][a-z0-9-]{0,63}$/u;
let forbidMemo: readonly string[] | null = null;
const forbiddenFamilies = (): readonly string[] => {
  if (forbidMemo) return forbidMemo;
  const { loadLlmPack } = require('../kit/resource-facts/llm-pack.js') as typeof import('../kit/resource-facts/llm-pack.js');
  const raw = loadLlmPack().raw?.uses as { forbid?: unknown } | undefined;
  const list = Array.isArray(raw?.forbid) ? raw.forbid.filter((x): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.trim().toLowerCase()) : [];
  if (!list.length) throw new Error('review-host-caps: the llm pack forbid list is unreadable — placement keys cannot be checked (fail-closed)');
  return (forbidMemo = list);
};
const LOCAL_SLOT_REVIEWERS = {
  includes: (r: Reviewer) => REVIEWER_KEY.test(r) && !forbiddenFamilies().some((f) => r.toLowerCase().includes(f)),
  join: () => 'review.yaml reviewers.<key> · never a forbidden family',
};
export const EX_TEMPFAIL = 75;

/** Door result row emitted when placement ends with EX_TEMPFAIL — always carries a non-empty failureReason. */
export function placementUnavailableResult(pr: number | undefined, failureReason: string | undefined): Record<string, unknown> {
  const reason = typeof failureReason === 'string' && failureReason.trim()
    ? failureReason.trim()
    : 'review-placement-unavailable';
  return { ...(pr !== undefined ? { pr } : {}), reviewed: false, refusal: 'review-placement-unavailable', failureReason: reason };
}

export interface ReviewPlacementPolicy {
  /** REVIEW-TERRA-LOCAL-SLOT: per reviewer, the bounded local lane on the HQ (review_cap 0) — a reviewer whose only usable
   *  account lives on the HQ (12-09: codex team · third re-logged on mshq only, every review host holds the spent default). */
  readonly localSlots?: Readonly<Partial<Record<Reviewer, number>>>;
  readonly loopBodyLimitSec?: number;
  readonly remoteEntry: string; readonly remoteConfigDir: string; readonly remoteCwd: string;
  readonly sshConnectTimeoutSec: number; readonly hostsTriedMax: number; readonly waitPollSec: number; readonly waitMaxMin: number;
  /** REVIEW-ON-SPOT-VIA-RELAY: credential-less remote bodies (spots) that think through the HQ relay · absent = none. */
  readonly relay?: ReviewRelayPlacement;
  /** REVIEW-ROOM-OWN-LOGIN: permanent hosts of these route purposes review with their own sign-in · cap = a host with no review_cap row. */
  readonly ownLogin?: { readonly routePurposes: readonly string[]; readonly cap: number };
}

export interface ReviewRelayPlacement {
  /** route purposes whose relay-kind hosts may take a relayed review (resource facts · e.g. `review` = role:review) */
  readonly routePurposes: readonly string[];
  /** review bodies at once on one relay host that has no POOL-CAPS review_cap row */
  readonly cap: number;
  /** reviewer → hq_relay backend · a reviewer not listed is never relayed */
  readonly backends: Readonly<Partial<Record<Reviewer, string>>>;
  /** hq_relay backend → reviews at once from permanent hosts · a backend not listed = their own sign-in only */
  readonly permanent: Readonly<Record<string, number>>;
}

function parseRelayPlacement(raw: unknown): ReviewRelayPlacement | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('review-host-caps: placement.relay must be a map');
  const r = raw as Record<string, unknown>;
  const purposes = r.route_purposes;
  if (!Array.isArray(purposes) || !purposes.length || purposes.some(p => typeof p !== 'string' || !p.trim())) throw new Error('review-host-caps: placement.relay.route_purposes must be a non-empty list of route purposes');
  const cap = r.cap;
  if (typeof cap !== 'number' || !Number.isSafeInteger(cap) || cap < 0) throw new Error('review-host-caps: placement.relay.cap must be a nonnegative integer');
  const b = r.backends;
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw new Error('review-host-caps: placement.relay.backends must be a map reviewer → hq_relay backend');
  const backends: Partial<Record<Reviewer, string>> = {};
  for (const [reviewer, backend] of Object.entries(b)) {
    if (!LOCAL_SLOT_REVIEWERS.includes(reviewer as Reviewer)) throw new Error(`review-host-caps: placement.relay.backends.${reviewer} is not a reviewer (${LOCAL_SLOT_REVIEWERS.join()})`);
    if (typeof backend !== 'string' || !/^[a-z][a-z0-9-]{0,31}$/u.test(backend)) throw new Error(`review-host-caps: placement.relay.backends.${reviewer} must be an hq_relay backend id`);
    backends[reviewer as Reviewer] = backend;
  }
  const raws = r.permanent ?? {};
  if (typeof raws !== 'object' || Array.isArray(raws)) throw new Error('review-host-caps: placement.relay.permanent must be a map backend → reviews at once');
  const permanent: Record<string, number> = {};
  for (const [backend, max] of Object.entries(raws)) {
    if (!Object.values(backends).includes(backend)) throw new Error(`review-host-caps: placement.relay.permanent.${backend} is not a backend of a reviewer`);
    if (typeof max !== 'number' || !Number.isSafeInteger(max) || max < 0) throw new Error(`review-host-caps: placement.relay.permanent.${backend} must be a nonnegative integer`);
    permanent[backend] = clampOpsNumber('review-host-caps.yaml#placement.relay.permanent.*', max);
  }
  return { routePurposes: purposes.map(p => (p as string).trim()), cap: clampOpsNumber('review-host-caps.yaml#placement.relay.cap', cap), backends, permanent };
}

function parseOwnLogin(raw: unknown): { routePurposes: string[]; cap: number } {
  const r = (raw ?? {}) as Record<string, unknown>;
  const purposes = r.route_purposes;
  if (!Array.isArray(purposes) || !purposes.length || purposes.some(p => typeof p !== 'string' || !p.trim())) throw new Error('review-host-caps: placement.own_login.route_purposes must be a non-empty list of route purposes');
  if (typeof r.cap !== 'number' || !Number.isSafeInteger(r.cap) || r.cap < 0) throw new Error('review-host-caps: placement.own_login.cap must be a nonnegative integer');
  return { routePurposes: purposes.map(p => (p as string).trim()), cap: clampOpsNumber('review-host-caps.yaml#placement.own_login.cap', r.cap) };
}

const num = (v: unknown, at: string, min: number): number => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min) throw new Error(`review-host-caps: placement.${at} must be a number ≥ ${min}`);
  return v;
};
const str = (v: unknown, at: string): string => { if (typeof v !== 'string' || !v.trim()) throw new Error(`review-host-caps: placement.${at} is required`); return v; };

export function parseReviewPlacementPolicy(doc: unknown): ReviewPlacementPolicy {
  const p = ((doc ?? {}) as Record<string, unknown>).placement as Record<string, unknown> | undefined;
  if (!p || typeof p !== 'object') throw new Error('review-host-caps: placement block is required');
  const raw = (p.acp_local_slots ?? {}) as Record<string, unknown>;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('review-host-caps: acp_local_slots must be a map reviewer → slots');
  const localSlots: Partial<Record<Reviewer, number>> = {};
  for (const [reviewer, n] of Object.entries(raw)) {
    if (!LOCAL_SLOT_REVIEWERS.includes(reviewer as Reviewer)) throw new Error(`review-host-caps: acp_local_slots.${reviewer} is not a reviewer (${LOCAL_SLOT_REVIEWERS.join()})`);
    if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0) throw new Error(`review-host-caps: acp_local_slots.${reviewer} must be a nonnegative integer`);
    localSlots[reviewer as Reviewer] = n;
  }
  return {
    localSlots,
    ...(p.loop_body_limit_sec === undefined ? {} : { loopBodyLimitSec: Math.min(840, Math.max(1, Math.floor(num(p.loop_body_limit_sec, 'loop_body_limit_sec', 0)))) }),
    remoteEntry: str(p.remote_entry, 'remote_entry'), remoteConfigDir: str(p.remote_config_dir, 'remote_config_dir'), remoteCwd: `$HOME/${DEFAULT_HQ_REPO_SEGMENTS.join('/')}`, // the host's HQ bare repo (the `eln hq seat` layout)
    sshConnectTimeoutSec: num(p.ssh_connect_timeout_sec, 'ssh_connect_timeout_sec', 1), hostsTriedMax: num(p.hosts_tried_max, 'hosts_tried_max', 1),
    waitPollSec: num(p.wait_poll_sec, 'wait_poll_sec', 1), waitMaxMin: num(p.wait_max_min, 'wait_max_min', 0),
    ...(p.relay !== undefined ? { relay: parseRelayPlacement(p.relay) } : {}),
    ...(p.own_login !== undefined ? { ownLogin: parseOwnLogin(p.own_login) } : {}),
  };
}

/** REVIEW-ON-SPOT-VIA-RELAY (pure): the review hosts with the relay hosts added — a relay host already listed keeps its row; one with
 *  no review_cap row takes the relay cap (a spot has no POOL-CAPS row). */
export function withRelayHosts(hosts: readonly PlacementHost[], relayHosts: readonly PlacementHost[], relayCap: number): PlacementHost[] {
  const out = hosts.map(h => {
    const relay = relayHosts.find(r => r.host === h.host);
    return relay ? { ...h, preemptible: h.preemptible || relay.preemptible, cap: h.cap ?? relayCap } : h;
  });
  for (const r of relayHosts) if (!out.some(h => h.host === r.host)) out.push({ ...r, cap: r.cap ?? relayCap });
  return out;
}

export function loadReviewPlacementPolicy(file = REVIEW_HOST_CAPS_POLICY_FILE): ReviewPlacementPolicy {
  return parseReviewPlacementPolicy(withOpsValues('review-host-caps.yaml', parse(readFileSync(file, 'utf8'))));   // CAPACITY-OPS-VALUES: acp_local_slots overlay
}

export interface PlacementHost { readonly preemptible?: boolean; readonly route?: RoutePurpose; readonly host: string; readonly cap: number | null; readonly load1: number | null; readonly ncpu: number | null;
  /** REVIEW-PLACEMENT-SPREAD: review bodies this HQ already placed there and still waits on (load1 lags a burst by a minute). */
  readonly inflight?: number }

export type ReviewPlacement =
  | { readonly kind: 'local'; readonly why: string }
  | { readonly kind: 'remote'; readonly hosts: readonly string[]; readonly why: string; readonly excluded: readonly string[] }
  | { readonly kind: 'wait'; readonly why: string };

/** Where does this review body run? `localCap` = this host's POOL-CAPS review_cap (null = no row / unreadable). */
export function decideReviewPlacement(i: { localHost: string; localCap: number | null; hosts: readonly PlacementHost[]; env: NodeJS.ProcessEnv; hostsTriedMax: number; /** filled by the placement door: the reviews each host can start now (cap, reviews in flight and free RAM) */ starts?: Record<string, number>; ineligibleWhy?: (host: string) => string | undefined }, place = gatePlacement()): ReviewPlacement {
  if (i.env[REVIEW_PLACED_ENV] === '1') return { kind: 'local', why: 'placed here by the caller host' };
  // no row = not governed by the switch (dev machines · test universes) — the old behaviour
  const localWhy = i.ineligibleWhy?.(i.localHost);
  if (i.localCap === null && !localWhy) return { kind: 'local', why: `${i.localHost} has no review_cap row` };
  if (i.localCap !== null && i.localCap > 0 && !localWhy) return { kind: 'local', why: `${i.localHost} review_cap ${i.localCap}` };
  const perCpu = (h: PlacementHost): number => (typeof h.load1 === 'number' && typeof h.ncpu === 'number' && h.ncpu > 0 ? h.load1 / h.ncpu : Number.POSITIVE_INFINITY);
  // REVIEW-PLACEMENT-SPREAD (12-07 01:2x P0): a burst of reviews (REVIEW-LOOP starts 5–6 at once) all read the same load1 and went to
  // the one least-loaded host (minim5 → held at 2.02/cpu while msb1 sat at 0.40). The order adds what this HQ already placed there
  // (inflight ÷ cap) to load ÷ cpu, and a host whose placed reviews fill its review_cap is skipped this round.
  const busy = (h: PlacementHost): number => (h.inflight ?? 0) / (h.cap as number);
  const whyNot = (h: PlacementHost) => {
    if (h.cap === null) return 'review cap unknown';
    if (h.cap <= 0) return 'review cap 0';
    const inflight = h.inflight ?? 0;
    if (inflight >= h.cap) return `cap full ${inflight}/${h.cap}`;
    return i.ineligibleWhy?.(h.host);
  };
  const candidates: PlacementHost[] = [];
  const localReason = i.localCap === 0 ? 'review cap 0' : localWhy ?? `review cap ${i.localCap}`;
  const excluded = [`${i.localHost}: ${localReason}`];
  for (const host of i.hosts) {
    if (host.host === i.localHost) continue;
    const reason = whyNot(host);
    if (reason) excluded.push(`${host.host}: ${reason}`);
    else candidates.push(host);
  }
  candidates.sort((a, b) => (perCpu(a) + busy(a)) - (perCpu(b) + busy(b)) || a.host.localeCompare(b.host));
  const order = place({ kind: 'review-body', purpose: 'review',
    candidates: candidates.map(h => ({ host: h.host, route: h.route, inflight: h.inflight, free: h.cap! - (h.inflight ?? 0) })), ...(i.starts ? { starts: i.starts } : {}) });
  if (!order.length && candidates.length) excluded.push('waiting for guardian capacity');
  const ok = order.slice(0, i.hostsTriedMax);
  for (const host of order.slice(i.hostsTriedMax)) {
    excluded.push(`${host}: not tried (hostsTriedMax ${i.hostsTriedMax})`);
  }
  if (!ok.length) {
    return { kind: 'wait', why: excluded.join(' · ') };
  }
  return { kind: 'remote', hosts: ok, excluded, why: `${i.localHost} → ${ok.join(' > ')} (load and in-flight order)` };
}

/** REVIEW-WAIT-FOR-HOST-ROOM: how many more loop-started review bodies the hosts can take now, by the rule above. A loop body never runs
 *  on this host (`loopBody` → local cap 0), so this host's own cap is no room · an upper bound: whether a host is signed in for the
 *  picked reviewer is still decided when the body starts. */
export function placementRoom(i: { localHost: string; hosts: readonly PlacementHost[] }, place = gatePlacement()): number {
  const starts: Record<string, number> = {};
  const d = decideReviewPlacement({ ...i, localCap: 0, env: {} as NodeJS.ProcessEnv, hostsTriedMax: Number.POSITIVE_INFINITY, starts }, place);
  if (d.kind !== 'remote') return 0;
  return d.hosts.reduce((sum, name) => { const h = i.hosts.find(x => x.host === name); return sum + (starts[name] ?? (h?.cap ?? 0) - (h?.inflight ?? 0)); }, 0);
}

/** PR numbers named by the argv (numbers · #N · PR URLs · comma lists) — the saved review files that travel with the call. */
export function prNumbersOf(prArgs: readonly string[]): number[] {
  const out = new Set<number>();
  for (const a of prArgs) for (const t of String(a).split(/[,\s]+/u)) {
    const m = /(?:^#?|\/pull\/)(\d+)\/?$/u.exec(t.trim());
    if (m) out.add(Number(m[1]));
  }
  return [...out];
}

const q = (s: string): string => `'${s.replace(/'/gu, `'\\''`)}'`;
/** A remote path from the policy keeps `$HOME` expandable (double quotes) and nothing else. */
const rpath = (s: string): string => `"${s.replace(/["\\`]/gu, '\\$&')}"`;

/** The remote command: the same `self review` argv, marked as placed (no second hop), in the policy's checkout and universe. */
export function remoteReviewCommand(p: ReviewPlacementPolicy, reviewArgv: readonly string[], overCapAllow: readonly number[] = [], outbox?: string, brain?: PlacedReviewBrain, slotToken?: string, overCapReasons: Readonly<Record<string, string>> = {}, /** the host's name here, written on the result it returns */ host?: string): string {
  // REVIEW-REMOTE-HQ-VERDICTS: the HQ's own grants travel with the call (the remote never reads its seat-state for them)
  // REVIEW-REMOTE-OUTBOX: the body's ledger rows go to this call's outbox (never the review host's ledgers)
  return `cd ${rpath(p.remoteCwd)} && ${REVIEW_PLACED_ENV}=1${brain ? ` ${REVIEW_BRAIN_ENV}=${q(JSON.stringify(brain))}` : ''}${slotToken ? ` ELANOUS_REVIEW_SLOT_TOKEN=${q(slotToken)}` : ''} ${brain?.reviewer === 'terra' && !brain.relay ? `ELANOUS_CODEX_ACCOUNT=${q(brain.account)} ` : ''}ELANOUS_REVIEW_OVERCAP_ALLOW=${q(overCapAllow.join(','))}${Object.keys(overCapReasons).length ? ` ${REVIEW_OVERCAP_REASONS_ENV}=${q(JSON.stringify(overCapReasons))}` : ''}${outbox ? ` ELANOUS_REVIEW_OUTBOX=${rpath(outbox)}` : ''}${host ? ` ELANOUS_REVIEW_HOST=${q(host)}` : ''} ${rpath(p.remoteEntry)} --config-dir ${rpath(p.remoteConfigDir)} self review ${reviewArgv.map(q).join(' ')}`;
}

/** REVIEW-DELTA-FAIL-BLAMES-REVIEWER ③: a review run's failure that is a real sign-in fault on the host that ran it (the vendor CLI's
 *  own words — 12-11 grok «Authentication required» ×24 · claude-acp «Your Claude session has expired»). Our own placement lines
 *  («not signed-in on <host>» · «failure-streak blocked») are not evidence and never match (hyphenated / no vendor wording). */
export const REVIEW_AUTH_FAILURE_RE = /authentication required|session (?:has )?expired|sign in again|not (?:signed|logged) in\b|\b401\b|unauthori[sz]ed/iu;

/** ssh exit codes that mean «this host could not take it» (not a review result): no connection · no install / not runnable. */
export const hostRefused = (rc: number | null): boolean => rc === null || rc === 255 || rc === 126 || rc === 127;

interface OutboxReviewRun { readonly pr: number; readonly reviewer: Reviewer; readonly runId: string }

type SshResult = { rc: number | null; stdout?: Buffer; /** why there is no result, when it was not the connection */ why?: string };

import { spotDrain, trackSpotBody } from '../worker/spot-park.js';
export interface PlacementRunDeps {
  gateway?(host: string): boolean;
  /** Persist a committed host attempt before any review work is dispatched. */
  recordSelection?(host: string): boolean;
  trackBody?(host: string, outboxId: string, prs: readonly number[]): () => void;
  /** One of the `cap` places of a rented server, held from the choice to the end of the body: a body is only seen in the process table once it runs.
   *  null = every place is taken. Absent = not counted here. */
  claimPlace?(host: string, cap: number): (() => void) | null;
  interrupted?(host: string): boolean;
  place?: ReturnType<typeof gatePlacement>;
  // An in-process transport can complete the remote command asynchronously.
  readonly ssh: (host: string, command: string, opts: { input?: Buffer; capture?: boolean; reviewOutput?: boolean; timeoutMs?: number }) => SshResult | Promise<SshResult>;
  /** REVIEW-ON-SPOT-VIA-RELAY: where a captured relayed body's answer goes when the caller took no stdout (absent = dropped). */
  readonly out?: (stdout: Buffer) => void;
  /** `runId` = this review run's identity (the loop's slot token or this call ⊕ the reviewer) — the PR-head bound counts runs. */
  readonly recordRetryFailure?: (pr: number, head: string, reviewer: Reviewer, reason: string, runId?: string) => void;
  readonly recordFallback?: (input: { prs: readonly number[]; attemptId: string; from: Reviewer; to: Reviewer; reason: string; now: number }) => boolean;
  /** Why this reviewer is out now (its failure-streak line) · true = out with no line · false/null = in. */
  readonly reviewerBlocked?: (reviewer: Reviewer) => boolean | string | null;
  readonly sticky?: {
    policy: () => ReviewMixPolicy;
    read: (pr: number, policy: ReviewMixPolicy, now: number) => StickyReview | undefined;
    authors: (pr: number, policy: ReviewMixPolicy) => readonly string[] | null;
    attemptState: (pr: number, attemptId: string, policy: ReviewMixPolicy, now: Date,
      recover: Parameters<typeof reconcileStickyReassignment>[5]) => ReturnType<typeof reconcileStickyReassignment>;
    record: (pr: number, policy: ReviewMixPolicy, from: Reviewer, to: Reviewer, why: string, now: Date,
      attemptId: string, state: ReassignmentState, remote?: ReassignmentRemote) => boolean;
  };
  /** REVIEW-DELTA-FAIL-BLAMES-REVIEWER ①: this PR head spent its PR-side failures → the reason (no next reviewer) · null = not. */
  readonly prHeadSpent?: (pr: number, head: string) => string | null;
  /** REVIEW-DELTA-FAIL-BLAMES-REVIEWER ③: a review run's outcome on `host` with the brain the door chose → the brain door's receptor
   *  (a real sign-in failure holds that host × provider · a success releases it). */
  readonly reportBrain?: (host: string, brain: BrainChoice & { ok: true }, result: { ok: true } | { ok: false; error: string }) => void;
  readonly isHq?: () => boolean;
  readonly brainChoices?: () => (host: string, reviewer: Reviewer) => BrainChoice;
  /** REVIEW-ON-SPOT-VIA-RELAY: a host with no login for the reviewer may think through the HQ relay — the backend ⊕ URL, or why not.
   *  Absent = no relay (the old behaviour: such a host is out with «no <reviewer> account»). */
  /** `permanent` = the host has its own sign-in too: the relay goes first there (REVIEW-RELAY-ON-PERMANENT). */
  readonly relayFor?: () => (host: string, reviewer: Reviewer) => { backend: string; url: string; permanent?: true } | { refused: string };
  readonly claimLocalAcp?: (slots: number, reviewer?: Reviewer) => (() => void) | null;
  readonly localFiles: (prs: readonly number[]) => Buffer | null;   // tar of the PR's local saved reviews (null = none)
  readonly takeFiles: (tar: Buffer) => void;                        // unpack remote saved reviews here (newer wins)
  readonly hosts: () => { localCap: number | null; hosts: readonly PlacementHost[] };
  /** REVIEW-REMOTE-HQ-VERDICTS: the caller host's OP over-cap allowlist (traffic.json) · null = none readable (no grant). */
  readonly overCapAllow: () => readonly number[] | null;
  /** REVIEW-CAP-REASON-FROM-LEDGER: OP's written reason for an allowed PR. */
  readonly overCapReason?: (pr: number) => string | undefined;
  /** REVIEW-REMOTE-OUTBOX: tar of the caller's ledger rows for these PRs (what the body reads before it writes) · null = none. */
  readonly seedOutbox: (prs: readonly number[]) => Buffer | null | Promise<Buffer | null>;
  /** REVIEW-HEAD-GOES-ALONG: put the PR's head into the repository of a host without a GitHub login, after `seedOutbox` read the PR. Absent = the body asks GitHub. */
  readonly giveHead?: (host: string, pr: number) => Promise<GaveHead>;
  /** Asked when the body is done: false = the branch stands at another head now. A branch that is gone or could not be read is no move. */
  readonly headStands?: (given: GivenHead) => Promise<boolean>;
  /** Append the returned rows to the caller's ledgers (exact-row dedupe · retry-safe) and sign/save the JUD rows here. */
  readonly mergeOutbox: (tar: Buffer, run?: OutboxReviewRun) => Promise<{ appended: Record<string, number>; jud: Array<{ pr: string; ok: boolean; error?: string }> }>;
  readonly callId: () => string;
  /** False means SIGTERM interrupted the poll. */
  readonly sleep: (ms: number) => void | Promise<boolean>;
  readonly now: () => number;
  readonly log: (event: string, data: Record<string, unknown>) => void;
  /** REVIEW-PLACED-FILES-BACK: one caller-visible line «review placement failed: <why>» (live: stderr — the land train's review
   *  port reads it into its hold reason) — a placement failure never vanishes into «no verdict». */
  readonly fail?: (why: string) => void;
}
export const REVIEW_PLACEMENT_FAILED = 'review placement failed';
/** The answer for a review whose branch moved while the server read it. */
export const staleReview = (pr: number, head: string): { rc: number; stdout: Buffer } => ({ rc: 1, stdout: Buffer.from(JSON.stringify({ pr, reviewed: false, stale: true, headCommit: head })) });

/** The argv after `self review` (global options before `self` — e.g. --config-dir — stay with this caller). */
export function selfReviewArgvOf(argv: readonly string[]): string[] {
  for (let i = 0; i < argv.length - 1; i++) if (argv[i] === 'self' && argv[i + 1] === 'review') return argv.slice(i + 2);
  return [];
}

/** Keep Commander options in their original order when splitting a multi-PR call. */
export function selfReviewOptionsOf(argv: readonly string[], values: ReadonlySet<string>, omit?: ReadonlySet<string>): string[] {
  const options: string[] = [];
  for (let index = 0; index < argv.length; index++) {
    const word = argv[index]!;
    if (word === '--') break;
    if (!word.startsWith('--')) continue;
    const value = values.has(word) ? argv[++index] : undefined;
    if (omit?.has(word.split('=', 1)[0]!)) continue;
    options.push(word);
    if (value !== undefined) options.push(value);
  }
  return options;
}

/** REVIEW-PLACED-FILES-BACK (12-06 P0): the remote command that tars the PRs' saved review files back. `find -name` with quoted
 *  patterns, never a bare glob — the hosts' login shell is zsh, whose NOMATCH aborted `ls *-N-*.json *-N.json` whenever ONE
 *  pattern matched nothing (`*-N.json` almost always), so no placed review ever came back: the result stayed on the remote,
 *  the HQ train read «no clearing review» and parked 20 PRs every backoff while a re-placed review answered «already stored». */
export function filesBackCommand(remoteDir: string, prs: readonly number[]): string {
  const names = prs.flatMap(n => [`-name '*-${n}-*.json'`, `-name '*-${n}.json'`]).join(' -o ');
  return `cd ${rpath(remoteDir)} 2>/dev/null && find . -maxdepth 1 -type f \\( ${names} \\) 2>/dev/null | sed 's|^\\./||' | tar -cf - -T - 2>/dev/null; true`;
}

export function reviewResultsFromStdout(stdout: Buffer): Record<string, unknown>[] {
  const last = stdout.toString('utf8').trim().split('\n').at(-1);
  if (!last) return [];
  try {
    const parsed: unknown = JSON.parse(last);
    const rows = Array.isArray(parsed) ? parsed : [parsed];
    return rows.filter((row): row is Record<string, unknown> => !!row && typeof row === 'object' && !Array.isArray(row));
  } catch { return []; }
}

interface LocalReviewOutcome {
  readonly failed: number;
  readonly results: readonly Record<string, unknown>[];
  /** The caller already took these results (an unstructured run): observe them (failure row · brain door) — no next reviewer. */
  readonly final?: boolean;
}

function explicitlyNamedReviewer(argv: readonly string[], policy: ReviewMixPolicy): Reviewer | null {
  const { values } = parseArgs({
    args: [...argv],
    strict: false,
    options: {
      acp: { type: 'boolean' },
      'acp-backend': { type: 'string' },
      'acp-model': { type: 'string' },
      model: { type: 'string' },
    },
  });
  const valueOf = (name: string) => {
    const value = values[name];
    return typeof value === 'string' ? value : undefined;
  };
  return explicitReviewerOf({
    acp: values.acp === true, acpBackend: valueOf('acp-backend'), acpModel: valueOf('acp-model'), model: valueOf('model'),
  }, policy, reviewer => {
    try { return reviewerModel(reviewer, policy); } catch { return null; }
  });
}

/** Run the review where the switch says. Returns null = run it here (local) · a number = the exit code of the placed run. */
export async function placeSelfReview(i: { localHost: string; reviewArgv: readonly string[]; prArgs: readonly string[]; env: NodeJS.ProcessEnv; policy: ReviewPlacementPolicy;
  loopBody?: (host: string, command: string, outbox: string, canRetry: boolean, stands: () => Promise<boolean>) => Promise<SshResult>;
  brain?: ReviewBrainRequest; runLocal?: (brain: PlacedReviewBrain) => Promise<number | LocalReviewOutcome>;
  takeResults?: (results: readonly Record<string, unknown>[]) => void;
  takeStdout?: (stdout: Buffer) => void;
  remoteArgv?: (brain: PlacedReviewBrain) => readonly string[];
}, d: PlacementRunDeps): Promise<number | null> {
  const t0 = d.now(); const prs = prNumbersOf(i.prArgs);
  // REVIEW-DELTA-FAIL-BLAMES-REVIEWER ①: one id per call (the review loop's slot token when it spawned us) — ⊕ reviewer = one run
  const callRun = i.env.ELANOUS_REVIEW_SLOT_TOKEN?.trim() || d.callId();
  const remoteDir = `${i.policy.remoteConfigDir}/review-results`;
  const back = filesBackCommand(remoteDir, prs);
  let reviewer = i.brain?.reviewer;
  const callerPin = i.env.ELANOUS_CODEX_ACCOUNT;
  if (reviewer && callerPin) d.log('caller-pin-ignored', { account: callerPin, why: `caller-pin-ignored: ${callerPin}`, prs });
  let fallback: string | undefined;
  let expectedHead = i.loopBody ? i.env.ELANOUS_REVIEW_LOOP_HEAD : undefined;
  const tried = new Set<Reviewer>();
  let decision = i.brain?.decision;
  const pr = prs.length === 1 ? prs[0] : undefined;
  const placementMix = decision?.mix;
  const sticky = placementMix && pr !== undefined ? d.sticky : undefined;
  const policyMix = sticky?.policy();
  // The loop's reviewer flags carry a mix pick to the child. Only manual reviewer flags opt out of the PR pin.
  const loopMix = i.env[REVIEW_LOOP_MIX_ENV] === '1' && Boolean(i.env.ELANOUS_REVIEW_SLOT_TOKEN?.trim());
  const independencePolicy = policyMix && decision && placementMix ? { ...policyMix, mix: placementMix,
    whenBlocked: [...decision.order, ...decision.fallback].filter(r => weightOf(placementMix, r) === 0) } : undefined;
  const stickyPolicy = independencePolicy && (loopMix || explicitlyNamedReviewer(i.reviewArgv, independencePolicy) === null)
    ? independencePolicy : undefined;
  const outboxPath = (id: string) => `${i.policy.remoteConfigDir}/review-outbox/${id}`;
  const outboxBackCommand = (outbox: string) => `cd ${rpath(outbox)} 2>/dev/null && tar -cf - . 2>/dev/null`;
  if (sticky && stickyPolicy?.stickyReassign && pr !== undefined) {
    const state = await sticky.attemptState(pr, callRun, stickyPolicy, new Date(t0), async ({ host, outboxId }, { attemptId, reviewer }) => {
      // These fields come from the ledger. Accept only host names and a single outbox directory name.
      if (!/^[a-z0-9][a-z0-9.-]*$/iu.test(host) || !/^[a-z0-9][a-z0-9-]*$/iu.test(outboxId)) return;
      if (d.gateway?.(host)) return;
      const outbox = outboxPath(outboxId);
      const timeoutMs = i.policy.sshConnectTimeoutSec * 1000;
      try {
        const rows = await d.ssh(host, outboxBackCommand(outbox), { capture: true, timeoutMs });
        if (rows.rc !== 0 || !rows.stdout?.length) {
          d.log('reassignment-outbox-unavailable', { pr, host, outboxId, rc: rows.rc });
          return;
        }
        const merged = await d.mergeOutbox(rows.stdout, { pr, reviewer, runId: `${attemptId}#${reviewer}` });
        d.log('reassignment-outbox-recovered', { pr, host, outboxId, appended: merged.appended, jud: merged.jud });
        const files = await d.ssh(host, back, { capture: true, timeoutMs });
        if (files.stdout?.length) d.takeFiles(files.stdout);
      } catch (error) {
        d.log('reassignment-outbox-recovery-failed', { pr, host, outboxId, error: String(error).slice(0, 160) });
      }
    });
    if (state) {
      if (typeof state !== 'string') {
        const entry = projectReviewLedger([state]).entries.get(state.subject);
        if (entry) {
          const result = {
            ...projectLegacyReviewResult(entry),
            ...(entry.failureReason ? { failureReason: entry.failureReason } : {}),
            ...(state.meta?.refused ? { refusal: state.meta.refused } : {}),
          };
          const rc = entry.reviewed && !entry.failed ? 0 : 1;
          d.log('reassignment-replay', { pr, attemptId: callRun, runId: state.meta?.runId, rc, verdict: entry.verdict });
          if (i.takeResults) i.takeResults([result]);
          else (i.takeStdout ?? d.out)?.(Buffer.from(JSON.stringify(result) + '\n'));
          return rc;
        }
      }
      const status = state === 'started' || state === 'pending' ? 'in progress' : typeof state === 'string' ? state : 'unreadable';
      d.log('reassignment-replay', { pr, attemptId: callRun, state: status });
      d.fail?.(`#${pr}: reviewer reassignment attempt ${callRun} is ${status} · no redispatch`);
      return EX_TEMPFAIL;
    }
  }
  const pin = sticky && stickyPolicy && pr !== undefined ? sticky.read(pr, stickyPolicy, d.now()) : undefined;
  let reassignmentWhy: string | undefined;
  let recordedReviewer = pin?.reviewer;
  const fallbackReasons: string[] = [];
  let dispatchRefused = false;
  // Host selection can fall through to a different reviewer even on a first review or explicit pick.
  if (sticky && independencePolicy && pr !== undefined && decision) {
    const families = sticky.authors(pr, independencePolicy);
    if (families === null) {
      d.fail?.(`#${pr}: author families unavailable for review placement`);
      return EX_TEMPFAIL;
    }
    // Preserve upstream blocks and intersect the independent, PR-specific choice with live host supply below.
    const next = decideReviewer({ pr, policy: independencePolicy, ...(pin ? { stickyReview: pin } : {}), authorFamilies: families, signals: null });
    const upstreamBlocks = decision.blocked;
    const allowed = (r: Reviewer) => !upstreamBlocks[r];
    decision = { ...next, order: next.order.filter(allowed), fallback: next.fallback.filter(allowed),
      blocked: { ...next.blocked, ...upstreamBlocks } };
    if (pin) {
      // REVIEW-BODY-TIME-LIMIT: `next` includes the sticky failure state and
      // has already selected the replacement when the pin is out. The pin is
      // the prior assignment, not permission to restore the old reviewer.
      reviewer = next.reviewer ?? pin.reviewer;
      reassignmentWhy = weightOf(independencePolicy.mix, pin.reviewer) === 0 ? 'weight 0'
        : decision.blocked[pin.reviewer] ?? pin.failing[pin.reviewer];
    }
  }
  const reserveReassignment = (brain: PlacedReviewBrain, remote?: ReassignmentRemote) => {
    if (!recordedReviewer || !sticky || !stickyPolicy || pr === undefined || brain.reviewer === recordedReviewer) return undefined;
    if (!reassignmentWhy && !dispatchRefused) return undefined;
    const from = recordedReviewer;
    const why = [reassignmentWhy, ...fallbackReasons].filter(Boolean).join(' · ');
    const write = (state: ReassignmentState) => {
      const ok = sticky.record(pr, stickyPolicy, from, brain.reviewer, why, new Date(d.now()), callRun, state, state === 'pending' ? remote : undefined);
      d.log(ok ? (state === 'started' ? 'reviewer-reassigned' : 'reviewer-reassignment-attempt') : 'reviewer-reassignment-write-failed',
        { pr, from, reviewer: brain.reviewer, why, attemptId: callRun, state });
      if (!ok) d.fail?.(`#${pr}: reviewer reassignment ${from}→${brain.reviewer} could not record ${state} for ${callRun}`);
      return ok;
    };
    if (!write('pending')) return false;
    return (state: 'started' | 'refused') => {
      if (!write(state)) return false;
      if (state === 'started') recordedReviewer = brain.reviewer;
      return true;
    };
  };
  const order = decision ? [...decision.order, ...decision.fallback] : [];
  // REVIEW-BUSY-NOT-LIMITED (12-09 06:2x 실측): one review-loop tick dispatched 8 terra PRs; the HQ terra lane holds 2. The other six
  //   found «no local terra slot» → claude-acp (quota hold · «not signed-in on mshq») → grok (#44408 · #44478) while the codex accounts
  //   had room. A busy half is not a limited half: before the mix's last resort (a `fallback` reviewer · grok) runs, the call goes
  //   back to the busy lane and waits for its slot (poll · bounded by wait_max_min). Busy → the OTHER half stays allowed (12-07 scene).
  let busyLane: Reviewer | undefined;
  let busySince: number | undefined;
  let busyWaitEnded = false;
  const waitBusy = async (next: Reviewer): Promise<boolean> => {
    if (!busyLane || !decision || decision.order.includes(next) || !decision.fallback.includes(next)) return false;
    if (d.now() - (busySince ??= d.now()) >= i.policy.waitMaxMin * 60_000) return false;
    const busyWhy = `${i.localHost}: local ${busyLane} slots busy — busy is not limited · waits for the slot before ${next}`;
    if (reviewer) tried.add(reviewer);
    tried.delete(busyLane);
    reviewer = busyLane;
    d.log('wait', { why: busyWhy, pollSec: i.policy.waitPollSec, prs, reviewer });
    if (await d.sleep(i.policy.waitPollSec * 1000) === false) {
      d.log('wait-interrupted', { prs, why: busyWhy });
      d.fail?.(`interrupted by SIGTERM · ${busyWhy}`);
      busyWaitEnded = true;
      return false;
    }
    return true;
  };
  let overloadExcluded: unknown = [];
  if (loopMix && i.loopBody) {
    try { overloadExcluded = JSON.parse(i.env.ELANOUS_REVIEW_OVERLOAD_EXCLUDED ?? '[]'); } catch { overloadExcluded = []; }
  }
  const overloaded = new Set(Array.isArray(overloadExcluded) ? overloadExcluded.filter((r): r is string => typeof r === 'string') : []);
  const blocked = (candidate: Reviewer) => {
    if (overloaded.has(candidate)) return 'overloaded at this PR head';
    const family = independencePolicy?.independence?.reviewerFamily[candidate];
    if (family && decision?.authorFamilies?.includes(family)) return `independence: author ${family}`;
    if (decision?.blocked[candidate]) return decision.blocked[candidate];
    const b = d.reviewerBlocked?.(candidate);
    return typeof b === 'string' && b ? b : b ? 'recent review failures' : undefined;
  };
  if (pin && overloaded.has(pin.reviewer)) reassignmentWhy = 'overloaded at this PR head';
  if (pin && (reassignmentWhy === 'weight 0' || overloaded.has(pin.reviewer))) {
    reviewer = order.find(candidate => candidate !== pin.reviewer && !blocked(candidate)) ?? pin.reviewer;
    fallback = reviewer !== pin.reviewer ? `${pin.reviewer} blocked: ${reassignmentWhy}` : undefined;
  }
  const placementFailures: string[] = [];
  const nextReviewer = () => order.find(candidate =>
    candidate !== reviewer && !tried.has(candidate) && !blocked(candidate));
  const advance = (next: Reviewer, reason: string, refusedDispatch = false) => {
    const from = reviewer;
    if (from && d.recordFallback && !d.recordFallback({ prs, attemptId: callRun, from, to: next, reason: redactSecretText(reason).slice(0, 400), now: d.now() })) {
      d.log('fallback-ledger-write-failed', { prs, from, reviewer: next });
      d.fail?.('review fallback ledger write failed');
      return false;
    }
    if (from) tried.add(from);
    if (pin && !refusedDispatch && (from !== pin.reviewer || !reassignmentWhy)) fallbackReasons.push(reason);
    fallback = reason;
    reviewer = next;
    d.log('fallback', { prs, from, reviewer, fallback });
    return true;
  };
  // A failed review result → its failure row (the reason the PR-head bound and the streak read) · null = not a recordable failure.
  const failureOf = (rc: number, results: readonly Record<string, unknown>[]): { pr: number; head: string; reason: string } | null => {
    const result = results[0];
    const [pr] = prs;
    if (!rc || !reviewer || !result || pr === undefined || (result.reviewed === true && result.invalid !== true) ||
        result.refusal || result.stale === true || typeof result.headCommit !== 'string') return null;
    const reason = redactSecretText(result.invalid === true ? `invalid-${String(result.invalidReason ?? 'unspecified')}`
      : String(result.failureReason ?? result.error ?? 'reviewed=false')).slice(0, 400); // 출처: #43690 · same reason limit as the CLI mix.
    return { pr, head: expectedHead ?? result.headCommit, reason };
  };
  const retryAfter = (rc: number, results: readonly Record<string, unknown>[]) => {
    const failure = failureOf(rc, results);
    if (!failure || !reviewer) return false;
    expectedHead ??= failure.head;
    const { pr, reason } = failure;
    // REVIEW-DELTA-FAIL-BLAMES-REVIEWER ①: the row is written even when no reviewer is left — the PR-head bound counts every run.
    d.recordRetryFailure?.(pr, expectedHead, reviewer, reason, `${callRun}#${reviewer}`);
    if (sticky && stickyPolicy && pin?.reviewer === reviewer) {
      reassignmentWhy ??= sticky.read(pr, stickyPolicy, d.now())?.failing[reviewer];
    }
    const next = nextReviewer();
    if (!next) return false;
    // REVIEW-DELTA-FAIL-BLAMES-REVIEWER ①: a PR-side failure follows the PR to the next reviewer only while its head has retries
    //   left — spent → this call ends with the failure (no reviewer burned on a diff no reviewer can assess).
    const spent = d.prHeadSpent?.(pr, expectedHead);
    if (spent) { d.log('pr-head-retry-spent', { prs, reviewer, head: expectedHead, why: spent }); return false; }
    return advance(next, `${reviewer} review failed: ${reason}`);
  };
  // REVIEW-DELTA-FAIL-BLAMES-REVIEWER ③: a real sign-in failure (Authentication required · session expired · not logged in) is the
  //   host's fault, not the PR's or the mix's — fed back to the brain door so that host × provider is HELD until a sign-in or a
  //   success (brain-door.yaml host_scoped auth/expired) · a reviewed result reports ok (releases it).
  const feedBrain = (host: string, results: readonly Record<string, unknown>[]) => {
    if (!reviewer || !d.reportBrain) return;
    const v = verdictsNow.get(host);
    if (!v?.ok) return;
    const r = results[0];
    if (!r) return;
    if (r.reviewed === true && r.invalid !== true) { d.reportBrain(host, v, { ok: true }); return; }
    const why = String(r.failureReason ?? r.error ?? '');
    if (REVIEW_AUTH_FAILURE_RE.test(why)) {
      d.log('brain-auth-held', { host, reviewer, account: v.account, why: why.slice(0, 160), prs });
      d.reportBrain(host, v, { ok: false, error: redactSecretText(why).slice(0, 300) });
    }
  };
  let verdictsNow = new Map<string, BrainChoice>();
  // An unstructured run (the caller took its results): its failure row still lands — no next reviewer.
  const observeFinal = (rc: number, results: readonly Record<string, unknown>[]) => {
    const failure = failureOf(rc, results);
    if (failure && reviewer) d.recordRetryFailure?.(failure.pr, failure.head, reviewer, failure.reason, `${callRun}#${reviewer}`);
  };
  const runLocal = async (brain: PlacedReviewBrain) => {
    const handoff = reserveReassignment(brain);
    if (handoff === false || (handoff && !handoff('started'))) return EX_TEMPFAIL;
    const outcome = await i.runLocal!(brain);
    if (typeof outcome === 'number') return outcome;
    feedBrain(i.localHost, outcome.results);
    const code = outcome.failed ? 1 : 0;
    if (outcome.final) { observeFinal(code, outcome.results); return code; }
    if (retryAfter(code, outcome.results)) return null;
    i.takeResults?.(outcome.results);
    return code;
  };
  const lostBodies = new Set<string>();
  /** Servers that could not take the head of this PR: not asked again in this call. */
  const withoutHead = new Set<string>();
  /** Permanent hosts whose relayed turn was refused in this call: they think with their own sign-in now. */
  const relayRefused = new Set<string>();
  let stayOn: string | undefined;
  review: for (let round = 0; ; round++) {
    const facts = d.hosts();
    const blockedWhy = reviewer && blocked(reviewer);
    if (pin && reviewer === pin.reviewer && blockedWhy) reassignmentWhy ??= blockedWhy;
    const relayRequired = (host: string) => facts.hosts.some(h => h.host === host && h.preemptible === true);
    const choices = reviewer && !blockedWhy ? d.brainChoices?.() : undefined;
    const verdicts = new Map<string, BrainChoice>();
    verdictsNow = verdicts;
    if (reviewer && choices) {
      for (const host of new Set([i.localHost, ...facts.hosts.map(h => h.host)])) {
        if (!relayRequired(host)) verdicts.set(host, choices(host, reviewer));
      }
    }
    // SPOT-REVIEW-BODY-CAPS: preemptible bodies always use the relay, even with a stale local login.
    const relayAsk = reviewer && !blockedWhy ? d.relayFor?.() : undefined;
    const relays = new Map<string, { backend: string; url: string; permanent?: true } | { refused: string }>();
    if (reviewer && relayAsk) {
      for (const { host } of facts.hosts) {
        if (host === i.localHost || relayRefused.has(host)) continue;
        const v = verdicts.get(host), own = !relayRequired(host) && !!(v?.ok && v.account);
        const relay = relayAsk(host, reviewer);
        // The share is counted from the processes of the caller, so only HQ, the one place that starts them for all, may use it.
        if ('backend' in relay && relay.permanent && !d.isHq?.()) { if (!own) relays.set(host, { refused: `${host} is a permanent host: only HQ places relayed reviews there` }); }
        else if (!own || ('backend' in relay && relay.permanent)) relays.set(host, relay);
      }
    }
    const relayOn = (host: string) => { const r = relays.get(host); return r && 'backend' in r ? r : undefined; };
    const accountOn = (host: string) => {
      const verdict = verdicts.get(host);
      if (relayRequired(host)) return relayOn(host) ? RELAY_REVIEW_ACCOUNT : undefined;
      return relayOn(host) ? RELAY_REVIEW_ACCOUNT : verdict?.ok ? verdict.account ?? undefined : undefined;
    };
    const brainOn = (host: string): PlacedReviewBrain | undefined => {
      const account = accountOn(host);
      const relay = relayOn(host);
      return reviewer && account ? { reviewer, account, runId: `${callRun}#${reviewer}`, ...(relay && account === RELAY_REVIEW_ACCOUNT ? { relay } : {}), ...(fallback ? { fallback } : {}),
        ...(expectedHead ? { expectedHead } : {}),
        ...(decision ? { decision: { primary: decision.primary, fingerprint: decision.fingerprint } } : {}) } : undefined;
    };
    const localBrain = brainOn(i.localHost);
    // REVIEW-TERRA-LOCAL-SLOT: the bounded HQ lane is per reviewer (review-host-caps.yaml placement.acp_local_slots) — claude-acp
    // since #43687 · terra since 12-09 (the codex accounts with room were signed in on the HQ only).
    const localSlots = reviewer ? i.policy.localSlots?.[reviewer] ?? 0 : 0; // REVIEW-NO-HARDCODED-REVIEWERS B4: per reviewer only (the claude-acp alias field is gone)
    const acpException = facts.localCap === 0 && localSlots > 0 && d.isHq?.();
    const noBrainWhy = (host: string) => {
      if (!reviewer || accountOn(host)) return undefined;
      // REVIEW-DELTA-FAIL-BLAMES-REVIEWER ②: a blocked reviewer is not «no account» — name the block itself
      if (blockedWhy) return `${reviewer} blocked: ${blockedWhy}`;
      const verdict = verdicts.get(host);
      const reason = blockedWhy ?? (verdict && !verdict.ok ? verdict.refused : undefined);
      const relay = relays.get(host);
      const relayWhy = relay && 'refused' in relay ? ` · no relay: ${relay.refused}` : '';
      return `no ${reviewer} account${reason ? `: ${reason}` : ''}${relayWhy}`;
    };
    const place = (hosts: typeof facts.hosts, localCap: number | null) => decideReviewPlacement({ localHost: i.localHost, localCap,
      hosts: hosts.filter(h => !lostBodies.has(h.host) && !withoutHead.has(h.host)),
      env: i.env, hostsTriedMax: i.policy.hostsTriedMax, ineligibleWhy: noBrainWhy }, d.place);
    // After a refused relay turn the same host goes first, with its own sign-in; the others only when it has no room now.
    const same = stayOn ? place(facts.hosts.filter(h => h.host === stayOn), 0) : undefined;
    stayOn = undefined;
    const placed = same?.kind === 'remote' ? same : place(facts.hosts, i.loopBody ? 0 : facts.localCap);
    if (round === 0 || decision || placed.kind !== 'wait') d.log('decision', { kind: placed.kind, why: placed.why, round, prs, reviewer, fallback });
    if (placed.kind === 'local') {
      if (i.loopBody) return EX_TEMPFAIL;
      if (!localBrain || !i.runLocal) return null;
      if (i.env[REVIEW_PLACED_ENV] !== '1' && d.recordSelection?.(i.localHost) === false) return EX_TEMPFAIL;
      const code = await runLocal(localBrain);
      if (code === null) continue;
      return code;
    }
    const refusals: string[] = [], taken: string[] = [];
    let preflightRefusals = 0;
    if (placed.kind === 'remote') {
      for (const host of placed.hosts) {
        const brain = brainOn(host);
        if (d.gateway?.(host)) {
          if (!brain?.relay || !i.runLocal || !i.policy.loopBodyLimitSec) continue;
          if (d.recordSelection?.(host) === false) return EX_TEMPFAIL;
          // HQ owns the diff, sticky decision and publication. Only the rendered turn leaves HQ.
          const code = await runLocal({ ...brain, pull: { host, budget: i.policy.loopBodyLimitSec * 1000 } });
          if (code === null) continue review;
          return code;
        }
        const cap = relayRequired(host) ? facts.hosts.find(h => h.host === host)?.cap ?? 0 : 0;
        const leave = cap > 0 ? d.claimPlace?.(host, cap) : undefined;
        if (leave === null) { taken.push(`${host}: cap full, a review that starts now has the last place`); continue; }
        using _place = { [Symbol.dispose]: () => leave?.() };
        if (d.recordSelection?.(host) === false) return EX_TEMPFAIL;
        // This separate SSH command cannot start a review. A 127 here is safe to
        // distinguish from a 127 returned by the review itself after it started.
        if (!i.loopBody && acpException && localBrain && i.runLocal) {
          const probe = await d.ssh(host, `cd ${rpath(i.policy.remoteCwd)} && if test -x ${rpath(i.policy.remoteEntry)}; then exit 0; else exit 127; fi`, { timeoutMs: i.policy.sshConnectTimeoutSec * 1000 });
          if (probe.rc !== 0) {
            if (probe.rc === 127) preflightRefusals++;
            refusals.push(`${host}: preflight ${probe.rc ?? 'unavailable'}`);
            d.log('host-refused', { host, rc: probe.rc, reviewer, prs, why: 'remote executable preflight' });
            continue;
          }
        }
        const outboxId = d.callId();
        const outbox = outboxPath(outboxId);
        const handoff = brain && reserveReassignment(brain, { host, outboxId });
        if (handoff === false) return EX_TEMPFAIL;
        const files = prs.length ? d.localFiles(prs) : null;
        const sent = files ? await d.ssh(host, `mkdir -p ${rpath(remoteDir)} && tar -C ${rpath(remoteDir)} -xf - --keep-newer-files 2>/dev/null`, { input: files }) : undefined;
        const allow = (d.overCapAllow() ?? []).filter(n => prs.includes(n));
        const allowReasons = Object.fromEntries(allow.flatMap(n => { const why = d.overCapReason?.(n); return why ? [[String(n), why]] : []; }));
        // REVIEW-REMOTE-OUTBOX: a per-call outbox seeded with the caller's rows for these PRs
        const seed = await d.seedOutbox(prs);
        // REVIEW-HEAD-GOES-ALONG: a rented server has no GitHub login. It gets the head before the body starts, or it does not get the review.
        const gave = relayRequired(host) && pr !== undefined ? await d.giveHead?.(host, pr) : undefined;
        if (gave && !gave.ok) {
          if (handoff && !handoff('refused')) return EX_TEMPFAIL;
          if (gave.at === 'head') { d.log('head-not-given', { host, prs, why: gave.why }); d.fail?.(gave.why); return EX_TEMPFAIL; }
          const why = `this host could not take the head: ${gave.why}`;
          withoutHead.add(host);
          refusals.push(`${host}: ${why}`);
          if (pin && brain) { dispatchRefused = true; fallbackReasons.push(`${brain.reviewer} dispatch refused on ${host}: ${why}`); }
          d.log('host-refused', { host, rc: null, reviewer, prs, why });
          continue;
        }
        const given = gave?.given;
        const giveFile = given ? ` && mkdir -p ${rpath(`${outbox}/pr-view`)} && printf '%s' ${q(JSON.stringify(given))} > ${rpath(givenHeadFile(outbox, given.pr))}` : '';
        const stands = async () => !given || !d.headStands || await d.headStands(given);
        const stageRows = rpath(`${outbox}/${OUTBOX_LEDGERS[0]}`);
        // Capture the seed boundary before the remote body can append any result rows.
        const markSeed = handoff
          ? ` && (if test -f ${stageRows}; then wc -l < ${stageRows}; else printf '0\n'; fi) > ${rpath(`${outbox}/${OUTBOX_SEED_LINES}`)}`
          : '';
        const seeded = await d.ssh(host, `mkdir -p ${rpath(outbox)}${seed ? ` && tar -C ${rpath(outbox)} -xf -` : ''}${giveFile}${markSeed}`, seed ? { input: seed } : {});
        if (brain) d.log('dispatch', { host, reviewer, account: brain.account, ...(brain.relay ? { relayed: true, relayBackend: brain.relay.backend } : {}), fallback, prs });
        const argv = brain && i.remoteArgv ? i.remoteArgv(brain) : i.reviewArgv;
        const structured = Boolean(i.brain?.decision && i.takeResults);
        // REVIEW-ON-SPOT-VIA-RELAY: a relayed body always answers in JSON (captured) — an explicit-reviewer placement (no decision)
        //   must still read the relay refusal and end «retry wait», never a reviewer failure.
        // REVIEW-DELTA-FAIL-BLAMES-REVIEWER ③: an explicit `--json` caller is unstructured (it takes stdout itself), but still
        //   needs capture so its failure row reaches the brain door and the caller. `takeResults` is the only structured marker.
        const relayJson = Boolean(brain?.relay) && !structured;
        const userJson = argv.includes('--json');
        const wantJson = structured || relayJson || userJson;
        const command = remoteReviewCommand(i.policy, wantJson && !userJson ? [...argv, '--json'] : argv, allow, outbox, brain, i.env.ELANOUS_REVIEW_SLOT_TOKEN, allowReasons, host);
        const done = d.trackBody?.(host, outboxId, prs);
        const run = async () => i.loopBody
          ? (sent && sent.rc !== 0 || seeded.rc !== 0) ? { rc: null } : await i.loopBody(host, command, outbox, !lostBodies.size && placed.hosts.length > 1, stands)
          : await d.ssh(host, command, wantJson || i.takeStdout ? { capture: true, reviewOutput: true } : {});
        let r: SshResult = await run().finally(done);
        const interrupted = d.interrupted?.(host);
        if (interrupted && r.rc !== 0) {
          lostBodies.add(host);
          d.log('body-infra', { host, outboxId, prs, outcome: 'infra-retry', partial: true });
          if (handoff && !handoff('started')) return EX_TEMPFAIL;
          if (lostBodies.size >= 2) return EX_TEMPFAIL;
          continue;
        }
        if (hostRefused(r.rc)) {
          const why = r.why ?? `ssh ${r.rc ?? 'unavailable'}`;
          refusals.push(`${host}: ${why}`);
          if (pin && brain) {
            dispatchRefused = true;
            fallbackReasons.push(`${brain.reviewer} dispatch refused on ${host}: ${why}`);
          }
          d.log('host-refused', { host, rc: r.rc, reviewer, prs, why });
          if (i.loopBody) {
            lostBodies.add(host);
            d.log('body-infra', { host, outboxId, prs, why });
          } else await d.ssh(host, `rm -rf ${rpath(outbox)}`, {});
          if (handoff && !handoff('refused')) return EX_TEMPFAIL;
          if (lostBodies.size >= 2) return EX_TEMPFAIL;
          continue;
        }
        // Its rows say which head they are about and stay true; the saved review of a head that is gone does not come back.
        const moved = !i.loopBody && given !== undefined && !await stands();
        if (moved && given) { r = staleReview(given.pr, given.head); d.log('head-moved', { host, prs, head: given.head }); d.fail?.(`PR ${given.pr} moved while ${host} reviewed ${given.head.slice(0, 12)}`); }
        const results = wantJson && r.stdout ? reviewResultsFromStdout(r.stdout) : [];
        const relayCode = brain?.relay && r.rc ? (results[0]?.refusal === RELAY_REVIEW_REFUSAL ? String(results[0]?.relayCode ?? 'refused')
          : relayFailureCode(results[0]?.failureReason ?? results[0]?.error)) : null;
        // Record the started reviewer before importing its result, which could otherwise change the ledger pin.
        if (handoff && !handoff(relayCode ? 'refused' : 'started')) {
          d.log('outbox-retained', { host, outbox, reviewer, prs, why: 'reassignment write failed' });
          return EX_TEMPFAIL;
        }
        if (!i.loopBody && prs.length && !moved) {
          const got = await d.ssh(host, back, { capture: true });
          if (got.stdout && got.stdout.length > 0) {
            try { d.takeFiles(got.stdout); } catch (e) {
              d.log('files-back-failed', { host, error: String(e).slice(0, 160) });
              if (relayRequired(host)) {
                d.log('outbox-retained', { host, outbox, why: 'review files could not be imported' });
                return EX_TEMPFAIL;
              }
              d.fail?.(`review files from ${host} could not be unpacked here (${String(e).slice(0, 120)})`);
            }
          } else {
            if (relayRequired(host) && !relayCode) {
              d.log('outbox-retained', { host, outbox, why: 'review files missing' });
              return EX_TEMPFAIL;
            }
            d.fail?.(`no review file came back from ${host} (remote rc ${r.rc})`);
          }
        }
        const rc = r.rc ?? 1;
        // REVIEW-COMES-HOME: the rows of every finished body come back before its copy goes (1 Jan: two reviews of a rented server ended without a row at
        // headquarters). An explicit brain caller already holds its answer through stdout (`--json` / `takeStdout`), so for it a failed fetch keeps the
        // copy and the answer; structured and legacy calls end with a hard failure, because the ledger is part of their success.
        let kept = false;
        {
          try {
            const rows = await d.ssh(host, outboxBackCommand(outbox), { capture: true });
            // A failed or empty fetch is not a merged ledger. Deleting the outbox here would drop this run's rows, so keep it and refuse success.
            if (rows.rc !== 0 || !rows.stdout?.length) throw new Error(`Outbox fetch failed (rc ${rows.rc}, bytes ${rows.stdout?.length ?? 0})`);
            const run = handoff && brain?.runId && pr !== undefined ? { pr, reviewer: brain.reviewer, runId: brain.runId } : undefined;
            const m = await d.mergeOutbox(rows.stdout, run);
            d.log('outbox-merged', { host, appended: m.appended, jud: m.jud });
            if (m.jud.some(j => !j.ok)) throw new Error('Outbox verdict save failed');
          } catch (error) {
            d.log('outbox-retained', { host, outbox, reviewer, prs, why: String(error).slice(0, 160) });
            if (structured || !i.brain) return EX_TEMPFAIL;
            kept = true;
          }
        }
        if (!kept) await d.ssh(host, `rm -rf ${rpath(outbox)}`, {});
        d.log('done', { host, rc, ms: d.now() - t0 });
        // REVIEW-ON-SPOT-VIA-RELAY: the relay refused or dropped the turn — not this reviewer's failure (no failure row · no next
        //   reviewer): the call ends «retry wait» (EX_TEMPFAIL) and its caller places it again.
        if (brain?.relay && relayCode) {
          const why = `${RELAY_REVIEW_REFUSAL}: hq:${brain.relay.backend} ${relayCode} on ${host} — retry wait`;
          d.log('relay-retry-wait', { host, reviewer, relayBackend: brain.relay.backend, relayCode, prs });
          // A permanent host still has its own sign-in: this call goes on with it instead of coming back later.
          const own = verdicts.get(host);
          if (brain.relay.permanent && own?.ok && own.account) { relayRefused.add(host); stayOn = host; continue review; }
          d.fail?.(why);
          return EX_TEMPFAIL;
        }
        if (structured) {
          feedBrain(host, results);
          if (retryAfter(rc, results)) continue review;
          i.takeResults?.(results);
        } else if (r.stdout) {
          // REVIEW-DELTA-FAIL-BLAMES-REVIEWER ①③: an unstructured remote run (explicit reviewer · `--json` caller) is observed too
          const seen = reviewResultsFromStdout(r.stdout);
          feedBrain(host, seen);
          observeFinal(rc, seen);
          if (i.takeStdout) i.takeStdout(r.stdout);
          else if (relayJson && !userJson) d.out?.(r.stdout); // the caller streamed no output of its own — hand back what the body said
        }
        return rc;
      }
    }
    // Prefer a registry-selected body, including credential-less relay bodies, over
    // the bounded HQ lane. If none can be reached, retain the existing HQ lane.
    // Never replay after an ambiguous body execution or an unknown probe result.
    if (!i.loopBody && (placed.kind === 'wait' || placed.kind === 'remote' && preflightRefusals + taken.length === placed.hosts.length) && acpException && localBrain && i.runLocal) {
      const release = d.claimLocalAcp?.(localSlots, reviewer);
      if (release) {
        d.log('decision', { kind: 'local', host: i.localHost, reviewer, account: localBrain.account, why: `local ${reviewer} slot`, prs });
        try {
          if (d.recordSelection?.(i.localHost) === false) return EX_TEMPFAIL;
          const code = await runLocal(localBrain);
          if (code === null) continue;
          return code;
        } finally { release(); }
      }
    }
    if (i.loopBody && facts.localCap === null) {
      d.log('local-refused', { host: i.localHost, reviewer, prs, why: 'review cap unknown' });
      return EX_TEMPFAIL;
    }
    if (lostBodies.size) return EX_TEMPFAIL;
    let why = placed.kind === 'remote' ? [...refusals, ...taken, ...placed.excluded].join(' · ') : placed.why;
    if (blockedWhy) why = `${reviewer} blocked: ${blockedWhy} · ${why}`;
    if (acpException && localBrain) why += ` · ${i.localHost}: no local ${reviewer} slot`;
    // REVIEW-BUSY-NOT-LIMITED: this reviewer has an account on its HQ lane and every slot is held by its own other reviews — busy.
    if (acpException && localBrain && i.runLocal && reviewer) busyLane ??= reviewer;
    if (pin && reviewer === pin.reviewer && !localBrain && !facts.hosts.some(h => accountOn(h.host))) {
      reassignmentWhy ??= why;
    }
    if (decision) placementFailures.push(`${reviewer}: ${why}`);
    // REVIEW-NO-HARDCODED-REVIEWERS B4: the per-host login story belongs to a pooled reviewer (review.yaml account_pool) — not a name.
    if (reviewer && reviewerAccountPool(reviewer)) {
      const host = placed.kind === 'remote' ? placed.hosts[0] : i.localHost;
      // REVIEW-DELTA-FAIL-BLAMES-REVIEWER ②: a reviewer out on its failure streak was reported «not signed-in» (12-12 07:15 —
      //   read as a login fault). Blocked → the block's own line · no account on the host → «not signed-in» (the door saw no login).
      fallback = refusals.length ? `${reviewer} remote dispatch refused: ${refusals.join(', ')}`
        : blockedWhy ? `${reviewer} blocked: ${blockedWhy}`
        : accountOn(host) ? `no ${reviewer} slot on ${host}` : `${reviewer} not signed-in on ${host}`;
      const next = nextReviewer();
      if (next) {
        if (await waitBusy(next)) continue;
        if (busyWaitEnded) return EX_TEMPFAIL;
        if (!advance(next, fallback, refusals.length > 0)) return EX_TEMPFAIL;
        continue;
      }
    }
    const next = nextReviewer();
    if (next) {
      if (await waitBusy(next)) continue;
      if (busyWaitEnded) return EX_TEMPFAIL;
      if (!advance(next, `${reviewer} placement: ${placed.kind === 'wait' ? 'no eligible host' : why}`, refusals.length > 0)) return EX_TEMPFAIL;
      continue;
    }
    if (decision || d.now() - t0 >= i.policy.waitMaxMin * 60_000) {
      const reason = decision
        ? [...placementFailures, ...Object.entries(decision.blocked).map(([candidate, reason]) => `${candidate} blocked: ${reason}`), ...order.filter(candidate => candidate !== reviewer && !tried.has(candidate)).flatMap(candidate => {
          const reason = blocked(candidate);
          return reason ? [`${candidate} blocked: ${reason}`] : [];
        })].join(' | ')
        : `no remote review host free for ${Math.round((d.now() - t0) / 60_000)} min · ${why}`;
      d.log('wait-expired', { waitedMs: d.now() - t0, prs, why: reason });
      d.fail?.(reason);
      return EX_TEMPFAIL;
    }
    d.log('wait', { round, why, pollSec: i.policy.waitPollSec });
    if (await d.sleep(i.policy.waitPollSec * 1000) === false) {
      d.log('wait-interrupted', { prs, why });
      d.fail?.(`interrupted by SIGTERM · ${why}`);
      return EX_TEMPFAIL;
    }
  }
}

/** REVIEW-PLACEMENT-SPREAD: the review bodies this host placed and still waits on — its own `ssh <host> … ELANOUS_REVIEW_PLACED=1 …`
 *  processes (one per placed review · gone when the review returns). Unreadable process table = none (the load order alone). */
export function placedReviewsByHost(psText?: string): Map<string, number> {
  const out = new Map<string, number>();
  // ssh [-T] [-o k=v]… <host> <command>: the first word after the options
  for (const line of placedReviewLines(psText)) {
    const words = line.split(/\s+/); let k = 1;
    while (k < words.length && words[k]!.startsWith('-')) k += words[k] === '-o' ? 2 : 1;
    const host = words[k]; if (host) out.set(host, (out.get(host) ?? 0) + 1);
  }
  return out;
}

/** The reviews of permanent hosts that think over the relay now, by relay backend. A spot has its own cap and is not counted. */
export function permanentReviewsByRelay(psText?: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const line of placedReviewLines(psText)) {
    const backend = /"relay":\{"backend":"([a-z][a-z0-9-]*)"[^{}]*"permanent":true/u.exec(line)?.[1];
    if (backend) out.set(backend, (out.get(backend) ?? 0) + 1);
  }
  return out;
}

function placedReviewLines(psText?: string): string[] {
  let text = psText;
  if (text === undefined) {
    try {
      const { spawnSync } = require('node:child_process') as typeof import('node:child_process');
      const r = spawnSync('ps', ['-axo', 'command'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
      text = r.status === 0 ? String(r.stdout ?? '') : '';
    } catch { text = ''; }
  }
  return text.split('\n').filter(line => line.startsWith('ssh ') && line.includes(`${REVIEW_PLACED_ENV}=1`) && /\bself review\b/.test(line));
}

/** REVIEW-NO-HARDCODED-REVIEWERS B4 — the account pool of a reviewer (review.yaml reviewers.<r>.account_pool) · unreadable/none = undefined. */
function reviewerAccountPool(reviewer: Reviewer): string | undefined {
  try { return loadReviewMixPolicy().reviewers[reviewer].accountPool; } catch { return undefined; }
}

/** Hold the first free slot for the lifetime of the existing ACP review. Kernel locks also release on process exit. */
export function claimLocalReviewAcpSlot(stateRoot: string, slots: number, reviewer?: Reviewer): (() => void) | null {
  if (!reviewer) return null; // B4: no reviewer = no lane (the old 'claude-acp' default is gone — a lane is always named)
  return claimLock(stateRoot, 'review-acp-slots', reviewer, slots);
}

/** The first free of `slots` places `<name>-<n>`. It is free again when the process ends, however it ends. */
function claimLock(stateRoot: string, dir: string, name: string, slots: number): (() => void) | null {
  const { join } = require('node:path') as typeof import('node:path');
  const { tryAdvisoryFileLock } = require('../storage/advisory-file-lock.js') as typeof import('../storage/advisory-file-lock.js');
  for (let slot = 0; slot < slots; slot++) {
    const release = tryAdvisoryFileLock(join(stateRoot, dir, `${name}-${slot}.lock`));
    if (release) return release;
  }
  return null;
}

/** REVIEW-ON-SPOT-VIA-RELAY live: the hosts of these route purposes that think through the relay (onboard-done relay kind), or — `own` —
 *  the permanent ones that think with their own sign-in (the brain door still refuses a host without a usable account). Never throws. */
function liveRouteReviewHosts(own: boolean, purposes: readonly string[], caps: Readonly<Record<string, number>>, placed: ReadonlyMap<string, number>): PlacementHost[] {
  try {
    /* eslint-disable @typescript-eslint/no-require-imports */
    const rf = require('../kit/resource-facts/index.js') as typeof import('../kit/resource-facts/index.js');
    const { liveOnboardKind } = require('../kit/onboard-done/index.js') as typeof import('../kit/onboard-done/index.js');
    /* eslint-enable @typescript-eslint/no-require-imports */
    const facts = rf.resourceFacts();
    const routes = new Map(purposes.filter(rf.isRoutePurpose)
      .flatMap(p => rf.hostsFor(p, { facts }).map(h => [h, p] as const)));
    const names = routes.keys();
    return [...names].filter(host => Boolean(gatewayHost(host) || liveOnboardKind(host).kind === 'relay') !== own).map(host => {
      const f = facts.hosts.find(h => h.host === host);
      return { host, preemptible: reviewHostIsPreemptible(f), route: routes.get(host), cap: typeof caps[host] === 'number' ? caps[host]! : null, load1: f?.load1 ?? null, ncpu: f?.ncpu ?? null, inflight: placed.get(host) ?? 0 };
    });
  } catch { return []; }
}

/** REVIEW-ON-SPOT-VIA-RELAY live: the relay choice per (host, reviewer) — onboard-done kind ⊕ placement.relay.backends ⊕ mix.yaml
 *  hq_relay (backend enabled · bodies.review) ⊕ the advertised relay URL ⊕ the host's brain-relay lease. Never throws. */
function liveRelayFor(policy: ReviewPlacementPolicy): (host: string, reviewer: Reviewer) => { backend: string; url: string; permanent?: true } | { refused: string } {
  const relay = policy.relay;
  if (!relay) return () => ({ refused: 'review-host-caps placement.relay is absent' });
  try {
    /* eslint-disable @typescript-eslint/no-require-imports */
    const { relayReviewChoice } = require('./review-brain-placement.js') as typeof import('./review-brain-placement.js');
    const { liveOnboardKind } = require('../kit/onboard-done/index.js') as typeof import('../kit/onboard-done/index.js');
    const { liveRelayPolicy } = require('../llm/brain-relay/policy.js') as typeof import('../llm/brain-relay/policy.js');
    const { liveRelayPinFacts } = require('../llm/brain-relay/serve-facts.js') as typeof import('../llm/brain-relay/serve-facts.js');
    /* eslint-enable @typescript-eslint/no-require-imports */
    const hq = liveRelayPolicy().policy;
    const pins = new Map<string, { url: string | null; why: string }>();
    const running = permanentReviewsByRelay();
    return (host, reviewer) => {
      try {
        const pull = gatewayHost(host);
        let pin = pins.get(host);
        if (!pin) { pin = liveRelayPinFacts({ kind: 'review', onHq: false, host, gateway: !!pull }); pins.set(host, pin); }
        return relayReviewChoice({ reviewer, host, hostKind: pull ? { kind: 'relay', why: 'Gateway' } : liveOnboardKind(host), backends: relay.backends,
          backendEnabled: b => hq.enabled && hq.backends[b]?.enabled === true, pin,
          permanent: b => ({ max: relay.permanent[b] ?? 0, running: running.get(b) ?? 0 }) });
      } catch (e) { return { refused: `relay check failed: ${String((e as Error)?.message ?? e).slice(0, 120)}` }; }
    };
  } catch (e) {
    const why = `relay unavailable: ${String((e as Error)?.message ?? e).slice(0, 120)}`;
    return () => ({ refused: why });
  }
}

/** Live ports (ssh · tar · POOL-CAPS ⊕ resource facts · this host's world name). */
/** `o.grokQuota` — a scene replaces only the grok quota store (REVIEW-MIX-GROK-WHEN-BOTH-BLOCKED); the review cap still comes from the policy. */
export function livePlacementDeps(stateRoot: string, o: { readonly loopRoute?: 'review'; readonly grokQuota?: GrokQuotaIo;
  /** the review policy whose rows decide the blocks (scenes inject · absent = the shipped one) */ readonly mixPolicy?: ReviewMixPolicy;
  /** the store and the ssh that give the head (scenes inject) */ readonly headRoad?: { readonly cwd: string; readonly gitSsh: string } } = {}): PlacementRunDeps & { localHost: string } {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const { spawnSync } = require('node:child_process') as typeof import('node:child_process');
  const { mkdirSync, readdirSync } = require('node:fs') as typeof import('node:fs');
  const { join } = require('node:path') as typeof import('node:path');
  const { declaredHqHost } = require('../hq/declaration.js') as typeof import('../hq/declaration.js');
  const { liveBrainDoor, thisHost } = require('../kit/brain-door/live.js') as typeof import('../kit/brain-door/live.js');
  const rhc = require('../kit/review-host-caps/live.js') as typeof import('../kit/review-host-caps/live.js');
  const { reviewCapsOf } = require('../kit/review-host-caps/index.js') as typeof import('../kit/review-host-caps/index.js');
  const { debug } = require('../debug/log.js') as typeof import('../debug/log.js');
  const policy = loadReviewPlacementPolicy();
  const localDir = join(stateRoot, 'review-results');
  const localHost = thisHost();
  let views: ReadonlyMap<number, string> = new Map();
  return {
    localHost,
    recordSelection: host => recordHostDispatch(host, 'review', { stateRoot }),
    recordFallback: input => recordPlacementFallback(stateRoot, input),
    isHq: () => declaredHqHost() === localHost,
    brainChoices: () => {
      const door = liveBrainDoor();
      // BRAIN-CHOICE-READS-ITS-ROWS: a review asks for the few hosts it could run on. The whole table is every host ever seen (458 on 12-23).
      const table = new Map<string, ReturnType<typeof door.status>>();
      const rowsOf = (host: string) => {
        const known = table.get(host) ?? door.status({ host });
        table.set(host, known);
        return known;
      };
      const mix = loadReviewMixPolicy();
      // REVIEW-CLAUDE-THIRD-1213: claude-acp thinks only with a review account of llm/accounts.yaml (claude.accounts.*.review) —
      // the host-wide '*' sign-in reads as «default», and default is out of the pool while it is spent.
      const claudePool = (() => { try {
        const ch = require('../kit/claude-hands/index.js') as typeof import('../kit/claude-hands/index.js');
        return ch.reviewAccounts(ch.loadClaudeHandsPolicy());
      } catch { return [] as string[]; } })(); // unreadable policy → empty pool (no claude-acp placement · never an unrestricted default)
      // REVIEW-NO-HARDCODED-REVIEWERS B4: a measured window is required for a weekly-capped reviewer (its blocked rule) · a pooled reviewer
      //   thinks only with its pool's review accounts — both read from the reviewer's policy rows.
      return (host, reviewer) => door.forHostRoute(host, mix.reviewers[reviewer].engine, rowsOf(host), mix.blockRules[reviewer]?.weeklyCapPercent !== undefined,
        mix.reviewers[reviewer].accountPool === 'claude' ? claudePool : undefined);
    },
    relayFor: () => liveRelayFor(policy),
    // REVIEW-MIX-GROK-WHEN-BOTH-BLOCKED: a placed review decides with no signals (the door resolves accounts per host) — grok's review
    // cap (review.yaml blocked.grok.weekly_cap_percent · 대표 11-11 70 %) is checked here, so a weighted grok slot never runs over it.
    reviewerBlocked: reviewer => liveReviewFailureBlocks(stateRoot)[reviewer]
      ?? weeklyPlacementBlock(reviewer, (o.mixPolicy ?? loadReviewMixPolicy()).blockRules[reviewer], o.grokQuota ?? liveGrokQuotaIo(stateRoot)), // the row's own cap ⊕ its provider's usage (B2 · #47147 r1d)
    sticky: {
      policy: () => loadReviewMixPolicy(),
      read: (pr, mix, now) => liveStickyReview(stateRoot, pr, mix, now),
      authors: (pr, mix) => {
        if (!mix.independence) return [];
        const { runGhCliWithResult } = require('../git-fs/gh-cli.js') as typeof import('../git-fs/gh-cli.js');
        const src = readAuthorSource(pr, args => runGhCliWithResult(args));
        if (!src) return null;
        try {
          return reviewAuthors(stateRoot, pr, src, mix);
        } catch { return null; }
      },
      attemptState: (...args) => reconcileStickyReassignment(stateRoot, ...args),
      record: (...args) => recordStickyReassignment(stateRoot, ...args),
    },
    prHeadSpent: (pr, head) => { try { return livePrHeadRetrySpent(stateRoot, pr, head); } catch { return null; } },
    reportBrain: (host, brain, result) => {
      try { liveBrainDoor().report({ host, candidate: { id: brain.id, provider: brain.provider, account: brain.account }, result, consumer: 'review-placement' }); }
      catch { /* the review result stands; the door learns at the next probe */ }
    },
    recordRetryFailure: (pr, head, reviewer, failureReason, runId) => {
      try {
        const { liveReviewIo } = require('../kit/stage-ledger/review-live.js') as typeof import('../kit/stage-ledger/review-live.js');
        const { recordReviewResult } = require('../kit/stage-ledger/review.js') as typeof import('../kit/stage-ledger/review.js');
        const io = liveReviewIo(stateRoot);
        const actor = (process.env.ELANOUS_TRACK ?? process.env.ELANOUS_ACTOR ?? 'SELF-REVIEW').trim().toUpperCase();
        if (io) recordReviewResult(io, { pr, head, actor, via: 'self-review', reviewer, reviewed: false, verdict: null, failed: true, overload: OVERLOAD_RE.test(failureReason), failureReason, ...(runId ? { runId } : {}) });
      } catch { /* The fallback can still run if the ledger is unavailable. */ }
    },
    claimLocalAcp: (slots, reviewer) => claimLocalReviewAcpSlot(stateRoot, slots, reviewer),
    claimPlace: (host, cap) => claimLock(stateRoot, 'review-places', host, cap),
    gateway: host => !!gatewayHost(host),
    trackBody: (host, outboxId, prs) => trackSpotBody(stateRoot, host, { kind: 'review', outboxId, prs }),
    interrupted: host => spotDrain(stateRoot, host)?.signal === 'interrupt',
    ssh: (host, command, o) => {
      const r = spawnSync('ssh', ['-T', '-o', 'BatchMode=yes', '-o', `ConnectTimeout=${policy.sshConnectTimeoutSec}`, host, command],
        { input: o.input, timeout: o.timeoutMs, stdio: [o.input ? 'pipe' : 'ignore', o.capture || o.input ? 'pipe' : 'inherit', o.input || (o.capture && !o.reviewOutput) ? 'ignore' : 'inherit'], maxBuffer: 64 * 1024 * 1024 });
      return { rc: r.status, ...(o.capture && r.stdout ? { stdout: r.stdout as Buffer } : {}) };
    },
    out: (stdout) => { process.stdout.write(stdout); },
    localFiles: (prs) => {
      let names: string[] = [];
      try { names = readdirSync(localDir).filter(n => prs.some(p => n.endsWith(`-${p}.json`) || n.includes(`-${p}-`))); } catch { return null; }
      if (!names.length) return null;
      const r = spawnSync('tar', ['-C', localDir, '-cf', '-', ...names], { maxBuffer: 64 * 1024 * 1024 });
      return r.status === 0 && r.stdout ? (r.stdout as Buffer) : null;
    },
    takeFiles: (tar) => {
      mkdirSync(localDir, { recursive: true });
      const r = spawnSync('tar', ['-C', localDir, '-xf', '-', '--keep-newer-files'], { input: tar });
      if (r.status !== 0) throw new Error(`tar rc ${r.status}`);
    },
    hosts: () => {
      let localCap: number | null = null; let hosts: PlacementHost[] = [];
      try {
        const inputs = rhc.liveReviewHostCapsInputs(stateRoot, o.loopRoute);
        if (inputs) {
          const caps = reviewCapsOf(JSON.parse(readFileSync(rhc.resolveSeatPath(inputs.policy.poolCapsFile), 'utf8'))) ?? {};
          // REVIEW-ROOM-BY-CAP: GUARDIAN's per-host value in the world ledger wins over the POOL-CAPS row, on this host too.
          const knobs = liveKnobLookup(), ledgerCap = (host: string) => knobOf(knobs(host), KNOB.reviewCap);
          localCap = ledgerCap(localHost) ?? (typeof caps[localHost] === 'number' ? caps[localHost]! : null);
          const placed = placedReviewsByHost();
          const route = o.loopRoute ?? (isRoutePurpose(inputs.policy.routePurpose) ? inputs.policy.routePurpose : undefined);
          hosts = inputs.hosts.map(h => ({ host: h.host, preemptible: h.preemptible, route, cap: h.cap, load1: h.load1, ncpu: h.ncpu, inflight: placed.get(h.host) ?? 0 }));
          // REVIEW-ON-SPOT-VIA-RELAY: the relay hosts of the policy's route purposes (role:review spots) join the candidates
          if (policy.relay) hosts = withRelayHosts(hosts, liveRouteReviewHosts(false, policy.relay.routePurposes, caps, placed), policy.relay.cap);
          // REVIEW-ROOM-OWN-LOGIN: the hand hosts signed in themselves join too (a preemptible body still needs the relay: relayRequired)
          if (policy.ownLogin) hosts = withRelayHosts(hosts, liveRouteReviewHosts(true, policy.ownLogin.routePurposes, caps, placed), policy.ownLogin.cap);
          // The lane room is not read here: a review waits for a model, so its room is this cap minus the reviews in flight, and
          // gatePlacement keeps RAM and disk.
          hosts = hosts.map(h => ({ ...h, cap: ledgerCap(h.host) ?? h.cap }));
        }
      } catch { if (o.loopRoute) hosts = []; /* Unknown cap blocks loop fallback. Manual placement retains its no-row behavior. */ }
      return { localCap, hosts: hosts.filter(h => !spotDrain(stateRoot, h.host)) };
    },
    overCapAllow: () => readOpReviewOverCapAllow(),
    overCapReason: pr => readOpReviewOverCapReason(pr),
    seedOutbox: async (prs) => { views = await readPrViews(prs); let open = null; try { open = overlapToSend(stateRoot, process.cwd(), prs); } catch { /* the review says «not measured» */ } return seedOutboxTar(stateRoot, prs, views, open); },
    giveHead: (host, pr) => giveReviewHead({ host, pr, view: views.get(pr) ?? '', repo: policy.remoteCwd.replace(/^\$HOME\//u, '~/'), ...o.headRoad }, 180_000), // not-policy: git to one server; the loop has its own limit for the whole review
    headStands: async given => await givenHeadNow(given) !== 'moved',
    mergeOutbox: async (tar, run) => {
      const { mkdtempSync, rmSync } = require('node:fs') as typeof import('node:fs');
      const dir = mkdtempSync(join(require('node:os').tmpdir(), 'review-outbox-'));
      try {
        const x = spawnSync('tar', ['-C', dir, '-xf', '-'], { input: tar });
        if (x.status !== 0) throw new Error(`tar rc ${x.status}`);
        const appended = mergeOutboxRows(dir, stateRoot, run);
        const judRows = readJsonl(join(dir, JUD_SIGN_OUTBOX_FILE)) as unknown as import('./self-review-cli.js').JudSignOutboxRow[];
        const jud = judRows.length ? await (await import('./self-review-cli.js')).applyJudSignOutbox(judRows, { stateRoot, callerSeat: (process.env.ELANOUS_SEAT ?? process.env.ELANOUS_TRACK ?? '').trim() }) : [];
        return { appended, jud };
      } finally { rmSync(dir, { recursive: true, force: true }); }
    },
    callId: () => `${Date.now().toString(36)}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`,
    sleep: (ms) => new Promise(resolve => {
      const finish = (elapsed: boolean) => {
        clearTimeout(timer);
        process.off('SIGTERM', onTerm);
        resolve(elapsed);
      };
      const onTerm = () => finish(false);
      const timer = setTimeout(() => finish(true), ms);
      process.once('SIGTERM', onTerm);
    }),
    now: () => Date.now(),
    fail: (why) => { try { console.error(`${REVIEW_PLACEMENT_FAILED}: ${why}`); } catch { /* best effort */ } },
    log: (event, data) => { try { debug.log('self-review.placement', event, { localHost, ...data }, { level: event === 'wait-expired' || event === 'host-refused' ? 'warn' : 'info' }); } catch { /* observation only */ } },
  };
}

// ── REVIEW-REMOTE-OUTBOX: the caller's ledgers are the only ones written ─────────────────────────────────────────────────
/** The ledgers a review body writes (relative to an instance root) — the rows that travel back to the caller. */
export const OUTBOX_SEED_LINES = 'review-ledger-seed-lines';
export const OUTBOX_LEDGERS = ['stage-ledger/review.jsonl', 'review-results/waiver-events.jsonl', 'feature-overlap/hot-records.jsonl'] as const;

function readJsonl(path: string): Array<Record<string, unknown>> {
  try { return readFileSync(path, 'utf8').split('\n').filter(l => l.trim()).flatMap(l => { try { return [JSON.parse(l) as Record<string, unknown>]; } catch { return []; } }); } catch { return []; }
}

/** Does a ledger row belong to one of these PRs? (stage rows `pr` · waiver `target pr:N` · hot rows name the PR anywhere) */
export function rowForPrs(line: string, prs: readonly number[]): boolean {
  return prs.some(n => line.includes(`"pr":${n},`) || line.includes(`"pr":${n}}`) || line.includes(`"pr":"${n}"`) || line.includes(`"pr:${n}"`) || new RegExp(`\\b${n}\\b`, 'u').test(line));
}

/** Seed: the caller's rows of these PRs, so the body reads what the caller's ledgers say (a tar · null = no rows). */
/** What this host reads about the PRs goes along, so the review body asks GitHub nothing about them. An unanswered read hands nothing. */
export async function readPrViews(prs: readonly number[], view: (pr: number) => Promise<string> = async pr => {
  const { runGhCliWithResultAsync } = await import('../git-fs/gh-cli.js');
  const r = await runGhCliWithResultAsync(['pr', 'view', String(pr), '--json', PR_VIEW_FIELDS.join(',')], { timeoutMs: 15_000, singleAttempt: true });
  if (r.exitCode !== 0) throw new Error(`gh pr view ${pr}: exit ${r.exitCode}`);
  return r.stdout.toString('utf8');
}): Promise<ReadonlyMap<number, string>> {
  const out = new Map<number, string>();
  for (const pr of prs) try { out.set(pr, JSON.stringify({ at: Date.now(), view: JSON.parse(await view(pr)) })); } catch { /* the body asks by itself */ }
  return out;
}

export function seedOutboxTar(stateRoot: string, prs: readonly number[], views: ReadonlyMap<number, string> = new Map(), open: { name: string; text: string } | null = null): Buffer | null {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = require('node:fs') as typeof import('node:fs');
  const { join, dirname } = require('node:path') as typeof import('node:path');
  const { spawnSync } = require('node:child_process') as typeof import('node:child_process');
  if (!prs.length) return null;
  const dir = mkdtempSync(join(require('node:os').tmpdir(), 'review-seed-'));
  try {
    let any = false;
    for (const rel of OUTBOX_LEDGERS) {
      let text = ''; try { text = readFileSync(join(stateRoot, rel), 'utf8'); } catch { continue; }
      const lines = text.split('\n').filter(l => l.trim() && rowForPrs(l, prs));
      if (!lines.length) continue;
      mkdirSync(dirname(join(dir, rel)), { recursive: true });
      writeFileSync(join(dir, rel), `${lines.join('\n')}\n`); any = true;
    }
    for (const [pr, text] of views) { const file = prViewFile(dir, pr); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); any = true; }
    if (open) { writeFileSync(join(dir, open.name), open.text); any = true; }
    if (!any) return null;
    const t = spawnSync('tar', ['-C', dir, '-cf', '-', '.'], { maxBuffer: 64 * 1024 * 1024 });
    return t.status === 0 && t.stdout ? (t.stdout as Buffer) : null;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

/** Append each outbox ledger row the caller's ledger does not already hold (exact row · a seeded row is already there ·
 *  a retried merge appends nothing). Returns the rows appended per ledger. */
export function mergeOutboxRows(outboxDir: string, stateRoot: string, run?: OutboxReviewRun): Record<string, number> {
  const { appendFileSync, mkdirSync } = require('node:fs') as typeof import('node:fs');
  const { join, dirname } = require('node:path') as typeof import('node:path');
  const out: Record<string, number> = {};
  for (const rel of OUTBOX_LEDGERS) {
    let text = ''; try { text = readFileSync(join(outboxDir, rel), 'utf8'); } catch { continue; }
    const merge = () => {
      const target = join(stateRoot, rel);
      let have = new Set<string>();
      try { have = new Set(readFileSync(target, 'utf8').split('\n').filter(l => l.trim())); } catch { /* new ledger */ }
      const rows = text.split('\n');
      if (run && rel === OUTBOX_LEDGERS[0]) {
        let boundary: string;
        try { boundary = readFileSync(join(outboxDir, OUTBOX_SEED_LINES), 'utf8').trim(); } catch { boundary = ''; }
        if (/^\d+$/u.test(boundary) && Number(boundary) < rows.length) {
          for (let n = Number(boundary); n < rows.length; n++) {
            if (!rows[n]?.trim()) continue;
            let row: StageRow;
            try { row = JSON.parse(rows[n]!) as StageRow; } catch { continue; }
            if (row?.phase === 'result' && Number(row.meta?.pr) === run.pr &&
                row.meta?.reviewer === run.reviewer && !row.meta.runId) {
              rows[n] = JSON.stringify({ ...row, meta: { ...row.meta, runId: run.runId } });
            }
          }
        }
      }
      const fresh = rows.filter(l => { if (!l.trim() || have.has(l)) return false; have.add(l); return true; });
      if (!fresh.length) return 0;
      mkdirSync(dirname(target), { recursive: true });
      appendFileSync(target, `${fresh.join('\n')}\n`);
      return fresh.length;
    };
    if (run && rel === OUTBOX_LEDGERS[0]) {
      const { fileReviewLedgerStore } = require('../kit/stage-ledger/review.js') as typeof import('../kit/stage-ledger/review.js');
      out[rel] = fileReviewLedgerStore(stateRoot).withLock(merge, () => { throw new Error('review ledger busy during outbox merge'); });
    } else out[rel] = merge();
  }
  return out;
}
