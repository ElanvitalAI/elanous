// Done-when: The first requested capsule can reach the relay without a URL pin and earns hand with its own receipt.
// Done-when: Another eligible hand cannot mask a relay outage or prevent recovery.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { proofRequestPath, type SpotProofRequest } from '../../../kit/fleet-conductor/spot-proof.js';
import { readRelayUrl, writeKitRelayUrl, writeRelayUrl } from '../../../llm/brain-relay/serve-facts.js';
import { nodeFacts, nodeOnboard, readHandProof, saveFleet, type SpotRelayKit } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import type { SimWorldScenario } from '../types.js';
import { relayCli } from './spot-relay-cli.js';

const id = 'GOAL-SPOT-RELAY-KIT-POSTLAND-CORE-PROOF';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'First proof uses the spot relay kit and a held peer recovers independently',
  async run(ctx) {
    const dir = ctx.universeRoot!;
    mkdirSync(dir, { recursive: true });
    const fail = (diff: string) => ({ ok: false as const, diff });
    const hq = join(dir, 'serving');
    const file = (state: string) => join(state, 'brain-relay', 'url');
    const endpoint = `https://${id.toLowerCase()}-${ctx.seed}.invalid`;
    writeRelayUrl(endpoint, file(hq));
    const serving = () => readFileSync(file(hq), 'utf8');
    const before = serving();
    if ((await relayCli(hq, ['set-url', endpoint], endpoint, false)).ok || serving() !== before) return fail('HQ pid file changed');
    const leases = new Set<string>();
    let advertised = true, renewable = true, answering = true;
    let output: string | null = null;
    const relay: SpotRelayKit = {
      hqUrl: () => readRelayUrl(advertised ? serving() : null, pid => pid === process.pid),
      writeUrl: async (host, url) => ({ ok: writeKitRelayUrl(url, file(join(dir, host))), detail: 'kit' }),
      renew: async host => {
        if (renewable) leases.add(host);
        return { ok: renewable, detail: renewable ? 'renewed' : 'refused' };
      },
      status: host => relayCli(join(dir, host), ['status', '--json'], endpoint, leases.has(host), answering),
    };
    const hands = (): string[] => Object.keys(w.registry).filter(h => (w.registry[h]!.roles as string[]).includes('hand'));
    const w = spotWorld(dir, { relay, conductorDir: dir, launchHosts: hands, readBatch: () => output,
      relayRoom: async () => ({ slots: 1 }), lease: async () => ({ ok: true, detail: 'leased' }),
      stageSlots: () => ({ stages: { impl: { queueDepth: 0 } } }) });
    try {
      const ledger = readLedger({ dir });
      const save = () => writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
      const repair = loadFleetConductorPolicy().board.kinds.find(k => k.repairsPr)!;
      const key = repair.prefix + 7;
      ledger.goals[key] = { id: key, kind: repair.kind, status: 'verified', at: w.now.toISOString(), priority: 'P0',
        world: 'supervisors', version: '0.4.23', title: key, done: key, why: key, goal: key, route: 'goal', attempts: 0, triedHosts: [] };
      save();
      w.setPressure(false);
      await w.walk('guardian-spot-workers');
      const first = w.fleet().workers[0]!;
      const offer = w.deps().policy.offers.find(o => o.id === first.offerId)!;
      if (hands().length || readHandProof(w.deps(), offer.imageFamily)) return fail('premature hand or proof');
      const request: SpotProofRequest = JSON.parse(readFileSync(proofRequestPath(dir), 'utf8'));
      if (request.host !== first.host) return fail('wrong proof host');
      // The capsule can emit its synthetic receipt only after an independent CLI call on the requested host.
      const probe = await relay.status(request.host);
      if (!probe.ok) return fail(`first proof cannot reach relay: ${probe.detail}`);
      output = JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [
        { id, state: 'done', summary: `CHILD_RESULT ${id} pr=42 head=aaaaaaaaaaaa` },
      ] });
      ledger.batches.probe = { host: first.host, id: 'probe', at: request.at, proofRequest: request.at,
        account: null, goals: [id], state: 'harvested' };
      save();
      // Ready before the image had its proof: it waited on that alone, so the same round lets it in.
      const waiter = w.deps().newHost!(offer), early = w.fleet();
      early.workers.push({ ...w.fleet().workers[0]!, host: waiter, handHeld: `no fleet capsule PASS yet on image ${offer.imageFamily} (spot-workers hand-proof)` });
      saveFleet(w.deps(), early);
      await nodeFacts(w.deps());
      if (!hands().includes(waiter)) return fail('a spot that was ready before the proof stayed without hand');
      if (!hands().includes(first.host) || readHandProof(w.deps(), offer.imageFamily)?.envelopes[0]?.pr !== 42) return fail('proof did not promote');

      const fleet = w.fleet();
      const peer = w.deps().newHost!(offer);
      fleet.workers.push({ ...first, host: peer, state: 'onboarding', roles: [] });
      saveFleet(w.deps(), fleet);
      advertised = ctx.seed % 2 === 0;
      renewable = !advertised;
      await nodeOnboard(w.deps(), peer);
      const row = () => w.fleet().workers.find(x => x.host === peer)!;
      const held = (why: string) => row().handHeld?.startsWith('relay: ' + why) && !hands().includes(peer) && hands().includes(first.host);
      if (!held(advertised ? 'no-token' : 'missing-url')) return fail('peer hold missing');
      const checks = () => w.events().filter(e => e.host === peer && e.kind === 'relay-ready').length;
      advertised = renewable = true;
      answering = false;
      const wait = w.deps().policy.onboard.relayRetryMin;
      await nodeFacts(w.deps());
      if (checks() !== 1) return fail('repeated check inside backoff');
      w.tick(wait);
      await nodeFacts(w.deps());
      if (!held('unreachable') || !row().handHeld?.includes('HTTP 503') || checks() !== 2) return fail('outage was not held');
      if (ctx.seed % 2) ledger.goals[key]!.status = 'done';
      save();
      answering = true;
      w.tick(wait);
      await nodeFacts(w.deps());
      await nodeFacts(w.deps());
      if (!row().roles?.includes('hand') || row().handHeld || hands().length !== 3 || checks() !== 3) return fail('peer did not recover exactly once');
      // 12-23 43c7fb74: HQ refuses the reclaim test signal of a machine no cloud takes back. A fixed server still gets hand, a spot does not.
      relay.notice = async () => ({ ok: false, detail: 'exit 1' });
      const got = async (market: 'on-demand' | 'spot') => {
        const now = w.fleet(), host = w.deps().newHost!(offer);
        now.workers.push({ ...first, host, market, fixed: market !== 'spot', state: 'onboarding', roles: [] }); saveFleet(w.deps(), now);
        await nodeOnboard(w.deps(), host);
        return { hand: hands().includes(host), held: w.fleet().workers.find(x => x.host === host)!.handHeld ?? null };
      };
      const fixed = await got('on-demand'), spot = await got('spot');
      ctx.recorder.event('reclaim-notice', { fixed, spot });
      if (!fixed.hand || fixed.held || spot.hand || !spot.held?.startsWith('relay: no-notice')) return fail('reclaim notice: ' + JSON.stringify({ fixed, spot }));
      return { ok: true };
    } finally { w.restoreEnv(); }
  },
}];
