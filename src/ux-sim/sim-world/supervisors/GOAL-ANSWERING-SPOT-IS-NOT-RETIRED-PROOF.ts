// ANSWERING-SPOT-IS-NOT-RETIRED · pure rules on the shipped policy files, synthetic hosts.
// S: 12-23 09:08 HQ's own link broke for minutes: four working spots and one on its way back were retired. 10:08 a spot that had answered 92 s
//    before was retired again: the repair ladder read «registry health onboarding» as a failed boot, put it down, and the next rule retired what is down.
// Q: does a spot keep its place while it answers, does one that is really gone still leave, and does one retired by mistake come back by itself?
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseBoardPolicy } from '../../../kit/res-organs/situation-board.js';
import { calm, POLICY } from '../../../kit/res-organs/world-scenes.js';
import { worldRows, type HostView } from '../../../kit/res-organs/world-rows.js';
import { emptyFleet, nodeFacts, saveFleet } from '../../../res-graphs/spot-workers.js';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import { eligibility, hostsByTag } from '../../../kit/resource-facts/route.js';
import { hostRowOf, writeHost } from '../../../resource-ledger/host-registry.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { readWorldView } from '../../../resource-ledger/room-view.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-ANSWERING-SPOT-IS-NOT-RETIRED-PROOF', title: 'A spot that answered minutes ago is not retired; one that is gone is',
  async run(ctx) {
    try {
      const world = calm(), ago = (min: number) => new Date(world.nowMs - min * 60_000).toISOString(); // not-policy: ms in a minute
      const spot = (host: string, h: Partial<HostView>): HostView => ({ host, spot: true, hq: false, state: 'active', health: 'down', lastSeenAt: ago(1), probed: true, leaseState: null, load1: 2, ncpu: 16, onboard: null, ...h });
      const retired = (hosts: HostView[]) => worldRows({ ...world, hosts }, POLICY).choices.flatMap(c => c.action === 'spot-retire' ? [c.target] : []);
      // C1 the server of 10:08, and C2 the break of 09:08: four at once, last heard 5 to 10 minutes before
      const back = retired([spot('back', { lastSeenAt: ago(1.5), reachable: true })]);
      const broken = retired(['a', 'b', 'c', 'd'].map((h, i) => spot(h, { health: 'ready', liveHealth: 'unhealthy', reachable: false, lastSeenAt: ago(5 + i) })));
      // E1 gone for longer than the policy's line · E2 its machine was stopped minutes ago · E3 it never answered: each still leaves
      const gone = retired([spot('silent', { lastSeenAt: ago(POLICY.hostSeenStaleMin + 1) }), spot('stopped', { leaseState: 'stopped', leaseAt: ago(4), lastSeenAt: ago(5) }), spot('never', { lastSeenAt: null })]);
      // C3 the ladder: a server on its way back is not a failed boot; a failed onboarding step still is
      const board = parseBoardPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/guardian-situation-board.yaml'), 'utf8'));
      const classOf = (why: string) => board.policy!.classes.find(c => c.match.test(why))?.id;
      const classes = ['registry health onboarding (22분)', 'onboard failed: source_tree_fresh', 'onboarding step 3 failed'].map(classOf);
      ctx.recorder.event('spot.retire', { back, broken, gone, classes });
      assert.deepEqual([back, broken, gone], [[], [], ['silent', 'stopped', 'never']]);
      assert.deepEqual(classes, ['registry', 'boot-failure', 'boot-failure']);

      // C4 retired by the reflex, and the machine answers again: the next pass of the spot graph puts it back, to «onboarding», once.
      // E4 still silent, E5 retired by a person, E6 its machine was ended: each stays out.
      // E7 the reflex retired it, and a person retires it again for a repair after this pass read the ledger: the person's word stands
      const root = join(ctx.universeRoot, 'back'); mkdirSync(root, { recursive: true });
      const w = spotWorld(root);
      try {
        const ledgerPath = join(root, 'world.jsonl'), d = () => ({ ...w.deps(), worldLedgerPath: ledgerPath }), offer = d().policy.offers.find(o => o.market === 'spot')!;
        const why = { answers: '[reflex] unhealthy', raced: '[reflex] unhealthy', silent: '[reflex] unhealthy', person: 'taken out for a repair', ended: 'spot terminated (failed)' };
        const hosts = Object.keys(why) as (keyof typeof why)[], at = w.now.toISOString();
        saveFleet(d(), { ...emptyFleet(), workers: hosts.map(host => ({ host, offerId: offer.id, provider: offer.provider, region: offer.region, market: offer.market, zone: offer.zone, type: offer.type,
          instanceId: host, state: host === 'ended' ? 'retired' as const : 'ready' as const, launchedAt: at, stateAt: at, hourlyUsd: offer.maxHourlyUsd, publicIp: null, tailnetIp: null, ...(host === 'ended' ? { endedAt: at } : {}) })) });
        for (const host of hosts) {
          w.cloud[host] = { state: 'running' }; w.registry[host] = {}; if (host !== 'silent') w.load[host] = 1;
          writeHost({ host, op: 'add', kind: 'vm', by: 'GUARDIAN', reason: 'sim', addTags: ['role:gate'] }, { ledgerPath, now: w.now });
          writeHost({ host, op: 'retire', by: 'GUARDIAN', reason: why[host] }, { ledgerPath, now: w.now });
        }
        const deps = d(), signal = deps.res;
        let raced = false;
        const personSteps = () => {
          if (raced || hostRowOf(readWorldView(ledgerPath, w.now).actors, 'answers')?.state !== 'active') return ledgerPath;   // the pass has read the ledger once «answers» is back
          raced = true;
          for (const op of ['restore', 'retire'] as const) writeHost({ host: 'raced', op, by: 'GUARDIAN', reason: 'taken out for a repair' }, { ledgerPath, now: w.now });
          return ledgerPath;
        };
        const silent = { ...deps, get worldLedgerPath() { return personSteps(); }, resAsync: undefined, res: (...a: Parameters<typeof signal>) => a[1] === 'silent' ? { status: 255, stdout: '', stderr: 'no answer' } : signal(...a) };
        const rows = () => { const { actors } = readWorldView(ledgerPath, w.now); return hosts.map(h => { const r = hostRowOf(actors, h); return `${h}:${r?.state}:${r?.health}`; }); };
        await nodeFacts(silent); const once = rows(); await nodeFacts(silent);
        const returns = w.events().filter(e => e.kind === 'registry-return').map(e => [e.host, e.result]);
        ctx.recorder.event('spot.back', { once, again: rows(), returns });
        assert.deepEqual(once, ['answers:active:onboarding', 'raced:retired:retired', 'silent:retired:retired', 'person:retired:retired', 'ended:retired:retired']);
        assert.deepEqual([rows(), returns, raced], [once, [['answers', 'applied'], ['raced', 'noop']], true]);

        // C5 kept in the registry is not kept in work: a spot whose registry health still says «ready» while its live health is bad gets none
        for (const host of ['well', 'ill']) writeHost({ host, op: 'add', kind: 'vm', by: 'GUARDIAN', reason: 'sim', health: 'ready', addTags: ['role:gate', 'billing:spot'] }, { ledgerPath, now: w.now });
        recordWorldEvents((['well', 'ill'] as const).map(host => ({ event: 'world-actor' as const, at, by: 'loop:guardian', actor: { id: `vm:${host}`, kind: 'vm' as const, mode: 'owner' as const, host, meta: { health: host === 'ill' ? 'unhealthy' : 'healthy', paidApproved: true } } })), ledgerPath);
        const facts = resourceFacts({ ledgerPath, policyFile: join(root, 'no-policy.json'), fresh: true, now: w.now });
        const picked = hostsByTag('role:gate', { facts }), ill = facts.hosts.find(h => h.host === 'ill')!;
        const stored = hostRowOf(readWorldView(ledgerPath, w.now).actors, 'ill')?.health, refused = eligibility(ill, 'pregate');
        ctx.recorder.event('spot.work', { stored, reads: ill.registryHealth, picked, refused: refused.why });
        assert.deepEqual([stored, ill.registryHealth, picked, refused.ok], ['ready', 'down', ['well'], false]);
        assert.match(refused.why, /^unhealthy/u);
      } finally { w.restoreEnv(); }
      return { ok: true };
    } catch (e) { return simWorldFailure(e instanceof Error ? e.stack ?? e.message : String(e)); }
  },
}];
