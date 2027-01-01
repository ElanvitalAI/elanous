// WORKER-IMAGE-COMPLETE: 12-23 the spots started from HQ's own standby image: 500 GB, 60 installed versions, no scene tools. A worker image is tried on
// one machine by hand before demand uses it. Real: the builder's script, the policies, and the guardian's launch by id. Given: the cloud.
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { builderSetup } from '../../../../scripts/dr/golden-worker.js';
import { loadSpotPolicy, nodeFacts, nodeLaunch, offerArg, runDrill, type SpotDeps } from '../../../res-graphs/spot-workers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { spotWorld } from './guardian-spot-workers.js';

const shipped = loadSpotPolicy(), demand = new Set(shipped.offers.map(o => o.imageFamily));
// The by-hand trial offer: one no demand offer uses yet, and once demand has moved to that image (#58361 put demand offers on it, as
// this cell's done line asks) the by-hand offer with its own smaller disk. A missing offer is a red scene, never a crash at load.
const byHand = shipped.replaceOffers.filter(o => o.market === 'spot');
const ownDisk = (o: (typeof byHand)[number]): number => Number(offerArg(o, shipped).diskGb ?? Infinity);
const trial = byHand.find(o => !demand.has(o.imageFamily)) ?? [...byHand].sort((a, b) => ownDisk(a) - ownDisk(b))[0];
const listed = shipped.offers.find(o => o.provider === 'gcp' && o.market === 'spot' && o.type === trial?.type);
const fixed = shipped.replaceOffers.find(o => o.market === 'on-demand')!;

/** What the cloud was asked to start when a person names `id`. */
async function byId(root: string, id: string) {
  mkdirSync(root, { recursive: true });
  const w = spotWorld(root, { rates: `vm-spot\t${trial?.type}\t${trial?.region}\tlinux\t0.31\n` }), asked: string[] = [];
  try {
    const base = w.deps();
    const see = (step: string, offer: unknown): void => { if (step === 'launch') asked.push(String((offer as { id?: string }).id)); };
    const d: SpotDeps = { ...base, policy: { ...base.policy, replaceOffers: shipped.replaceOffers },
      spot: (step, host, offer) => { see(step, offer); return base.spot(step, host, offer); },
      ...(base.spotAsync ? { spotAsync: (step, host, offer, signal) => { see(step, offer); return base.spotAsync!(step, host, offer, signal); } } : {}) };
    const out = await runDrill('drill-launch', d, id);
    return { asked: [...new Set(asked)], refused: !asked.length && out.outcome === 'error', ...(asked.length || out.outcome === 'error' ? {} : { why: out }) };
  } finally { w.restoreEnv(); }
}
const CASES: Record<string, { title: string; run(root: string): Promise<unknown>; want: unknown }> = {
  'ONE-BY-HAND': { title: 'The new image starts one machine by its offer id', run: root => byId(root, trial?.id ?? 'none'), want: { asked: [trial?.id], refused: false } },
  // 12-24: of twelve x86 spots of one cloud none had worked, and nobody could start one to see why.
  'KIND-BY-HAND': { title: 'A kind demand also buys can be tried by its offer id', run: root => byId(root, listed?.id ?? 'none'), want: { asked: [listed?.id], refused: false } },
  'NO-FIXED': { title: 'A fixed server is never bought by id', run: root => byId(root, fixed.id), want: { asked: [], refused: true } },
  'NOT-BY-DEMAND': { title: 'Demand and requests never start an image no demand offer uses yet', async run(root) {
    mkdirSync(root, { recursive: true });
    const w = spotWorld(root);
    try {
      const base = w.deps(), asked: string[] = [];
      const d: SpotDeps = { ...base, policy: { ...base.policy, offers: base.policy.offers.map(o => ({ ...o, imageFamily: 'old' })), replaceOffers: [{ ...trial!, memGb: 4096 }] },
        spot: (step, host, offer) => { if (step === 'launch') asked.push(String((offer as { id?: string }).id)); return base.spot(step, host, offer); } };
      await nodeFacts(d);
      await nodeLaunch(d, undefined, { reason: 'sim', requester: 'OP', ttlMin: 60, ramGiB: 4000, budgetUsd: 5 } as Parameters<typeof nodeLaunch>[2]);
      return { asked };
    } finally { w.restoreEnv(); }
  }, want: { asked: [] } },
  'DISK-OF-ITS-OWN': { title: 'The trial machine gets the smaller disk; machines from the present image keep theirs', async run() {
    const now = shipped.offers.find(o => o.provider === 'gcp' && o.imageFamily !== trial?.imageFamily)!, size = (o: typeof now): unknown => offerArg(o, shipped).diskGb;
    return { trialIsSmaller: Number(size(trial!)) < Number(size(now)), now: size(now) === shipped.providers.gcp.diskGb };
  }, want: { trialIsSmaller: true, now: true } },
  'WHAT-IS-IN-IT': { title: 'The builder installs pinned tools, keeps one version and copies no login', async run() {
    const s = builderSetup();
    let refused = false;
    try { builderSetup({ golden_roles: [{ role: 'hq', scene_tools: { playwright: '1.0.0', pwsh: { version: '7.0.0', sha256: 'short' }, typst: { version: '0.1.0', sha256: 'short' } } }] }); } catch { refused = true; }
    return { checked: s.split('sha256sum -c').length - 1, oneVersion: s.includes('! -path "$live"'), says: s.trimEnd().endsWith('echo "IMAGE-TOOLS ok"'), video: s.includes('install-recommends ffmpeg'), apps: s.includes('apps/desktop" && bun install --no-save'), clean: s.includes('status --porcelain'), login: /auth\.json|token|credential/iu.test(s), refused };
  }, want: { checked: 2, oneVersion: true, says: true, video: true, apps: true, clean: true, login: false, refused: true } },
};
export const simWorldScenarios: readonly SimWorldScenario[] = Object.entries(CASES).map(([name, c]) => ({ id: `WORKER-IMAGE-${name}`, title: c.title, async run(ctx) {
  const got = await c.run(join(ctx.universeRoot, name)), ok = JSON.stringify(got) === JSON.stringify(c.want);
  ctx.recorder.event('worker-image', { ok, got });
  return ok ? { ok: true } : simWorldFailure(`the worker image is not tried by hand first, or is not what the policy says: ${JSON.stringify({ want: c.want, got })}`);
} }));
