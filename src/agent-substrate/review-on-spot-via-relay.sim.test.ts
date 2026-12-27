// REVIEW-ON-SPOT-VIA-RELAY (0.4.12 P0 · 대표 12-11 21:5x «스팟 VM 은 다용도(리뷰·구현·착지) · 두뇌는 ACP 릴레이»). 🔗 WORKER-UNIFY §20.
// Scenes: a review placed on a spot (no login) thinks through the HQ relay (relayed:true · same receipt and ledger row) · a cut relay
// is «retry wait» (EX_TEMPFAIL · no failure row · no next reviewer) · a permanent host keeps its own login · the old code (no relay
// port) leaves the spot out with «no <reviewer> account» · grok (no relay backend) is never relayed · GLM never.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { decideReviewer, loadReviewMixPolicy, type Reviewer } from '../kit/review-mix/index.js';
import type { BrainChoice } from '../kit/brain-door/door.js';
import { loadRelayPolicy, relayBrainFor } from '../llm/brain-relay/policy.js';
import {
  placedReviewArgv, placedReviewBrain, relayFailureCode, relayReviewChoice, RELAY_REVIEW_ACCOUNT, RELAY_REVIEW_REFUSAL, REVIEW_BRAIN_ENV,
  withPlacedBrainAccount, type PlacedReviewBrain, type ReviewBrainRequest,
} from './review-brain-placement.js';
import { EX_TEMPFAIL, loadReviewPlacementPolicy, placeSelfReview, withRelayHosts, type PlacementHost, type PlacementRunDeps } from './review-placement.js';
import { reviewHostIsPreemptible } from '../kit/review-host-caps/live.js';
import { runSelfReviewCliCommand, type SelfReviewCliDeps } from './self-review-cli.js';
import { HEAD_NORMAL, OPTS, harness, isolateReviewState } from './self-review-cli-test-fixture.js';

const reviewState = isolateReviewState(); // A fresh state root and ledger for each test, even when they share a PR.
let savedFallback: string | undefined;
beforeEach(() => { savedFallback = process.env.ELANOUS_BRAIN_RELAY_FALLBACK_MODEL; });
afterEach(() => { if (savedFallback === undefined) delete process.env.ELANOUS_BRAIN_RELAY_FALLBACK_MODEL; else process.env.ELANOUS_BRAIN_RELAY_FALLBACK_MODEL = savedFallback; });
const now = Date.parse('2026-12-11T22:00:00+09:00');
const PR = 45301; // a claude-acp PR of the scene (the mix below has only claude-acp weight)
const RELAY_URL = 'http://100.64.0.1:7841'; // the HQ relay's advertised tailnet URL (hq_relay.listen_port 7841)
const SPOT = 'spot-aws-r8g-1';
const HQ = 'mshq';
const PERM = 'minim5';
const mixPolicy = () => ({ ...loadReviewMixPolicy(), mix: { terra: 0, 'claude-acp': 1, 'gemini-acp': 0 } });
const decisionFor = (pr: number) => decideReviewer({ pr, policy: mixPolicy(), signals: {
  codexLevel: 'L0', claude: { account: 'default', home: null, unmeasured: false, looked: [] }, geminiBlocked: null, grokUsable: false, weeklyUsableAt: () => false,
} });
const placement = () => ({ ...loadReviewPlacementPolicy(), localSlots: {} });

