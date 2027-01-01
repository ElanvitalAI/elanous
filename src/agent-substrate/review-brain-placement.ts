import { REVIEW_RELAY_CAPSULE_PREFIX } from '../llm/brain-relay/policy.js';
import { composeReviewMix, loadLlmPack } from '../kit/resource-facts/llm-pack.js';
import { decideReviewer, loadReviewMixPolicy, parseReviewMixPolicy, reviewerModel, type ReviewDecision, type Reviewer, type ReviewMixPolicy } from '../kit/review-mix/index.js';
import { accountHome, loadClaudeHandsPolicy } from '../kit/claude-hands/index.js';

export const REVIEW_BRAIN_ENV = 'ELANOUS_REVIEW_BRAIN';
/** The Claude account a placed claude-acp review runs on (its own login · set only while the review runs). */
export const CLAUDE_ACCOUNT_PIN_ENV = 'ELANOUS_REVIEW_CLAUDE_ACCOUNT';

export interface ReviewBrainRequest {
  readonly reviewer: Reviewer;
  readonly decision: ReviewDecision;
}

export interface PlacedReviewBrain {
  readonly pull?: { host: string; budget: number };
  readonly reviewer: Reviewer;
  readonly account: string;
  readonly fallback?: string;
  readonly expectedHead?: string;
  readonly runId?: string;
  readonly decision?: Pick<ReviewDecision, 'primary' | 'fingerprint'>;
  /** REVIEW-ON-SPOT-VIA-RELAY: a body with no login of its own (a spot) thinks through the HQ relay — `hq:<backend>` at `url`.
   *  The account is then the relay's (RELAY_REVIEW_ACCOUNT), never a login on the body. */
  readonly relay?: { readonly backend: string; readonly url: string; readonly permanent?: true };
}

// REVIEW-ON-SPOT-VIA-RELAY (0.4.12 P0 · 대표 12-11 21:5x «스팟 VM 은 다용도(리뷰·구현·착지) · 두뇌는 ACP 릴레이»). 🔗 WORKER-UNIFY §20.
// S: gate and land shards already run on spots; reviews did not — the brain door resolves a login on the execution host, and a spot
//    has none, so every spot read «no <reviewer> account» and stayed out of review placement.
// A: a credential-less remote body (onboard-done `relay` kind) on a review route purpose gets the reviewer's brain through the HQ
//    relay: reviewer → hq_relay backend (review-host-caps.yaml placement.relay.backends · a reviewer with none is not relayed — grok
//    while it has no relay backend) ⊕ mix.yaml hq_relay.bodies.review. The verdict, ledger rows and PR comment are the same; a relay
//    refusal or a cut relay is «retry wait» (EX_TEMPFAIL), never a reviewer failure. GLM stays forbidden (the relay never routes to it).
export const RELAY_REVIEW_ACCOUNT = 'hq-relay';
/** The refusal class a relayed review whose relay refused / dropped the turn carries (not a reviewer failure · the caller retries). */
export const RELAY_REVIEW_REFUSAL = 'review-relay-unavailable';
/** The relay client's failure text (`brain relay <code>: …` · src/llm/brain-relay/client.ts RelayFailure). */
const RELAY_FAILURE_RE = /\bbrain relay ([a-z][a-z0-9-]*)\b/u;
/** Pure: the relay code a failed review's reason names, or null. */
export function relayFailureCode(reason: unknown): string | null {
  return typeof reason === 'string' ? RELAY_FAILURE_RE.exec(reason)?.[1] ?? null : null;
}
/** Pure: the model a relayed review thinks with. */
export const relayReviewModel = (relay: { backend: string }): string => `hq:${relay.backend}`;

