import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decideReviewPlacement, livePlacementDeps } from '../../../agent-substrate/review-placement.js';
import { writeHostFacts } from '../../../guardian-agent/hosts.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

/** 출처: 12-22 14:13 KST — the review route held msb1 and minim5, both over the load line, so every review the loop started ended
 *  «mshq: review cap 0» while signed-in hand hosts sat free (starts per hour 16 → 4). The review_cap table predates those hosts. */
export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'REVIEW-ROOM-OWN-LOGIN-PROOF', title: 'The review loop finds room on signed-in hand hosts when every review host is overloaded',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'review-room'), seat = join(root, 'seat');
    mkdirSync(join(seat, 'RES-INFRA'), { recursive: true });
    writeFileSync(join(seat, 'RES-INFRA', 'POOL-CAPS.json'), JSON.stringify({ review_cap: { origin: 0, 'review-busy': 8, 'hand-capped': 3 } }));
    const prior = { RESOURCE_FACTS_LEDGER: process.env.RESOURCE_FACTS_LEDGER, ELANOUS_SEAT_STATE: process.env.ELANOUS_SEAT_STATE };
    const ledgerPath = resourceLedgerPath(root);
    Object.assign(process.env, { RESOURCE_FACTS_LEDGER: ledgerPath, ELANOUS_SEAT_STATE: seat });
    try {
      const fleet: [string, number, string[]][] = [
        ['review-busy', 60, ['role:review']], ['hand-new', 1, ['role:hand']], ['hand-capped', 2, ['role:hand']],
        ['hand-busy', 60, ['role:hand']], ['gate-free', 1, ['role:gate']], ['spot-free', 1, ['role:hand', 'billing:spot']],
      ];
      for (const [host, , addTags] of fleet) writeHost({ op: 'add', host, by: 'GUARDIAN', health: 'ready', reason: 'Synthetic review room', addTags }, { ledgerPath });
      writeHostFacts(fleet.map(([host, load1]) => ({ host, reachable: true, load1, ncpu: 16, memAvailGb: 64, diskFreeMb: 90_000 })), new Date(), ledgerPath);
      const hosts = livePlacementDeps(root, { loopRoute: 'review' }).hosts().hosts;
      const caps = Object.fromEntries(hosts.map(h => [h.host, h.cap]));
      // hand-capped has no usable account here: the brain door still decides, so the review goes to the host that can think.
      const placed = decideReviewPlacement({ localHost: 'origin', localCap: 0, hosts, env: {}, hostsTriedMax: 3,
        ineligibleWhy: host => host === 'hand-capped' ? 'no terra account' : undefined }, r => r.candidates.map(c => c.host));
      ctx.recorder.event('review.room', { caps, placed });
      const ok = JSON.stringify(caps, Object.keys(caps).sort()) === JSON.stringify({ 'hand-capped': 3, 'hand-new': 1 })
        && placed.kind === 'remote' && placed.hosts.join() === 'hand-new';
      return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ caps, placed }) };
    } finally {
      for (const [k, v] of Object.entries(prior)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  },
}];