function expectRelayRefusalRow(reviewer: Reviewer, failureReason: string) {
  const ledger = join(reviewState.root, 'stage-ledger', 'review.jsonl');
  const results = readFileSync(ledger, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    .filter(row => row.phase === 'result');
  expect(results).toEqual([expect.objectContaining({
    outcome: 'refused',
    reason: 'refused: review-relay-unavailable',
    meta: expect.objectContaining({
      reviewer, reviewed: false, verdict: null, failed: false, refused: 'review-relay-unavailable', failureReason,
    }),
  })]);
}

function scene(o: { hosts: PlacementHost[]; signedIn: Record<string, boolean>; relay?: boolean; remote?: (host: string, brain: PlacedReviewBrain) => { rc: number; stdout?: Buffer } }) {
  const dispatched: Array<{ host: string; brain: PlacedReviewBrain; command: string }> = [];
  const failures: string[] = [];
  const retryFailures: string[] = [];
  const logs: Array<{ event: string; data: Record<string, unknown> }> = [];
  const choice = (host: string, ok: boolean): BrainChoice => ok
    ? { ok: true, role: 'review', host, id: 'claude', provider: 'claude', model: 'claude-opus-5-5', billing: 'subscription' as never, account: 'default', why: 'signed in', skipped: [], failoverLeft: 0 }
    : { ok: false, role: 'review', host, refused: `not signed in on ${host}`, skipped: [], allOut: true };
  const outs: string[] = [];
  const deps: PlacementRunDeps = {
    place: ({ candidates }) => candidates.map(c => c.host),
    out: (b: Buffer) => { outs.push(b.toString('utf8')); },
    hosts: () => ({ localCap: 0, hosts: o.hosts }),
    isHq: () => true,
    brainChoices: () => (host) => choice(host, o.signedIn[host] === true),
    ...(o.relay ? { relayFor: () => (host: string, reviewer: Reviewer) => relayReviewChoice({
      reviewer, host, hostKind: host.startsWith('spot-') ? { kind: 'relay', why: 'name spot-*' } : { kind: 'permanent', why: 'no relay selector matched' },
      backends: loadReviewPlacementPolicy().relay!.backends, backendEnabled: () => true, pin: { url: RELAY_URL, why: 'serving' },
    }) } : {}),
    recordRetryFailure: (_pr, _head, reviewer, reason) => { retryFailures.push(`${reviewer}: ${reason}`); },
    ssh: (host, command) => {
      if (!command.includes(' self review ')) return { rc: 0, stdout: Buffer.from(command.includes('review-outbox') && command.includes('tar -cf -') ? 'outbox' : '') };
      const raw = /ELANOUS_REVIEW_BRAIN='([^']+)'/u.exec(command)?.[1];
      const brain = placedReviewBrain({ [REVIEW_BRAIN_ENV]: raw })!;
      dispatched.push({ host, brain, command });
      return o.remote?.(host, brain) ?? { rc: 0 };
    },
    localFiles: () => null, takeFiles: () => {}, overCapAllow: () => null, seedOutbox: () => null,
    mergeOutbox: async () => ({ appended: {}, jud: [] }), callId: () => 'relay-scene',
    sleep: async () => false, log: (event, data) => logs.push({ event, data }), now: () => now,
    fail: why => { failures.push(why); },
  };
  /** An unstructured placement: the caller takes no structured results and no --json of its own. `withDecision` = the CLI's
   *  --full / --since-review path (reviewBrainRequest always carries a decision) · without = an explicit reviewer with no mix decision
   *  (the type requires one today; the placement must still not depend on it). */
  const runExplicit = (pr: number, withDecision = false, reviewer: Reviewer = 'claude-acp') => {
    const decision = decisionFor(pr);
    const arg = String(pr);
    const brain = (withDecision ? { reviewer, decision } : { reviewer }) as unknown as ReviewBrainRequest;
    return placeSelfReview({ localHost: HQ, reviewArgv: [arg], prArgs: [arg], env: {}, policy: placement(),
      brain, remoteArgv: b => placedReviewArgv(arg, [], [], b, false) }, deps);
  };
  const run = (pr: number) => {
    const decision = decisionFor(pr);
    const arg = String(pr);
    return placeSelfReview({ localHost: HQ, reviewArgv: [arg, '--json'], prArgs: [arg], env: {}, policy: placement(),
      brain: { reviewer: decision.reviewer!, decision },
      remoteArgv: brain => placedReviewArgv(arg, ['--json'], ['--json'], brain, false),
      takeResults: () => {},
    }, deps);
  };
  return { run, runExplicit, dispatched, failures, retryFailures, logs, outs };
}

/** The body side: the API transport answers as the relay does (`acp:hq` · the HQ route's ref) for an hq: model. */
function relayedDeps(h: ReturnType<typeof harness>): SelfReviewCliDeps {
  return { ...h.deps, makeApiLlm: (model, options) => h.deps.makeApiLlm(model, { ...options,
    onResolved: (p, m) => options?.onResolved?.(model.startsWith('hq:') ? 'acp:hq' : p, model.startsWith('hq:') ? 'claude:claude-opus-5-5' : m) }) };
}

