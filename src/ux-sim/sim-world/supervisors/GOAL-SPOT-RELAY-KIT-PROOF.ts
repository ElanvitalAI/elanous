// Done-when: A fresh spot kit carries HQ's brain relay URL (<state>/brain-relay/url · the URL only) so `acp-hq-relay` missions and the body door find it with no env.
// Done-when: A spot is role:hand ready only when its relay status answers; the readiness fact names relay: ok | missing-url | no-token and holds hand with the reason.
//
// SPOT-RELAY-KIT (12-21 01:58 KST: `eln mission run --agent acp-hq-relay` on a fresh spot failed «ELANOUS_BRAIN_RELAY_URL is not set»).
// The scene walks the REAL guardian-spot-workers graph with the real hand gate (proof on file) over a fake cloud; the relay port is the
// spot's disk: the REAL url writer/reader (serve-facts) over a per-host state dir — only ssh and the HTTP hop are replaced.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { spotRelayMission } from './spot-relay-mission.js';
import { join } from 'node:path';
import { readKitRelayUrl, readRelayUrl, relayUrlHere, writeKitRelayUrl, writeRelayUrl } from '../../../llm/brain-relay/serve-facts.js';
import type { SpotRelayKit } from '../../../res-graphs/spot-workers.js';
import type { SimWorldScenario } from '../types.js';
import { relayCli } from './spot-relay-cli.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';

const id = 'GOAL-SPOT-RELAY-KIT-PROOF';
const RELAY = 'http://relay.sim.invalid:7777';
const spotWorlds = async (universe: string, opts: { serving: boolean; token: boolean }) => {
  const hqFile = join(universe, 'hq-state', 'brain-relay', 'url');
  if (opts.serving) writeRelayUrl(RELAY, hqFile, process.pid);
  const spotFile = (host: string) => join(universe, 'spots', host, 'brain-relay', 'url');
  const relay: SpotRelayKit = {
    // the live port's reader: HQ's serving file + a liveness probe (this process is the serving pid)
    hqUrl: () => readRelayUrl(existsSync(hqFile) ? readFileSync(hqFile, 'utf8') : null, pid => pid === process.pid),
    writeUrl: async (host, url) => ({ ok: writeKitRelayUrl(url, spotFile(host)), detail: 'set-url' }),
    renew: async () => (opts.token ? { ok: true, detail: 'renewed' } : { ok: false, detail: 'brain-relay: refused (no lease source)' }),
    // `eln brain relay status` on the spot: no env — url from the kit file, token from the lease
    status: host => relayCli(join(universe, 'spots', host), ['status', '--json'], RELAY, opts.token),
  };
  const w = spotWorld(universe, { relay, lease: async () => ({ ok: true, detail: 'sim lease' }), gateMinutes: 9,
    stageSlots: () => ({ stages: { land: { blocked: 'host-room', cap: 1, kpi: { waitPerSlot: 12 } } } }) });
  const family = w.deps().policy.offers.find(o => o.type === 'r8g.2xlarge')!.imageFamily;
  const proof = join(w.root, 'spot-workers', 'hand-proof', `${family}.json`);
  mkdirSync(join(proof, '..'), { recursive: true });
  writeFileSync(proof, JSON.stringify({ imageFamily: family, host: 'earlier', batch: 'b', at: 'x', envelopes: [] }));
  w.tick(25); w.setPressure(true);
  await w.walk('guardian-spot-workers');
  const host = w.fleet().workers[0]!.host;
  mkdirSync(join(universe, 'spots', host), { recursive: true });
  const ev = w.events().filter(e => e.kind === 'onboard' || e.kind === 'relay-ready');
  return { w, host, spotFile: spotFile(host), roles: (w.registry[host]?.roles ?? []) as string[], onboard: ev.find(e => e.kind === 'onboard'), ready: ev.find(e => e.kind === 'relay-ready') };
};

export interface RelayKitResult {
  readonly fresh: { hand: boolean; file: string | null; envFree: string | undefined; relay: unknown; held: unknown };
  readonly noRelay: { hand: boolean; file: boolean; relay: unknown; why: unknown; held: unknown };
  readonly noToken: { hand: boolean; relay: unknown; held: unknown };
  readonly hqFileNotAKitFile: { kit: string | null; env: string | undefined };
}

export async function runRelayKitScene(universe: string): Promise<RelayKitResult> {
  const fresh = await spotWorlds(join(universe, 'fresh'), { serving: true, token: true });
  const noRelay = await spotWorlds(join(universe, 'no-relay'), { serving: false, token: true });
  const noToken = await spotWorlds(join(universe, 'no-token'), { serving: true, token: false });
  const hqFile = join(universe, 'fresh', 'hq-state', 'brain-relay', 'url');
  return {
    fresh: { hand: fresh.roles.includes('hand'), file: existsSync(fresh.spotFile) ? readFileSync(fresh.spotFile, 'utf8') : null,
      envFree: relayUrlHere({}, fresh.spotFile), relay: fresh.ready?.relay, held: fresh.onboard?.handHeld ?? null },
    noRelay: { hand: noRelay.roles.includes('hand'), file: existsSync(noRelay.spotFile), relay: noRelay.ready?.relay, why: noRelay.ready?.why, held: noRelay.onboard?.handHeld ?? null },
    noToken: { hand: noToken.roles.includes('hand'), relay: noToken.ready?.relay, held: noToken.onboard?.handHeld ?? null },
    // HQ's serving file carries a pid line: a reader without a liveness probe must not take it for a kit file, and set-url must not clobber it
    hqFileNotAKitFile: { kit: readKitRelayUrl(readFileSync(hqFile, 'utf8')), env: (writeKitRelayUrl('http://other.sim.invalid:1', hqFile), relayUrlHere({}, hqFile)) },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'A fresh spot kit carries the relay URL and is hand-ready only when relay status answers',
  async run(ctx) {
    const root = ctx.universeRoot ?? join(process.env.TMPDIR ?? '/tmp', `relay-kit-${process.pid}`);
    const r = await runRelayKitScene(root);
    const spot = (kind: string) => { const spots = join(root, kind, 'spots'); return join(spots, readdirSync(spots)[0]!); };
    // E1: the closest wrong input is a spot whose HQ has no advertised relay URL.
    const missing = await spotRelayMission(spot('no-relay'));
    if (missing.status !== 'failed' || missing.turns !== 0 || !missing.error?.includes('ELANOUS_BRAIN_RELAY_URL is not set'))
      return { ok: false, diff: `E1 missing relay URL expected a failed mission naming the missing URL and zero relay turns; observed ${JSON.stringify(missing)}` };
    const want: RelayKitResult = {
      fresh: { hand: true, file: `${RELAY}\n`, envFree: RELAY, relay: 'ok', held: null },
      noRelay: { hand: false, file: false, relay: 'missing-url', why: 'no relay serving on HQ (eln brain relay serve not running)',
        held: 'relay: missing-url · no relay serving on HQ (eln brain relay serve not running)' },
      noToken: { hand: false, relay: 'no-token', held: 'relay: no-token · brain-relay lease: brain-relay: refused (no lease source)' },
      hqFileNotAKitFile: { kit: null, env: undefined },
    };
    return JSON.stringify(r) === JSON.stringify(want) ? { ok: true } : { ok: false, diff: `got ${JSON.stringify(r)} want ${JSON.stringify(want)}` };
  },
}];