/** Pure: may this host's review of `reviewer` think through the relay — the backend and URL, or why not. */
export function relayReviewChoice(i: {
  reviewer: Reviewer;
  host: string;
  /** onboard-done kind of the host (relay = no login of its own) */
  hostKind: { kind: 'relay' | 'permanent'; why: string };
  /** review-host-caps placement.relay.backends */
  backends: Readonly<Partial<Record<Reviewer, string>>>;
  /** hq_relay: is the backend declared and enabled */
  backendEnabled: (backend: string) => boolean;
  /** the relay pin for a `review` body on that host (url ⊕ token lease ⊕ hq_relay.bodies.review) */
  pin: { url: string | null; why: string };
  /** REVIEW-RELAY-ON-PERMANENT: how many reviews permanent hosts may send to this backend at once, and how many run now · absent = none. */
  permanent?: (backend: string) => { max: number; running: number };
}): { backend: string; url: string; permanent?: true } | { refused: string } {
  const permanent = i.hostKind.kind !== 'relay';
  const backend = i.backends[i.reviewer];
  if (permanent) {
    const room = backend && i.permanent?.(backend);
    if (!room || room.max <= 0) return { refused: `${i.host} is a permanent host (${i.hostKind.why}) — own login only` };
    if (room.running >= room.max) return { refused: `${i.host} is a permanent host and hq:${backend} runs ${room.running} of ${room.max} reviews` };
  }
  if (!backend) return { refused: `${i.reviewer} has no relay backend (review-host-caps placement.relay.backends)` };
  if (!i.backendEnabled(backend)) return { refused: `hq_relay backend ${backend} is off or undeclared` };
  if (!i.pin.url) return { refused: `relay: ${i.pin.why}` };
  return { backend, url: i.pin.url, ...(permanent ? { permanent } : {}) };
}

export function placedReviewBrain(env: NodeJS.ProcessEnv): PlacedReviewBrain | undefined {
  if (!env[REVIEW_BRAIN_ENV]) return undefined;
  const value = JSON.parse(env[REVIEW_BRAIN_ENV]) as PlacedReviewBrain;
  // REVIEW-NO-HARDCODED-REVIEWERS B2: a placed reviewer is any reviewer of the policy (before: a name list without agy-claude —
  //   every agy-claude brain placed on a remote body threw here).
  const known = (() => { try { return Object.hasOwn(loadReviewMixPolicy().reviewers, value.reviewer); } catch { return false; } })();
  if (!known || !/^[\w.-]+$/u.test(value.account)) {
    throw new Error('invalid placed review brain');
  }
  if (value.relay !== undefined && (typeof value.relay !== 'object' || value.relay === null
    || !/^[a-z][a-z0-9-]{0,31}$/u.test(String(value.relay.backend)) || !/^https?:\/\/[A-Za-z0-9.:[\]-]+\/?$/u.test(String(value.relay.url)))) {
    throw new Error('invalid placed review brain relay');
  }
  return value;
}

/** REVIEW-CAP-ZERO-1209 (12-09 20:4x P0 · review-loop started 4 gemini-acp reviews a tick — terra on a failure streak, claude-acp
 *  out of accounts — and every one ended «terra: mshq: review cap 0 …»: `self review --acp --acp-backend agy --acp-model …` was
 *  re-decided by PR number to terra/claude-acp, so the fallback the loop assigned never ran). The reviewer the caller's flags name
 *  (`--acp --acp-backend <b>` [+ `--acp-model`] · or `--model <the reviewer's model>`) — null = no explicit choice or no single
 *  match (the mix decides as before). Pure over the policy and its model table. */
export function explicitReviewerOf(opts: { model?: string; acp?: boolean; acpModel?: string; acpBackend?: string },
  policy: Pick<ReviewMixPolicy, 'reviewers'>, modelOf: (r: Reviewer) => string | null): Reviewer | null {
  const all = Object.keys(policy.reviewers) as Reviewer[];
  const backend = opts.acpBackend?.trim().toLowerCase();
  const acpModel = opts.acpModel?.trim();
  const model = opts.model?.trim();
  const one = (xs: readonly Reviewer[]): Reviewer | null => xs.length === 1 ? xs[0]! : null;
  if (opts.acp && backend) {
    const onBackend = all.filter(r => policy.reviewers[r].acpBackend?.toLowerCase() === backend);
    const byModel = acpModel ? onBackend.filter(r => modelOf(r) === acpModel) : [];
    return one(byModel) ?? one(onBackend);
  }
  if (model) return one(all.filter(r => modelOf(r) === model));
  return null;
}