const hosts: PlacementHost[] = [
  { host: HQ, cap: 0, load1: 40, ncpu: 18 },
  { host: SPOT, cap: 1, load1: 0.2, ncpu: 8 },
];

test('policy: hq_relay.bodies.review = remote · reviewer → backend (grok none) · relay hosts take the relay cap', () => {
  const relay = loadRelayPolicy(join(import.meta.dir, '../../graphs/policies/llm/mix.yaml')).policy;
  expect(relayBrainFor(relay, 'review', false).model).toStartWith('hq:');
  expect(relayBrainFor(relay, 'review', true).model).toBeNull(); // an HQ review keeps its own login
  const p = loadReviewPlacementPolicy().relay!;
  expect(p.backends).toEqual({ 'claude-acp': 'claude', 'gemini-acp': 'agy', terra: 'codex' });
  expect(p.routePurposes).toContain('review');
  for (const b of Object.values(p.backends)) expect(relay.backends[b!]?.enabled).toBe(true);
  expect(withRelayHosts([{ host: SPOT, cap: null, load1: 0, ncpu: 8 }, { host: PERM, cap: 4, load1: 1, ncpu: 10 }],
    [{ host: SPOT, cap: null, load1: 0, ncpu: 8 }, { host: 'spot-gcp-2', cap: null, load1: 0, ncpu: 8 }], p.cap))
    .toEqual([{ host: SPOT, cap: p.cap, load1: 0, ncpu: 8 }, { host: PERM, cap: 4, load1: 1, ncpu: 10 }, { host: 'spot-gcp-2', cap: p.cap, load1: 0, ncpu: 8 }]);
  const ask = (reviewer: Reviewer, host = SPOT) => relayReviewChoice({ reviewer, host,
    hostKind: host.startsWith('spot-') ? { kind: 'relay', why: 'name spot-*' } : { kind: 'permanent', why: 'x' },
    backends: p.backends, backendEnabled: () => true, pin: { url: RELAY_URL, why: 'serving' } });
  expect(ask('claude-acp')).toEqual({ backend: 'claude', url: RELAY_URL });
  expect(ask('gemini-acp')).toEqual({ backend: 'agy', url: RELAY_URL });
  expect(ask('terra')).toEqual({ backend: 'codex', url: RELAY_URL });
  expect(ask('grok')).toMatchObject({ refused: expect.stringContaining('grok has no relay backend') });
  expect(ask('claude-acp', PERM)).toMatchObject({ refused: expect.stringContaining('permanent host') });
  expect(relayReviewChoice({ reviewer: 'claude-acp', host: SPOT, hostKind: { kind: 'relay', why: 'x' }, backends: p.backends,
    backendEnabled: () => true, pin: { url: null, why: 'hq_relay.bodies.review is off' } })).toEqual({ refused: 'relay: hq_relay.bodies.review is off' });
});

test('each supported reviewer is dispatched to a spot through its named relay; grok stays off spot', async () => {
  for (const [reviewer, backend] of [['terra', 'codex'], ['claude-acp', 'claude'], ['gemini-acp', 'agy']] as const) {
    const s = scene({ hosts, signedIn: {}, relay: true });
    expect(await s.runExplicit(PR, false, reviewer)).toBe(0);
    expect(s.dispatched).toHaveLength(1);
    expect(s.dispatched[0]).toMatchObject({ host: SPOT, brain: { reviewer, relay: { backend } } });
  }
  const taggedSpot = reviewHostIsPreemptible({ tags: ['billing:spot'] });
  expect(taggedSpot).toBe(true);
  expect(reviewHostIsPreemptible({ tags: ['billing:fixed'] })).toBe(false);
  const grok = scene({ hosts: hosts.map(h => h.host === SPOT ? { ...h, preemptible: taggedSpot } : h), signedIn: { [SPOT]: true }, relay: true });
  expect(await grok.runExplicit(PR, false, 'grok')).toBe(EX_TEMPFAIL);
  expect(grok.dispatched).toEqual([]);
});

