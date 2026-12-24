// GUARDIAN-BRAIN-ROUTER sim scenes (대표 12-04 06:48). The door, its policy (graphs/policies/brain-door.yaml), the ledger writer
// (resource-ledger recordBrainObservation · a temp ledger), the Elan organ driver and its brain wiring are all real — fakes stand only
// at the provider boundary: the usage snapshot rows, the sign-in detection, the Elan's end (its reply) and the paid-budget veto.
//   BRAIN-DOOR-AGY-SIGNIN       agy not signed in on host-a → an organ's Elan on host-a thinks with the next brain; host-b keeps agy ·
//                               the fleet hook refuses no body on host-b and names the reason on a host with nothing left
//   BRAIN-DOOR-CLAUDE-QUOTA     an Elan on Claude ends «hit your limit · resets 12-09» → the receptor holds Claude on every host until
//                               the reset (brain-held signal) → the re-split Elan gets grok · codex rotation spends the soonest window
//   BRAIN-DOOR-PAID-IN-BUDGET   every subscription out → the credit route, only while the account policy allows credits
//   BRAIN-DOOR-OVERLOAD-REROUTE overload mid-run → receptor fact in the ledger → failover to the next brain · held 5 min, then back
//   BRAIN-DOOR-BUDGET-OUT-CARD  subscriptions out and the credit budget spent → a refusal flagged all-out ⊕ exactly one card
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { accountPinFor, loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { missionBrainFor } from '../../../kit/fleet-conductor/mission-brain.js';
import { loadRelayPolicy } from '../../../llm/brain-relay/policy.js';
import { readRelayUrl, relayPinFacts } from '../../../llm/brain-relay/serve-facts.js';
import { BrainDoor, catalogCandidate, type DoorIo } from '../../../kit/brain-door/live.js';
import { fleetBrainCheck } from '../../../kit/brain-door/fleet.js';
import { probeHere } from '../../../kit/brain-door/probe.js';
import type { BrainCandidate, DoorFacts } from '../../../kit/brain-door/door.js';
import { elanBrain, liveRouteLookup, loadBrainFamilies, type BrainChooser } from '../../../kit/elan-organ/brain.js';
import { driveLiveOrgan, type LiveOrganDeps } from '../../../kit/elan-organ/live.js';
import { parseOrganSpec } from '../../../kit/elan-organ/spec.js';
import { emptyBoard, organTick, type OrganState } from '../../../kit/elan-organ/tick.js';
import { recordBrainObservation } from '../../../resource-ledger/resource-ledger.js';
import type { LoopVoicePolicy } from '../../../loop-agent/role-llm.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const T0 = Date.parse('2026-12-04T00:00:00Z');
const GRADE = ['route:gemini-acp', 'route:claude-acp', 'route:grok'];

interface Rig { door: BrainDoor; io: DoorIo; cards: string[]; clock: { ms: number }; ledger: string }
function rig(ctx: SimWorldScenarioContext, name: string, facts: Partial<Omit<DoorFacts, 'book'>> = {}): Rig {
  const dir = join(ctx.universeRoot, name, 'resource-ledger');
  mkdirSync(dir, { recursive: true });
  const ledger = join(dir, 'events.jsonl');
  const clock = { ms: T0 };
  const cards: string[] = [];
  const io: DoorIo = {
    ledgerPath: ledger,
    now: () => clock.ms,
    buildFacts: () => ({
      usage: facts.usage ?? [], caps: facts.caps ?? { 'grok:default': 80 }, defaultCapPct: facts.defaultCapPct ?? 95, pace: facts.pace ?? {},
      ...(facts.veto ? { veto: facts.veto } : {}),
      routerUses: { 'hand-hard': ['terra-default', 'terra-b', 'terra-c'] },
      routerRoutes: {
        'terra-default': { provider: 'codex', accounts: ['default'], model: 'terra-model', cost: 'subscription' },
        'terra-b': { provider: 'codex', accounts: ['acct-b'], model: 'terra-model', cost: 'subscription' },
        'terra-c': { provider: 'codex', accounts: ['acct-c'], model: 'terra-model', cost: 'subscription' },
      },
    }),
    gradeSteps: (g) => (g === 'brain-high' ? GRADE : []),
    append: (f) => recordBrainObservation(f, ledger),
    card: (_k, _o, detail) => { cards.push(detail); },
  };
  return { door: new BrainDoor(io), io, cards, clock, ledger };
}

const ORGAN = `apiVersion: elanous/elan-organ@1
id: brain-door-test
title: Brain door test
goal: Write a plan
level: live
priority: $policies.one
members:
  - { role: convener, kind: resident, agent: dsp, duty: convene }
  - { role: doctor, kind: resident, agent: run-doctor, duty: heal }
  - { role: plan, kind: task, template: planner, isolation: none, max: $policies.one, brain: brain-high, duty: plan }
form: { source: test, units_at_least: $policies.one, window_min: $policies.window }
dissolve: { when_all_done: true, on_budget_exhausted: true, idle_min: $policies.window }
budget: { elan_runs_max: $policies.runs, wall_min: $policies.window }
members_fresh_min: $policies.window
captain: { order: [convener, plan, doctor] }
verbs: [{ verb: research }]
supervisor: { ref: captain, arg: { max_edits: $policies.one, allowed_kinds: [agent], authority: [repair] } }
signals: { topics: [organ.formed], subscribers: [convener, plan] }
contract:
  kpis: [{ name: organ_backlog, at_most: $policies.zero }]
  organs: { organ_backlog: [split, resplit] }
policies: { one: 1, zero: 0, runs: 4, window: 60 }
`;

/** Drive one organ on `host` with the real brain wiring (door chooser ⊕ receptor) — `endOf(route)` is the provider boundary. */
async function driveOrgan(r: Rig, host: string, endOf: (route: string) => { ok: true } | { ok: false; error: string }): Promise<{ routes: string[]; events: Array<Record<string, unknown>> }> {
  const parsed = parseOrganSpec(ORGAN);
  if (!parsed.spec) throw new Error(`fixture refused: ${parsed.errors.join('; ')}`);
  const spec = parsed.spec;
  const voice: LoopVoicePolicy = { steps: GRADE, grades: { 'brain-high': GRADE }, agents: {}, condition: { fullAt: null, maxAgeMin: null } };
  const routes = liveRouteLookup(); const families = loadBrainFamilies();
  const policy = r.door.policy().policy!;
  const chooser: BrainChooser = (steps) => {
    const c = r.door.ask({ role: 'elan', host, candidates: steps.map(id => catalogCandidate(policy, id)).filter((x): x is BrainCandidate => !!x) });
    return c.ok ? { route: c.id, why: c.why, skipped: c.skipped.map(s => ({ route: s.id, why: s.why })) } : { refused: c.refused, skipped: c.skipped.map(s => ({ route: s.id, why: s.why })) };
  };
  const used: string[] = []; const events: Array<Record<string, unknown>> = [];
  let state: OrganState | null = null; let board = emptyBoard(); let organMs = T0;
  const deps: LiveOrganDeps = {
    door: { async open(_n, _b, start) { const h = await start(); return 'refused' in h ? h : { body: `body:${h.elan}`, handle: h }; }, release() {} },
    async start(req) {
      used.push(req.brain.route);
      const end = endOf(req.brain.route);
      return { elan: `elan-${used.length}`, done: Promise.resolve(end.ok
        ? { verdict: 'done' as const, reason: 'done', artifacts: [{ v: 1, id: `plan-${used.length}`, kind: 'doc', title: 'plan', producedBy: { elan: '', role: 'plan' }, body: 'ok' } as never] }
        : { verdict: 'failed' as const, reason: end.error, artifacts: [] }) };
    },
    brainOf: need => elanBrain({ member: need.brain ?? null, agent: need.template ?? 'planner' }, voice, routes, families, new Set(), chooser),
    brainReport: (brain, result) => {
      const c = catalogCandidate(policy, brain.route);
      if (!c) return null;
      const rep = r.door.report({ host, candidate: { id: c.id, provider: c.provider, account: c.accounts.length === 1 ? c.accounts[0]! : null }, result, consumer: 'sim-organ' });
      return rep.class === 'ok' ? null : r.door.holdNow(host, c.provider, c.accounts.length === 1 ? c.accounts[0]! : '*');
    },
    async tick(facts, now, tickDeps) { const res = await organTick(spec, state, facts, board, now, tickDeps); state = res.state; board = res.board; return res; },
    emit(line) { events.push(line); },
    now: () => new Date(organMs),
    sleep: async () => {
      // Advance simulated time through the production retry backoff.
      const retries = Object.values(state?.units ?? {}).flatMap(u => u.retry && !u.retry.blocked ? [Date.parse(u.retry.nextAt)] : []);
      organMs = Math.max(organMs + 1_000, ...retries);
      r.clock.ms = organMs;
    },
  };
  await driveLiveOrgan({ spec, units: [{ id: 'plan', role: 'plan', goal: 'write the plan' }], maxTicks: 30, tickEveryMs: 1 }, deps);
  return { routes: used, events };
}

const verdict = (ctx: SimWorldScenarioContext, checks: readonly { reason: string; ok: boolean }[]) => {
  for (const c of checks) ctx.recorder.event('brain-door.check', c);
  const bad = checks.find(c => !c.ok);
  return bad ? { ok: false as const, diff: bad.reason, reason: bad.reason } : { ok: true as const };
};

export const brainDoorScenarios: readonly SimWorldScenario[] = [
  {
    id: 'BRAIN-DOOR-AGY-SIGNIN',
    title: 'agy not signed in on host-a → the organ Elan there thinks with the next brain; host-b keeps agy; the fleet hook says why',
    async run(ctx) {
      const r = rig(ctx, 'agy-signin');
      const policy = r.door.policy().policy!;
      const detect = (agy: boolean) => ({ detect: async () => [{ provider: 'antigravity', available: true, agent: { cli: 'agy' as const, loggedIn: agy } }, { provider: 'claude-code', available: true, agent: { cli: 'claude' as const, loggedIn: true } }], ping: async () => null, pingModel: () => null });
      await probeHere(r.door, policy, 'host-a', detect(false), { ping: false, nowMs: r.clock.ms });
      await probeHere(r.door, policy, 'host-b', detect(true), { ping: false, nowMs: r.clock.ms });
      const onA = await driveOrgan(r, 'host-a', () => ({ ok: true }));
      const onB = await driveOrgan(r, 'host-b', () => ({ ok: true }));
      const fleetB = fleetBrainCheck({ stage: 'elan' }, { host: 'host-b', kind: 'child-harness' }, r.door);
      const lines = readFileSync(r.ledger, 'utf8').trim().split('\n').map(l => JSON.parse(l) as Record<string, unknown>);
      return verdict(ctx, [
        { reason: 'the host-a Elan did not skip agy', ok: onA.routes[0] === 'claude-acp' },
        { reason: 'the host-b Elan did not keep agy', ok: onB.routes[0] === 'gemini-acp' },
        { reason: 'the fleet hook refused a healthy host-b body', ok: fleetB === null },
        { reason: 'the sign-in facts are not brain-observed ledger lines', ok: lines.some(l => l.event === 'brain-observed' && l.host === 'host-a' && l.provider === 'agy' && l.signedIn === false) },
      ]);
    },
  },
  {
    id: 'BRAIN-DOOR-CLAUDE-QUOTA',
    title: 'Claude at its limit until 12-09 → held on every host until the reset; the re-split Elan gets grok; codex spends the soonest window',
    async run(ctx) {
      const usage = [
        { provider: 'codex', account: 'default', usedPercent: 100, status: 'ok' },
        { provider: 'codex', account: 'acct-b', usedPercent: 40, resetsAt: T0 + 5 * 86_400_000, status: 'ok' },
        { provider: 'codex', account: 'acct-c', usedPercent: 30, resetsAt: T0 + 20 * 3_600_000, status: 'ok' },
      ];
      const pace = { 'codex:acct-b': { state: 'even' as const, endMs: T0 + 5 * 86_400_000 }, 'codex:acct-c': { state: 'cold' as const, endMs: T0 + 20 * 3_600_000 } };
      const r = rig(ctx, 'claude-quota', { usage, pace, caps: { 'grok:default': 80, 'codex:default': 100, 'codex:acct-b': 100, 'codex:acct-c': 100 } });
      const policy = r.door.policy().policy!;
      // agy is out on this host, so the grade starts at Claude
      r.door.signin('host-a', 'agy', false, 'sim');
      const organ = await driveOrgan(r, 'host-a', (route) => (route === 'claude-acp' ? { ok: false, error: "You've hit your limit · resets 2026-12-09T04:00:00Z" } : { ok: true }));
      const held = organ.events.find(e => e.type === 'signal.sent' && e.kind === 'brain-held');
      const elsewhere = r.door.ask({ role: 'elan', host: 'host-b', candidates: [catalogCandidate(policy, 'claude-acp')!, catalogCandidate(policy, 'grok')!] });
      r.clock.ms = Date.parse('2026-12-09T05:00:00Z');
      const afterReset = r.door.ask({ role: 'elan', host: 'host-b', candidates: [catalogCandidate(policy, 'claude-acp')!, catalogCandidate(policy, 'grok')!] });
      r.clock.ms = T0;
      const codex = r.door.ask({ role: 'hand-hard', host: 'host-a' });
      return verdict(ctx, [
        { reason: 'the first Elan did not think with Claude', ok: organ.routes[0] === 'claude-acp' },
        { reason: 'the re-split Elan did not get grok', ok: organ.routes[1] === 'grok' },
        { reason: 'no brain-held signal on the organ', ok: !!held && String(held.text).includes('quota') },
        { reason: 'Claude was not held on another host', ok: elsewhere.ok && elsewhere.id === 'grok' },
        { reason: 'Claude did not come back after its reset', ok: afterReset.ok && afterReset.id === 'claude-acp' },
        { reason: 'codex rotation did not spend the soonest-resetting window', ok: codex.ok && codex.id === 'terra-c' && codex.why.includes('rotation') },
        { reason: 'codex at cap was not skipped', ok: codex.skipped.some(s => s.id === 'terra-default' && s.why.includes('cap')) },
      ]);
    },
  },
  {
    id: 'BRAIN-DOOR-PAID-IN-BUDGET',
    title: 'every subscription out → the credit route, only while the account policy allows credits',
    async run(ctx) {
      const r = rig(ctx, 'paid', { usage: [{ provider: 'grok', account: 'default', usedPercent: 90, status: 'ok' }] });
      const policy = r.door.policy().policy!;
      r.door.signin('host-b', 'claude', false, 'sim');
      r.door.signin('host-b', 'agy', false, 'sim');
      const cands = ['luna-openrouter', 'gemini-acp', 'claude-acp', 'grok'].map(id => catalogCandidate(policy, id)!);
      const c = r.door.ask({ role: 'voice', host: 'host-b', candidates: cands });
      const subFirst = r.door.ask({ role: 'voice', host: 'host-a', candidates: cands });
      return verdict(ctx, [
        { reason: 'the credit route was not taken when every subscription was out', ok: c.ok && c.id === 'luna-openrouter' && c.billing === 'credit' },
        { reason: 'a credit route was taken while a subscription could think', ok: subFirst.ok && subFirst.billing === 'subscription' },
        { reason: 'no card should be raised while a brain exists', ok: r.cards.length === 0 },
      ]);
    },
  },
  {
    id: 'BRAIN-DOOR-OVERLOAD-REROUTE',
    title: 'overload mid-run → a receptor fact in the ledger → failover to the next brain; held five minutes, then back',
    async run(ctx) {
      const r = rig(ctx, 'overload');
      const first = r.door.ask({ role: 'hand-hard', host: 'host-b' });
      if (!first.ok) return { ok: false, diff: first.refused, reason: 'no first brain' };
      const next = r.door.failover({ role: 'hand-hard', host: 'host-b', tried: [], failed: first, error: '529 overloaded_error: server is overloaded', consumer: 'sim-child' });
      const fresh = r.door.ask({ role: 'hand-hard', host: 'host-a' });
      r.clock.ms = T0 + 6 * 60_000;
      const later = r.door.ask({ role: 'hand-hard', host: 'host-a' });
      const lines = readFileSync(r.ledger, 'utf8').trim().split('\n').map(l => JSON.parse(l) as Record<string, unknown>);
      return verdict(ctx, [
        { reason: 'failover did not move to another brain', ok: next.ok && next.id !== first.id },
        { reason: 'a new run on another host still took the overloaded account', ok: fresh.ok && fresh.id !== first.id },
        { reason: 'the overloaded brain did not come back after its hold', ok: later.ok && later.id === first.id },
        { reason: 'no overload fact in the ledger', ok: lines.some(l => l.fact === 'fail' && l.class === 'overload' && l.route === first.id) },
      ]);
    },
  },
  {
    id: 'BRAIN-DOOR-BUDGET-OUT-CARD',
    title: 'subscriptions out and the credit budget spent → a refusal flagged all-out, exactly one card, the fleet hook says why',
    async run(ctx) {
      const r = rig(ctx, 'budget-out', {
        usage: [{ provider: 'grok', account: 'default', usedPercent: 90, status: 'ok' }],
        veto: (c) => (c.billing === 'credit' ? 'openrouter:default credits OFF — daily_credit_budget 300 reached' : null),
      });
      const policy = r.door.policy().policy!;
      r.door.signin('host-b', 'claude', false, 'sim');
      r.door.signin('host-b', 'agy', false, 'sim');
      const cands = ['gemini-acp', 'claude-acp', 'grok', 'luna-openrouter'].map(id => catalogCandidate(policy, id)!);
      const a = r.door.ask({ role: 'voice', host: 'host-b', candidates: cands });
      const b = r.door.ask({ role: 'voice', host: 'host-b', candidates: cands });
      const fleet = fleetBrainCheck({ stage: 'elan' }, { host: 'host-b', kind: 'child-harness' }, r.door);
      return verdict(ctx, [
        { reason: 'the ask did not refuse', ok: !a.ok && !b.ok },
        { reason: 'the refusal is not flagged all-out', ok: !a.ok && a.allOut },
        { reason: 'the refusal does not name the budget', ok: !a.ok && a.refused.includes('daily_credit_budget') },
        { reason: 'not exactly one card', ok: r.cards.length === 1 },
        { reason: 'the fleet hook did not name the reason', ok: typeof fleet === 'string' && fleet.startsWith('no healthy brain on host-b/child-harness') },
      ]);
    },
  },
  {
    id: 'BRAIN-DOOR-PERMANENT-CAPSULE-SCOPE',
    title: 'A permanent remote capsule uses the serving HQ relay and returns to its existing draw when the relay dies',
    async run(ctx) {
      const { policy } = loadRelayPolicy(join(import.meta.dir, '../../../../graphs/policies/llm/mix.yaml'));
      const acc = loadFleetConductorPolicy().placement.account;
      const pick: Parameters<typeof accountPinFor>[2] = (provider) => provider === acc.preemptible.fallbackProvider
        ? { verdict: 'credits', provider, account: null, model: 'fixture/fallback', why: 'credits open' }
        : { verdict: 'subscription', provider, account: 'fixture-account', model: null, why: 'window open' };
      // The capsule host has no vendor login: an HQ relay session, else the mirrored codex account.
      const r = rig(ctx, 'capsule-relay');
      for (const p of policy.order) r.door.signin('hq', p, true, 'sim');
      const url = 'http://100.64.0.8:7841';
      const place = (onHq: boolean, alive: boolean, hasToken = true) => {
        const serving = readRelayUrl(`${url}\n1234\n`, () => alive);
        const relay = relayPinFacts(serving.url, policy, serving.why, { kind: 'fleet-capsule', onHq }, () => hasToken);
        return accountPinFor(false, acc, pick, relay, missionBrainFor(r.door, { backends: policy.order.map(id => ({ id, provider: id })), hqHost: 'hq',
          probe: () => 'not signed in', account: (_h, _p, account) => account === 'team' ? null : 'not mirrored', relay: () => relay.url ? { url: relay.url } : { why: relay.why } },
        { host: 'hand-a', native: true, relay: true, capsule: true }));
      };
      const remote = place(false, true);
      const hq = place(true, true);
      const dead = place(false, false);
      const noToken = place(false, true, false);
      return verdict(ctx, [
        { reason: 'the permanent remote capsule did not receive the relay pin', ok: remote.account === null
          // the first enabled backend of the live hq_relay.order (HQ-RELAY-SESSIONS-AGY-FIRST 12-11: agy, was claude) — read, not pinned
          && remote.env?.ELANOUS_LLM_MODEL === `hq:${policy.order.find(id => policy.backends[id]?.enabled)}` && remote.env.ELANOUS_BRAIN_RELAY_URL === url
          && remote.env.ELANOUS_BRAIN_RELAY_FALLBACK_MODEL === undefined },
        { reason: 'the HQ capsule lost its existing draw', ok: hq.account === 'team' && !hq.env?.ELANOUS_BRAIN_RELAY_URL
          && hq.why.includes('this body runs on HQ') },
        { reason: 'the stale relay did not fall back to the draw with a reason', ok: dead.account === 'team'
          && !dead.env?.ELANOUS_BRAIN_RELAY_URL && dead.why.includes('relay process 1234 is gone') },
        { reason: 'the capsule without a relay token lost its existing draw', ok: noToken.account === 'team'
          && !noToken.env?.ELANOUS_BRAIN_RELAY_URL && noToken.why.includes('no usable brain-relay token') },
      ]);
    },
  },
  {
    id: 'BRAIN-FAULT-IS-READ-FROM-THE-CALL',
    title: 'What a finished body wrote about its work holds no account; what its brain call answered does',
    async run(ctx) {
      // The words of 12-23 and 12-24, in the form a body hands them over. Each held a subscription for the whole fleet, up to an hour.
      const run = 'last reply: graph no-terminal · engine graph · run run-1 · kinds agent 5 · decision 2 · gate 3';
      const work = [
        `${run} · gave up with work left: red again after a repair: «src/cli/pr-cli-base-guard.test.ts > heavy-remote landing still refuses a confirmed non-main base (src/cli/pr-cli-base-gu»`,
        'incomplete blocked · body-wrap: limit reached: «continue» 2 times for work-left · tried: work-left: continue, some errors gone · turns 5 · session s-1 · last reply: https://example.test/pull/1',
        'incomplete blocked · implement-abort=no-diff · terminal aborted (failed) · turns 1 · session run-2 · last reply: CAPSULE_NO_CHANGE HQ-OVERLOAD-CAUSE-UNKNOWN base=2aee28d69384',
        'incomplete blocked · implement-abort=tool-budget-no-change · turns 1 · session run-3 · last reply: CAPSULE_NO_CHANGE SCHEDULE-DEMAND-OVER-CAPACITY base=95d742efb0f8',
        'incomplete blocked · terminal parked (failed) · turns 1 · session run-4 · last reply: CAPSULE_NO_CHANGE TIMEOUT-KILL-AFTER-EVERYWHERE base=2aee28d69384',
        `${run} · gave up with work left: red again after a repair: «LLM API 429: a rate limit is retried once»`,
        'incomplete blocked · turns 1 · session run-7 · last reply: 429 tokens in 500 files were read, nothing to change',
      ];
      const calls: [string, string][] = [
        ['policy', 'brain supply: no brain supplied for code (fleet-batch@far#1): terra-model — Codex account refused: acct-b — override until 2027-01-05'],
        ['overload', 'incomplete blocked · turns 1 · session run-5 · last reply: LLM API 529: {"error":{"type":"overloaded_error","message":"Overloaded"}}'],
        ['overload', '529 overloaded_error: server is overloaded'],
        ['overload', 'incomplete blocked · turns 1 · session run-6 · last reply: 529 overloaded_error: server is overloaded'],
        ['network', 'Error: getaddrinfo ENOTFOUND api.example.test'],
        ['quota', `incomplete blocked · subagent incomplete or aborted: You've hit your usage limit · turns 2`],
        ['auth', '401 Unauthorized — no API key'],
      ];
      const seen = (name: string, error: string) => {
        const r = rig(ctx, name), out = r.door.report({ host: 'far', candidate: { id: 'terra-b', provider: 'codex', account: 'acct-b' }, result: { ok: false, error }, consumer: 'fleet-capsule', fromBody: true });
        return { cls: out.class, held: r.door.holdNow('far', 'codex', 'acct-b') };
      };
      const free = work.map((w, i) => seen(`work-${i}`, w)), held = calls.map(([, w], i) => seen(`call-${i}`, w));
      // Reports that only sound like a fault are counted for each route: more than five in half an hour leave one line. A new process counts on.
      const many = rig(ctx, 'many'), lines: Record<string, unknown>[] = [], say = (min: number, i: number, error = work[0]!) => {
        many.clock.ms = T0 + min * 60_000;
        new BrainDoor({ ...many.io, warn: (event, data) => { if (event === 'unread-faults') lines.push(data); } })
          .report({ host: 'far', candidate: { id: 'terra-b', provider: 'codex', account: 'acct-b' }, result: { ok: false, error }, consumer: `fleet-capsule-${i}`, fromBody: true });
      };
      for (let i = 0; i < 5; i++) say(i, i);
      for (let i = 0; i < 9; i++) say(5, 20 + i, 'incomplete blocked · no diff was made');   // plain failed work says nothing about a brain
      const five = lines.length; say(6, 5); say(7, 6);
      const later = lines.length; for (let i = 0; i < 5; i++) say(60 + i, 40 + i);
      // A caller that hands over one call's own error is read as before.
      const own = rig(ctx, 'own').door.report({ host: 'far', candidate: { id: 'terra-b', provider: 'codex', account: 'acct-b' }, result: { ok: false, error: 'the server is overloaded' }, consumer: 'llm.turn' });
      return verdict(ctx, [
        ...free.map((x, i) => ({ reason: `a report about the work held the account: ${x.cls} · ${work[i]!.slice(-60)}`, ok: x.cls === 'unknown' && x.held === null })),
        ...held.map((x, i) => ({ reason: `a real ${calls[i]![0]} answer held nothing: ${x.cls} · ${x.held}`, ok: x.cls === calls[i]![0] && x.held !== null })),
        { reason: `the lines about unread faults: ${five}, ${later}, ${lines.length}`, ok: five === 0 && later === 1 && lines.length === 1 && lines[0]!.count === 6 && lines[0]!.looksLike === 'policy' },
        { reason: `one call's own error was not read: ${own.class}`, ok: own.class === 'overload' },
      ]);
    },
  },
];

export const simWorldScenarios = brainDoorScenarios;