/** REVIEW-MIX-DROP-GROK ③: the reviewer row the caller's flags name — by explicitReviewerOf, or `--model` equal to a reviewer key /
 *  its engine — when that reviewer has weight 0 and no fallback step in every phase column of the review tier (outside the allowed set) · null = allowed,
 *  unnamed or not a reviewer row (other explicit paths stay as they are · REVIEW-DISPATCH-SINGLE-DOOR). Pure over the policies. */
export function outsideReviewPolicy(opts: { model?: string; acp?: boolean; acpModel?: string; acpBackend?: string },
  ...columns: readonly Pick<ReviewMixPolicy, 'reviewers' | 'mix' | 'whenBlocked'>[]): Reviewer | null {
  const first = columns[0];
  if (!first) return null;
  const all = Object.keys(first.reviewers) as Reviewer[];
  const model = opts.model?.trim().toLowerCase();
  const named = explicitReviewerOf(opts, first, r => { try { return reviewerModel(r, first as ReviewMixPolicy); } catch { return null; } })
    ?? (model ? (all.filter(r => r === model || first.reviewers[r].engine.toLowerCase() === model).length === 1
      ? all.find(r => r === model || first.reviewers[r].engine.toLowerCase() === model)! : null) : null);
  if (!named) return null;
  // allowed = a weighted member or a fallback step of any phase column
  return columns.every(c => !((c.mix as Readonly<Record<string, number | undefined>>)[named] ?? 0) && !c.whenBlocked.includes(named)) ? named : null;
}

/** The mix orders reviewers. The brain door resolves accounts on the execution hosts. */
export function reviewBrainRequest(pr: number, opts: { model?: string; acp?: boolean; acpModel?: string; acpBackend?: string },
  env: NodeJS.ProcessEnv,
  /** REVIEW-SUPPLY-ADAPTIVE: the live split for the primary (kit/review-mix/live liveAdaptivePolicy) — absent = the policy's fixed mix. */
  adapt?: (policy: ReviewMixPolicy) => ReviewMixPolicy): { brain?: ReviewBrainRequest; refusal?: string } {
  const model = opts.model?.trim();
  const envModel = env.ELANOUS_PR_REVIEW_MODEL?.trim();
  if ([model || (!opts.acp ? envModel : undefined), opts.acpModel].some(id => id && /(?:^|[/:])(?:glm(?:[-\d.]|$)|z-ai\/glm(?:[-\d.]|$))/iu.test(id))) {
    return { refusal: 'GLM review is forbidden' };
  }
  const pack = loadLlmPack();
  if (!pack.raw) throw new Error(`llm policy pack: ${pack.errors.join(' · ')}`);
  // The execution hosts' facts determine whether Codex can run, even when the caller is in the Codex-out phase.
  const mix = parseReviewMixPolicy(composeReviewMix(pack.raw, 'subscription'));
  // REVIEW-NO-HARDCODED-REVIEWERS B2: the fallback a placed brain keeps = review.yaml placement_when_blocked (absent = when_blocked as is).
  const keep = mix.placementWhenBlocked;
  const fixed = keep ? { ...mix, whenBlocked: mix.whenBlocked.filter(reviewer => keep.includes(reviewer)) } : mix;
  const policy = adapt ? adapt(fixed) : fixed;
  // REVIEW-SUPPLY-ADAPTIVE: no reviewer has room (every share 0) → refuse (reviewer-mix-none · the review waits), never a sentinel primary.
  if (adapt && Object.values(policy.mix).every((w) => !w) && !opts.acpBackend && !opts.model) return { refusal: 'reviewer-mix-none: no reviewer has supply room (adaptive split all 0)' };
  // REVIEW-MIX-DROP-GROK ③ (12-18 지시 13:4x): an explicit reviewer outside the review allowed set (roles.yaml review tier · weight 0 in
  // both phase columns) is refused before any placement — `--model <x>` / `--acp --acp-backend <b>` no longer bypasses the policy set.
  const outside = outsideReviewPolicy(opts, mix, parseReviewMixPolicy(composeReviewMix(pack.raw, 'no-subscription')));
  if (outside) return { refusal: `reviewer-outside-policy: ${outside} is not in the review allowed set (roles.yaml review tier)` };
  const decision = decideReviewer({ pr, policy, signals: null });
  // REVIEW-CAP-ZERO-1209: the reviewer the caller named runs first (placement still falls through the mix order when it cannot).
  const explicit = explicitReviewerOf(opts, policy, r => { try { return reviewerModel(r, policy); } catch { return null; } });
  return { brain: { reviewer: explicit ?? decision.primary, decision } };
}

