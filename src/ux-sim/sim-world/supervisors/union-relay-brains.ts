// UNION-RELAY-BRAINS: members on hosts with no login think with HQ's subscriptions. The union, the captain, the launch and the relay policy are real;
// the host, git, the door's answers and the workers are synthetic.
import assert from 'node:assert/strict';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { captainCodeStart } from '../../../kit/elan-organ/captain-code.js';
import { runUnionImplementation } from '../../../kit/elan-organ/union-impl.js';
import { unionReviewRoute } from '../../../kit/elan-organ/union-impl-live.js';
import { answeredProvider, relayElanBrain } from '../../../kit/elan-organ/union-relay.js';
import { elanBrain, liveRouteLookup, loadBrainFamilies } from '../../../kit/elan-organ/brain.js';
import { loopVoicePolicy } from '../../../loop-agent/role-llm.js';
import { namedRelayPin, relayShut } from '../../../kit/fleet-conductor/named-relay-pin.js';
import { loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { brainReceiptFor, loadSupplyContract, type BrainSupplyPort } from '../../../kit/brain-supply/index.js';
import { liveRelayPolicy, liveRelayRef } from '../../../llm/brain-relay/policy.js';
import { liveBatchRemote } from '../../../worker/fleet-batch-remote.js';
import type { SimWorldScenario } from '../types.js';

const modes = ['THREE-SUBSCRIPTIONS', 'REVIEW-SPILLS', 'RELAY-SHUT', 'UNNAMED', 'SAME-PAYER', 'LAUNCH'] as const;
const base = 'a'.repeat(40), url = 'http://100.64.0.9:7841';
const refOf = (backend: string) => liveRelayRef(liveRelayPolicy().policy.backends[backend]!);
const reach = { facts: { url, backend: 'agy', why: 'synthetic' }, known: true };

/** A door whose ledger calls Claude usable on every host. No host is signed in to it. */
const door = () => {
  const rows = ['codex', 'agy', 'claude'].map(id => ({ id: `route-${id}`, provider: refOf(id).provider!, model: refOf(id).ref!, accounts: [] as string[] }));
  return { policy: () => ({ policy: null, errors: [] }), candidatesFor: () => rows,
    ask: (i: { candidates?: typeof rows; admit?: (c: { id: string; provider: string }) => string | null }) => {
      const why: string[] = [];
      for (const c of i.candidates ?? rows.filter(r => r.id === 'route-claude')) { const no = i.admit?.(c) ?? null; if (!no) return { ok: true, id: c.id, provider: c.provider, skipped: [] }; why.push(`${c.id}: ${no}`); }
      return { ok: false, refused: why.join(' · ') || 'not signed in', skipped: [] };
    } } as unknown as NonNullable<Parameters<typeof unionReviewRoute>[2]>;
};
const ports = (shut: string | null) => ({ hqHost: 'hq', ready: (host: string) => `${host} has no live login`, shut: () => shut, relays: ['agy', 'codex', 'claude'].map(id => ({ id, provider: refOf(id).provider! })) });

async function launch(): Promise<void> {
  const policy = loadFleetConductorPolicy(), pick = () => ({ verdict: 'ok', provider: 'openrouter', model: 'fallback-model', why: 'synthetic' });
  const named = (brain: string | undefined, r: Partial<typeof reach> & { only?: string[] } = {}) => namedRelayPin(policy, 'far', false, brain, () => ({ ...reach, ...r }), pick);
  assert.equal(named('terra-default'), null); assert.equal(named(undefined), null);
  const pin = named('hq:agy')!;
  assert.equal(pin.env!.ELANOUS_LLM_MODEL, 'hq:agy'); assert.equal(pin.env!.ELANOUS_BRAIN_RELAY_URL, url);
  assert.match(named('hq:agy', { only: ['codex'] })!.why, /opens hq:codex only/); assert.match(named('hq:agy', { known: false })!.why, /not an HQ relay brain/);
  assert.match(relayShut('agy', { ...reach, facts: { url: null, backend: null, why: 'no key' } })!, /no key/);
  // The launch line carries the asked session, not the one the host would get by itself.
  const lines: string[] = [];
  const exec = (argv: readonly string[]): ChildProcessWithoutNullStreams => { lines.push(argv.at(-1)!); return spawn(process.execPath, ['-e', argv.at(-1)!.includes('fleet batch') ? 'process.exit(255)' : `console.log('${base}')`]); };
  const dispatch = (r: typeof reach, harvestAtHq = true) => liveBatchRemote('https://example.invalid/repo', 60_000, { exec, policy, pin: () => ({ account: 'own', why: 'own login' }), namedPin: (p, h, s, b) => namedRelayPin(p, h, s, b, () => r, pick) }, { harvestAtHq });
  const goal = { id: 'g', goal: 'change', brain: 'hq:agy', body: 'subagent', verb: 'make', base } as unknown as Parameters<ReturnType<typeof liveBatchRemote>['run']>[1];
  await dispatch(reach).run('far', goal, new AbortController().signal).catch(() => null);
  const line = lines.find(l => l.includes('fleet batch'))!.replace(/[\\']/g, '');
  assert.match(line, / ELANOUS_LLM_MODEL=hq:agy /); assert.doesNotMatch(line, /=own /);
  lines.length = 0;
  const shut = await dispatch({ ...reach, facts: { url: null, backend: null, why: 'no key' } } as unknown as typeof reach).run('far', goal, new AbortController().signal);
  assert.ok(shut.state === 'finished' && shut.envelope.state === 'refused' && /no key/.test(shut.envelope.summary), JSON.stringify(shut)); assert.ok(!lines.some(l => l.includes('fleet batch')));
  // A plain batch hands out no HQ session. It says so instead of letting the host think with its own login.
  const plain = await dispatch(reach, false).run('far', goal, new AbortController().signal);
  assert.ok(plain.state === 'finished' && plain.envelope.state === 'refused' && /hq:agy is not handed/.test(plain.envelope.summary), JSON.stringify(plain)); assert.ok(!lines.some(l => l.includes('fleet batch')));
  // A review slice that names its brain gets that one or a reason, never another.
  const review = (made: string[], asked?: string) => unionReviewRoute(['far'], new Set(made), door(), ports(null), asked) as { id?: string; refused?: string };
  assert.equal(review([]).id, 'hq:codex'); assert.equal(review([], 'hq:agy').id, 'hq:agy'); assert.match(review([refOf('agy').provider!], 'hq:agy').refused!, /wrote the change/);
  // On the host the asked session is the supplied brain. Another name still walks the ladder.
  const port = { resolve: () => null, now: () => 0 } as unknown as BrainSupplyPort, held = { env: pin.env!, backend: 'agy', why: 'pin' };
  const supply = (brain: string) => brainReceiptFor({ who: 'w', what: 'g', shape: 'code', how_many: 1, brain }, loadSupplyContract(), port, held);
  const got = await supply('hq:agy'); assert.ok(got.ok && got.receipt.brain.model === 'hq:agy'); assert.equal((await supply('hq:grok')).ok, false);
}

export const simWorldScenarios: readonly SimWorldScenario[] = modes.map(mode => ({
  id: `GOAL-UNION-RELAY-BRAINS-${mode}`, title: `Union members think over the HQ relay: ${mode}`,
  async run(ctx) {
    if (mode === 'LAUNCH') { await launch(); return { ok: true }; }
    const routes = liveRouteLookup(), families = loadBrainFamilies(), voices = loopVoicePolicy();
    const resolve = (name: string) => { const b = relayElanBrain(name, 'elan-worker', voices, routes, families) ?? elanBrain({ agent: 'elan-worker', member: name }, voices, routes, families);
      if ('refused' in b) throw Error(b.refused); return b; };
    assert.equal(answeredProvider({ provider: 'acp:hq', model: 'nobody-knows' }), null); assert.equal(answeredProvider({ provider: 'grok', model: 'g' }), 'grok');
    assert.equal(answeredProvider({ provider: 'acp:agy', model: 'g' }), refOf('agy').provider);
    let head = base, n = 0, prs = 0; const asked: Record<string, string> = {}, delivered = new Map<string, string>();
    const git = (args: readonly string[]) => {
      if (args[0] === 'rev-parse') return head;
      if (args[0] === 'ls-remote') return `${delivered.get(args.at(-1)!)}\t${args.at(-1)}`;
      if (args[0] === 'merge') head = args.at(-1)!;
      return args[0] === 'rev-list' ? '1' : args[0] === 'diff' ? 'change.ts\0' : '';
    };
    const slots = { alpha: 2, beta: 2, gamma: 2 };
    const start = captainCodeStart(async () => { throw Error('Unexpected local body'); }, {
      code: () => true, source: () => ({ branch: 'OP/union-sim', base }), localHost: 'captain', git, sleep: async () => {}, room: () => ({ slots, skipped: [] }),
      remote: { leaseMs: 1, ready: async () => true, async run(_host, unit) {
        const name = unit.goal.split('\n')[0]!, sha = (++n).toString(16).padStart(40, '0'); asked[name] = unit.brain!; delivered.set(`refs/heads/${unit.branch}`, sha);
        // Every host reaches HQ only. Terra is what a member gets that names nothing.
        const backend = name === 'review' && mode === 'REVIEW-SPILLS' ? 'codex' : unit.brain!.startsWith('hq:') ? unit.brain!.slice(3) : 'codex';
        return { state: 'finished' as const, envelope: { id: name, goal: unit.goal, lane: '', workerId: 'w', left: [], state: 'done' as const, summary: 'done', pid: n,
          measurement: { driver: unit.body!, rss_mb: 1024, minutes: 60, source: 'synthetic' }, // UNNAMED: a relayed maker that does not say who answered. SAME-PAYER: the reviewer answers under another name of a maker's subscription.
          ...(mode === 'UNNAMED' && name === 'make-1' ? {} : { answeredBy: [mode === 'SAME-PAYER' && name === 'review' ? { provider: 'other-name', model: 'm' } : { provider: 'acp:hq', model: refOf(backend).ref }] }),
          selectedBrain: { name: unit.brain!, model: unit.brain!, billing: 'subscription' },
          code: { kind: 'CODE' as const, branch: unit.branch!, base: unit.base!, head: sha, files: ['change.ts'], tests: { head: sha, command: 'bun test change.test.ts', exitCode: 0, receipt: 'PASS' } } } };
      } },
    });
    const root = join(ctx.universeRoot, mode);
    const result = await runUnionImplementation(root, 'fixture-cell', 'Union change', {
      git, start, hosts: () => Object.keys(slots), clock: { now: () => 0, wait: async () => { await Bun.sleep(1); } },
      decompose: async () => [{ id: 'm0', role: 'make', goal: 'make-0' }, { id: 'm1', role: 'make', goal: 'make-1', brain: 'hq:agy' }, { id: 'r', role: 'research', goal: 'research' },
        { id: 'v', role: 'verify', goal: 'verify' }, { id: 'w', role: 'review', goal: 'review' }],
      body: () => 'child-harness', payer: provider => provider === 'other-name' ? refOf('agy').provider! : provider,
      brain: (role, _i, level = 0, makers = new Set<string>(), avoid = [], brain) => {
        const reviewer = role === 'review' ? unionReviewRoute(Object.keys(slots).filter(h => !avoid.includes(h)), makers, door(), ports(mode === 'RELAY-SHUT' ? 'no key' : null)) : null;
        if (reviewer && 'refused' in reviewer) throw Error(reviewer.refused);
        return { ...resolve(reviewer?.id ?? (level ? undefined : brain) ?? 'terra-default'), ...(reviewer ? { host: reviewer.host } : {}) };
      },
      door: { async open(_need, _brain, go) { const handle = await go(); return 'refused' in handle ? handle : { body: handle.elan, host: handle.host, handle }; }, release() {} },
      pr: async () => ++prs, autopsy: async () => 'retry', accept: async (pr, pin) => ({ pr, head: pin, url: `https://example.invalid/pull/${pr}`, checks: 'unmeasured', landed: false }),
    }, `relay-${mode}`);
    const receipt = JSON.parse(readFileSync(join(root, 'union-receipts.jsonl'), 'utf8').trim().split('\n').at(-1)!) as { verbs: { unit: string; ok: boolean; body: string; brain: string; why?: string }[] };
    ctx.recorder.event('union.relay-brains', { mode, asked, verbs: receipt.verbs, failure: result.failure });
    if (mode === 'UNNAMED') { assert.equal(result.ok, false); assert.equal(prs, 0); assert.ok(!receipt.verbs.some(v => v.unit === 'm1' && v.ok)); assert.match(JSON.stringify([result.failure, receipt]), /did not say which model answered/); return { ok: true }; }
    const made = Object.fromEntries(receipt.verbs.filter(v => v.ok).map(v => [v.unit, `${v.body} ${v.brain}`]));
    assert.equal(made.m0, `${refOf('codex').provider} ${refOf('codex').ref}`); assert.equal(made.m1, `${refOf('agy').provider} ${refOf('agy').ref}`); assert.equal(asked['make-1'], 'hq:agy');
    if (mode === 'THREE-SUBSCRIPTIONS') { assert.equal(asked.review, 'hq:claude'); assert.equal(made.w, `${refOf('claude').provider} ${refOf('claude').ref}`); assert.equal(result.ok, true, JSON.stringify(result.failure)); assert.equal(prs, 1); }
    else { assert.equal(made.w, undefined); assert.equal(result.ok, false); assert.match(result.failure!, mode !== 'RELAY-SHUT' ? /another body kind/ : /No brain can review.*no live login.*no key/s); }
    return { ok: true };
  },
}));
