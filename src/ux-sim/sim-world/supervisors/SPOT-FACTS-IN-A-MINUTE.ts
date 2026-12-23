// Process lifecycle (setsid, double-fork, sync-busy, reaper, Windows, inherited-fd) N/A: no process is started here.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { CapRow } from '../../../kit/gate-desk/capacity.js';
import { nodeFacts, nodeGuard, type SpotDeps, type SpotWorker } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import type { SimWorldScenario } from '../types.js';

const HOSTS = Array.from({ length: 10 }, (_, i) => `spot-aws-sim-${i}`), SLOW = HOSTS[3]!, DUE = [HOSTS[1]!, SLOW, HOSTS[7]!];

/** 12-23 14:10: ten spots, one relay key after another, 30 s each. The round spent 5 to 6.6 min on facts before it could launch. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-FACTS-IN-A-MINUTE',
  title: 'A round asks its machines together, waits a bounded time, and meets an ask that came meanwhile',
  async run(ctx) {
    const renewed: string[] = []; let open = 0, most = 0, rows: CapRow[] = [];
    const never = new Promise<never>(() => { /* a machine that stopped answering */ });
    const w = spotWorld(join(ctx.universeRoot, 'spots'), { deskRows: () => rows, keyRefusal: () => null, relay: {
      hqUrl: () => ({ url: 'http://relay.invalid', why: '' }), writeUrl: async () => ({ ok: true, detail: '' }), status: async () => ({ ok: true, detail: '' }),
      renew: async host => { renewed.push(host); most = Math.max(most, ++open); if (host === SLOW) return never; await new Promise(r => setImmediate(r)); open--; return { ok: true, detail: '' }; } } });
    try {
      w.setPressure(false);
      const base = w.deps(), offer = base.policy.offers[0]!, dir = join(w.root, 'spot-workers');
      mkdirSync(dir, { recursive: true });
      const worker = (host: string): SpotWorker => ({ ...offer, host, offerId: offer.id, market: 'spot', state: 'ready', roles: [base.policy.onboard.hand!.role], launchedAt: w.now.toISOString(), stateAt: w.now.toISOString(), hourlyUsd: 0.2 }) as unknown as SpotWorker;
      writeFileSync(join(dir, 'fleet.json'), JSON.stringify({ workers: HOSTS.map(worker) }));
      const d: SpotDeps = { ...base, keyFresh: async host => !DUE.includes(host), policy: { ...base.policy, launchWhen: { ...base.policy.launchWhen, factsS: 0.3 } } };
      const began = performance.now(), out = await Promise.race([nodeFacts(d), new Promise<null>(r => setTimeout(r, 20_000, null).unref())]);
      const took = performance.now() - began;
      const facts = JSON.parse(readFileSync(join(dir, 'facts.json'), 'utf8')) as { load: Record<string, number>; demand: { desk?: unknown } | null };
      const late = readFileSync(join(dir, 'events.jsonl'), 'utf8').split('\n').filter(l => l.includes('"facts-late"')).length;
      const before = nodeGuard(d).outcome;
      // The desk asks after the facts were written, and the lease pool refuses: the state in which the desk's ask stands.
      const at = w.now.toISOString();
      rows = [{ type: 'request', kind: 'scale-up', id: 'ask', lane: 'test-run', at, slots: 40, expiresAt: at, reason: { needSlots: 40 } },
        { type: 'response', requestId: 'ask', requestKind: 'scale-up', lane: 'test-run', decision: 'refused', grantedSlots: 0, noCandidateNeed: 40, why: 'no candidate host', at }] as unknown as CapRow[];
      const guard = nodeGuard({ ...d, policy: { ...d.policy, fleet: { ...d.policy.fleet, maxWorkers: 40 }, scaleUp: { ...d.policy.scaleUp, scaleSlotsMax: 200 } } });
      const got = { ended: out?.outcome, inTime: took < 10_000, read: Object.keys(facts.load).length, renewed: [...renewed].sort(), together: most > 1, late, deskThen: !!facts.demand?.desk, guard: guard.outcome };
      const want = { ended: 'ok', inTime: true, read: HOSTS.length, renewed: DUE, together: true, late: 1, deskThen: false, guard: 'standing' };
      ctx.recorder.event('spot-facts', { ...got, before });
      return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : { ok: false, reason: 'a machine held the round, or an ask waited for the next one', diff: JSON.stringify({ got, want, before, guard: readFileSync(join(dir, 'candidates.json'), 'utf8').slice(0, 900) }) };
    } finally { w.restoreEnv(); }
  },
}, {
  id: 'PROVEN-SPOTS-OPEN-IN-ONE-ROUND',
  title: 'A key renewal that uses the whole wait does not keep the proven spots shut',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'spots'), dir = join(root, 'conductor'), w = spotWorld(root, { conductorDir: dir, keyRefusal: () => null, lease: async () => ({ ok: true, detail: '' }), relay: {
      hqUrl: () => ({ url: 'http://relay.invalid', why: '' }), writeUrl: async () => ({ ok: true, detail: '' }),
      status: async host => { await new Promise(r => setTimeout(r, 50)); return host === DUE[0] ? { ok: false, detail: 'no answer' } : { ok: true, detail: '' }; },
      renew: host => (host === SLOW ? new Promise<never>(() => { /* a machine that stopped answering */ }) : Promise.resolve({ ok: true, detail: '' })) } });
    try {
      w.setPressure(false);
      const base = w.deps(), offer = base.policy.offers.find(o => o.market === 'spot')!, role = base.policy.onboard.hand!.role, rooms = join(w.root, 'spot-workers');
      mkdirSync(join(rooms, base.policy.onboard.hand!.proofDir), { recursive: true }); mkdirSync(dir, { recursive: true });
      // One working hand whose key is due and never comes, five proven ones that wait, and one of an image without a proof.
      const other = base.policy.offers.find(o => o.market === 'spot' && o.imageFamily !== offer.imageFamily)!, wait = [DUE[0]!, ...HOSTS.slice(4, 9)];
      const worker = (host: string, o = offer): SpotWorker => ({ ...o, host, offerId: o.id, market: 'spot', state: 'ready', roles: host === SLOW ? [role] : ['test'], launchedAt: w.now.toISOString(), stateAt: w.now.toISOString(), hourlyUsd: 0.2,
        ...(host === SLOW ? {} : { handHeld: `no fleet capsule PASS yet on image ${o.imageFamily} (spot-workers hand-proof)` }) }) as unknown as SpotWorker;
      writeFileSync(join(rooms, 'fleet.json'), JSON.stringify({ workers: [worker(SLOW), ...wait.map(h => worker(h)), worker('spot-other-image', other)] }));
      writeFileSync(join(rooms, base.policy.onboard.hand!.proofDir, `${offer.imageFamily}.json`), JSON.stringify({ imageFamily: offer.imageFamily, host: SLOW, batch: 'b', at: w.now.toISOString(), envelopes: [{ id: 'G', state: 'done', pr: 1 }] }));
      await nodeFacts({ ...base, keyFresh: async host => host !== SLOW, policy: { ...base.policy, launchWhen: { ...base.policy.launchWhen, factsS: 0.4 } } });
      const open = w.fleet().workers.filter(x => x.roles?.includes(role)).map(x => x.host).sort(), want = [SLOW, ...HOSTS.slice(4, 9)].sort();
      ctx.recorder.event('spot-hands', { open });
      return JSON.stringify(open) === JSON.stringify(want) ? { ok: true } : { ok: false, reason: 'the proven spots stayed shut, or one that does not answer was opened', diff: JSON.stringify({ open, want }) };
    } finally { w.restoreEnv(); }
  },
}];