export async function withPlacedBrainAccount<T>(brain: PlacedReviewBrain | undefined, run: () => Promise<T>): Promise<T> {
  if (!brain) return run();
  const patch: Record<string, string | undefined> = {};
  // REVIEW-ON-SPOT-VIA-RELAY: the relay is the brain — no login on this body is looked up, and no fallback brain is set (a refused
  //   turn must surface as «relay unavailable» → retry wait, never a review by another engine).
  if (brain.relay) {
    patch.ELANOUS_BRAIN_RELAY_URL = brain.relay.url;
    // HQ scopes capsule IDs by peer. The prefix selects review admission over the existing wire.
    patch.ELANOUS_BRAIN_RELAY_CAPSULE = `${REVIEW_RELAY_CAPSULE_PREFIX}${process.pid}`;
    patch.ELANOUS_BRAIN_RELAY_FALLBACK_MODEL = undefined;
  }
  // The default home is the CLI's own (no CLAUDE_CONFIG_DIR): naming it explicitly makes the CLI look for a different login (macOS
  // keychain entry per config dir) — 12-09 every claude-acp review on mshq ended «Authentication required» in 8 s → 3 in a row → out.
  // The placed account is a direct login — never the teamclaude proxy pool (resolveTeamclaudeReviewRoute reads this pin).
  // REVIEW-NO-HARDCODED-REVIEWERS B2: the account rides the reviewer row's account env — a pooled account (the Claude pool) as its home ⊕
  //   the pin · a paced account (codex) as its name with no stale home. A row with no account env gets no patch.
  const row = brain.relay ? undefined : (() => { try { return loadReviewMixPolicy().reviewers[brain.reviewer]; } catch { return undefined; } })();
  if (row?.accountEnv && row.accountPool === 'claude') {
    patch[row.accountEnv] = brain.account === 'default' ? undefined : accountHome(brain.account, loadClaudeHandsPolicy());
    patch[CLAUDE_ACCOUNT_PIN_ENV] = brain.account;
  } else if (row?.accountEnv) {
    patch[row.accountEnv] = brain.account;
    patch[`${row.accountEnv}_HOME`] = undefined;
  }
  const saved = Object.keys(patch).map(key => [key, process.env[key]] as const);
  const apply = (key: string, value: string | undefined) => { if (value === undefined) delete process.env[key]; else process.env[key] = value; };
  try {
    for (const [key, value] of Object.entries(patch)) apply(key, value);
    return await run();
  } finally {
    for (const [key, value] of saved) apply(key, value);
  }
}


// Pin the legacy CLI flags as well, so a host still running the previous release cannot reselect Claude for a Terra placement.
export function placedReviewArgv(pr: string, options: readonly string[], neutralOptions: readonly string[], brain: PlacedReviewBrain, defaultAcpBackend: boolean): string[] {
  // REVIEW-ON-SPOT-VIA-RELAY: the placed brain names the relay — no reviewer flag travels (the body maps it to hq:<backend>).
  if (brain.relay) return [pr, ...neutralOptions];
  const policy = loadReviewMixPolicy();
  const cfg = policy.reviewers[brain.reviewer];
  if (!brain.decision && !brain.fallback) {
    return [pr, ...options, ...(defaultAcpBackend && cfg.acpBackend ? ['--acp-backend', cfg.acpBackend] : [])];
  }
  const { selfReviewArgsFor } = require('../llm-route/route-cli.js') as typeof import('../llm-route/route-cli.js');
  return [pr, ...selfReviewArgsFor({ engine: cfg.engine, model: reviewerModel(brain.reviewer, policy) } as Parameters<typeof selfReviewArgsFor>[0]), ...neutralOptions];
}
