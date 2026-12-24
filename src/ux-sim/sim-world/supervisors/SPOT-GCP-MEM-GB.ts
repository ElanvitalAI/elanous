import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadSpotPolicy, offerDeskSlots, rankOffers } from '../../../res-graphs/spot-workers.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

interface MachineSpec {
  vcpu: number;
  memGb: number;
}

interface CloudMachineTable {
  schema: number;
  machines: Record<string, Record<string, MachineSpec>>;
}

const NOW = new Date('2026-12-23T00:00:00Z');

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const fail = (reason: string, data: unknown): SimWorldScenarioOutcome => ({
    ok: false,
    reason,
    diff: JSON.stringify(data),
  });

  const tablePath = join(process.cwd(), 'src', 'res-graphs', 'cloud-machine-table.json');
  const table = JSON.parse(readFileSync(tablePath, 'utf8')) as CloudMachineTable;

  const policy = loadSpotPolicy();
  const allOffers = [...policy.offers, policy.drillOffer, ...policy.replaceOffers];

  const mismatches: Array<{ id: string; provider: string; type: string; expectedMemGb: number | null; actualMemGb: number | undefined }> = [];
  for (const offer of allOffers) {
    const spec = table.machines[offer.provider]?.[offer.type];
    if (!spec) {
      mismatches.push({ id: offer.id, provider: offer.provider, type: offer.type, expectedMemGb: null, actualMemGb: offer.memGb });
      continue;
    }
    if (offer.memGb !== spec.memGb) {
      mismatches.push({ id: offer.id, provider: offer.provider, type: offer.type, expectedMemGb: spec.memGb, actualMemGb: offer.memGb });
    }
  }
  if (mismatches.length > 0) {
    return fail('offer-memory-mismatch-with-cloud-machine-table', mismatches);
  }

  // Verify check room (desk slots) on GCP offers reflects their real memory (64 GB for c2d-standard-16, 128 GB for c2d-standard-32), 21 GB to a type check.
  const gcpOffers = allOffers.filter((o) => o.provider === 'gcp');
  const gcpSlots = offerDeskSlots(gcpOffers, NOW);
  const c2d16Slots = gcpSlots['gcp-spot-c2d-16-b'];
  const c2d32Slots = gcpSlots['gcp-spot-c2d-32-a'];
  const n2hm16Slots = gcpSlots['gcp-spot-n2hm-16-a'];
  if (c2d16Slots !== 2 || c2d32Slots !== n2hm16Slots || (c2d32Slots ?? 0) < 5) {
    return fail('gcp-desk-slots-too-low', { c2d16Slots, c2d32Slots, n2hm16Slots, gcpSlots });
  }

  // Verify rankOffers with deskSlots ranks GCP c2d-standard-16 (2 slots at $0.16 = $0.08/slot) ahead of 32 GB AWS m7g.2xlarge (1 slot at $0.10 = $0.10/slot).
  const pair = policy.offers.filter((o) => o.id === 'gcp-spot-c2d-16-b' || o.id === 'aws-spot-m7g-2xl-a');
  const ranked = rankOffers(
    { ...policy, offers: pair },
    {
      prices: { 'gcp-spot-c2d-16-b': 0.16, 'aws-spot-m7g-2xl-a': 0.10 },
      onDemand: { 'c2d-standard-16': 0.90, 'm7g.2xlarge': 0.40 },
      hold: null,
      spentUsd: 0,
      deskSlots: offerDeskSlots(pair, NOW),
    },
  );
  if (ranked.usable[0]?.offer.id !== 'gcp-spot-c2d-16-b') {
    return fail('gcp-c2d-16-not-ranked-by-real-64gb-room', ranked);
  }

  ctx.recorder.event('spot-gcp-mem-gb', {
    checkedOffers: allOffers.length,
    c2d16Slots,
    c2d32Slots,
    topRanked: ranked.usable[0]?.offer.id,
  });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'SPOT-GCP-MEM-GB',
    title: 'GCP offers carry their real memory matching the saved cloud machine table',
    run,
  },
];