test('a spot review thinks through the relay: relayed:true · the same receipt and ledger row · no login looked up on the body', async () => {
  const s = scene({ hosts, signedIn: { [HQ]: false, [SPOT]: false }, relay: true });
  expect(await s.run(PR)).toBe(0);
  expect(s.dispatched).toHaveLength(1);
  const { host, brain, command } = s.dispatched[0]!;
  expect(host).toBe(SPOT);
  expect(brain).toMatchObject({ reviewer: 'claude-acp', account: RELAY_REVIEW_ACCOUNT, relay: { backend: 'claude', url: RELAY_URL } });
  expect(command).not.toContain('--acp');
  expect(command).not.toContain('ELANOUS_CODEX_ACCOUNT');
  expect(s.logs.find(l => l.event === 'dispatch')?.data).toMatchObject({ relayed: true, relayBackend: 'claude' });

  // the body: env = the relay URL, no fallback brain, no Claude home pinned
  process.env.ELANOUS_BRAIN_RELAY_FALLBACK_MODEL = 'openrouter/z-ai/glm-5.3';
  const seen = await withPlacedBrainAccount(brain, async () => ({ url: process.env.ELANOUS_BRAIN_RELAY_URL, fb: process.env.ELANOUS_BRAIN_RELAY_FALLBACK_MODEL,
    home: process.env.CLAUDE_CONFIG_DIR, pin: process.env.ELANOUS_REVIEW_CLAUDE_ACCOUNT }));
  expect(seen).toEqual({ url: RELAY_URL, fb: undefined, home: process.env.CLAUDE_CONFIG_DIR, pin: process.env.ELANOUS_REVIEW_CLAUDE_ACCOUNT });
  expect(process.env.ELANOUS_BRAIN_RELAY_FALLBACK_MODEL).toBe('openrouter/z-ai/glm-5.3'); // restored after the run

  const h = harness();
  const outcome = await runSelfReviewCliCommand([String(PR)], { ...OPTS, reviewerMix: undefined, json: true, placedBrain: brain }, relayedDeps(h));
  expect(outcome.failed).toBe(0);
  expect(h.apiModels).toEqual(['hq:claude']);
  expect(h.acpLlmOpts).toEqual([]); // no local ACP session (the spot has no login)
  expect(outcome.results[0]).toMatchObject({ pr: String(PR), reviewed: true, reviewer: 'claude-acp', relayed: true, relayBackend: 'claude',
    respondedProvider: 'acp:hq', respondedModel: 'claude:claude-opus-5-5' });
  expect(outcome.results[0]!.invalid).not.toBe(true);
  const saved = JSON.parse(readFileSync(join(reviewState.root, 'review-results', `pr-${PR}-${HEAD_NORMAL.slice(0, 12)}.json`), 'utf8'));
  expect(saved).toMatchObject({ reviewer: 'claude-acp', reviewed: true, relayed: true });
  const rows = readFileSync(join(reviewState.root, 'stage-ledger', 'review.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  expect(rows.find(r => r.phase === 'result')?.meta).toMatchObject({ reviewer: 'claude-acp', reviewed: true });
});

test('a cut relay is «retry wait»: refusal on the body · EX_TEMPFAIL on HQ · no failure row · no next reviewer', async () => {
  // the body: the relay dropped the turn (no fallback brain → the reviewer reports the relay's failure)
  const brain: PlacedReviewBrain = { reviewer: 'claude-acp', account: RELAY_REVIEW_ACCOUNT, relay: { backend: 'claude', url: RELAY_URL },
    decision: { primary: 'claude-acp', fingerprint: decisionFor(PR).fingerprint } };
  const h = harness({ reviews: [{ verdict: 'pass', mustFix: [], shouldFix: [], reviewed: false, failureReason: 'brain relay session-lost: the stream ended without a done frame' }] });
  const outcome = await runSelfReviewCliCommand([String(PR)], { ...OPTS, reviewerMix: undefined, json: true, placedBrain: brain }, relayedDeps(h));
  expect(outcome.results[0]).toMatchObject({ reviewed: false, refusal: RELAY_REVIEW_REFUSAL, relayCode: 'session-lost', relayBackend: 'claude', retryable: true });
  expect(existsSync(join(reviewState.root, 'review-results', `pr-${PR}-${HEAD_NORMAL.slice(0, 12)}.json`))).toBe(false);
  expectRelayRefusalRow('claude-acp', 'brain relay session-lost: the stream ended without a done frame');

  // HQ: that answer ends the call EX_TEMPFAIL — the caller places it again; claude-acp gets no failure streak, no fallback reviewer
  const s = scene({ hosts, signedIn: {}, relay: true, remote: () => ({ rc: 1, stdout: Buffer.from(JSON.stringify(outcome.results[0])) }) });
  expect(await s.run(PR)).toBe(EX_TEMPFAIL);
  expect(s.dispatched).toHaveLength(1);
  expect(s.retryFailures).toEqual([]);
  expect(s.failures.at(-1)).toBe(`${RELAY_REVIEW_REFUSAL}: hq:claude session-lost on ${SPOT} — retry wait`); // (the line before: no saved file came back — nothing was reviewed)
  // an explicit reviewer (no decision · no structured caller): the relayed body is still asked for JSON and its refusal still reads
  //   «retry wait» — never a reviewer failure; the body's answer is handed back to the caller's stdout
  for (const withDecision of [false, true]) {
    const x = scene({ hosts, signedIn: {}, relay: true, remote: () => ({ rc: 1, stdout: Buffer.from(JSON.stringify(outcome.results[0])) }) });
    expect(await x.runExplicit(PR, withDecision)).toBe(EX_TEMPFAIL);
    expect(x.dispatched).toHaveLength(1);
    expect(x.dispatched[0]!.command).toContain("'--json'");
    expect(x.retryFailures).toEqual([]);
    expect(x.failures.at(-1)).toBe(`${RELAY_REVIEW_REFUSAL}: hq:claude session-lost on ${SPOT} — retry wait`);
  }
  // a relayed explicit review that completed hands its answer back (the caller streamed nothing of its own)
  const ok = scene({ hosts, signedIn: {}, relay: true, remote: () => ({ rc: 0, stdout: Buffer.from(JSON.stringify({ pr: PR, reviewed: true, verdict: 'pass' })) }) });
  expect(await ok.runExplicit(PR)).toBe(0);
  expect(ok.outs.join('')).toContain('"reviewed":true');
  // a saturated relay answered by an older body (no refusal class yet) reads the same from its failure reason
  expect(relayFailureCode('brain relay saturated: no claude slot in 60 s')).toBe('saturated');
  expect(relayFailureCode('Authentication required')).toBeNull();
});

test('a saturated agy relay is retryable on the review body without a verdict or reviewer failure', async () => {
  const brain: PlacedReviewBrain = { reviewer: 'gemini-acp', account: RELAY_REVIEW_ACCOUNT, relay: { backend: 'agy', url: RELAY_URL } };
  const h = harness({ reviews: [{ verdict: 'pass', mustFix: [], shouldFix: [], reviewed: false,
    failureReason: 'brain relay saturated: agy busy' }] });
  const outcome = await runSelfReviewCliCommand([String(PR)], { ...OPTS, reviewerMix: undefined, json: true, placedBrain: brain }, h.deps);
  expect(outcome.results[0]).toMatchObject({
    reviewed: false, refusal: 'review-relay-unavailable', relayCode: 'saturated', relayBackend: 'agy', retryable: true,
  });
  expect(outcome.results[0]!.invalidReason).toBeUndefined();
  expect(h.apiModels).toEqual(['hq:agy']);
  expect(existsSync(join(reviewState.root, 'review-results', `pr-${PR}-${HEAD_NORMAL.slice(0, 12)}.json`))).toBe(false);
  expectRelayRefusalRow('gemini-acp', 'brain relay saturated: agy busy');
});

test('a permanent host keeps its own login (no relay) · the old code leaves the spot out with «no account»', async () => {
  const perm = scene({ hosts: [...hosts, { host: PERM, cap: 4, load1: 0.1, ncpu: 10 }], signedIn: { [PERM]: true }, relay: true });
  expect(await perm.run(PR)).toBe(0);
  // both are candidates in load order (spot 0.2/8 = 0.025 · minim5 0.1/10 = 0.01 → minim5 first)
  expect(perm.dispatched[0]).toMatchObject({ host: PERM, brain: { reviewer: 'claude-acp', account: 'default' } });
  expect(perm.dispatched[0]!.brain.relay).toBeUndefined();

  // the old code (no relay port): the spot has no login — every reviewer reads «no account» there; nothing is placed
  const old = scene({ hosts, signedIn: {} });
  expect(await old.run(PR)).toBe(EX_TEMPFAIL);
  expect(old.dispatched).toEqual([]);
  expect(old.failures.join(' ')).toContain(`${SPOT}: no claude-acp account`);
});
