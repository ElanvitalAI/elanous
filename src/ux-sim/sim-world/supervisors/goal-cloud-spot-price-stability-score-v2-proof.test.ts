import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { tmpdir } from 'node:os';
import { runSpotValueProof, runOnboardedAtProof } from './goal-cloud-spot-price-stability-score-v2-proof.js';
import { spotPrice } from '../../../../scripts/res/spot-prices.js';

test('CLOUD-SPOT-PRICE-STABILITY-SCORE-V2 live supply proof', () => runSpotValueProof(tmpdir()));

test('provider adapter parses paged GCP SKU units and Azure Linux Spot prices; auth failure is unknown', async () => {
  const sources = parse(readFileSync('graphs/policies/guardian-spot-workers.yaml', 'utf8')).price.sources;
  const policy = { ...sources, gcp: 'https://fixture.invalid/gcp', azure: 'https://fixture.invalid/azure' };
  const offer = { provider: 'gcp', type: 'fixture-standard', region: 'fixture-region', zone: 'fixture-zone', project: 'fixture-project' };
  const sku = (unit: string, nanos: number) => ({ category: { usageType: 'Preemptible' }, serviceRegions: [offer.region], description: 'Fixture core',
    pricingInfo: [{ pricingExpression: { usageUnit: unit, tieredRates: [{ startUsageAmount: 0, unitPrice: { currencyCode: 'USD', units: '0', nanos } }] } }] });
  const run = async (_: string, args: string[]) => args.includes('machine-types') ? '{"guestCpus":2,"memoryMb":4096}' : 'fixture-token';
  const fetcher = (async (input: URL) => Response.json(input.pathname === '/azure' ? { Items: [{ currencyCode: 'USD', unitOfMeasure: '1 Hour',
    isPrimaryMeterRegion: true, skuName: 'fixture Spot', productName: 'Virtual Machines', retailPrice: 0.2 }] }
    : input.searchParams.get('pageToken') ? { skus: [sku('GiBy.h', 10000000)] } : { skus: [sku('h', 20000000)], nextPageToken: 'next' })) as typeof fetch;
  expect((await spotPrice(offer, policy, { run, fetch: fetcher })).usd).toBeCloseTo(0.08);
  expect((await spotPrice({ ...offer, provider: 'azure' }, policy, { run, fetch: fetcher })).usd).toBe(0.2);
  expect((await spotPrice(offer, policy, { run: async () => { throw Error('auth'); }, fetch: fetcher })).usd).toBeNull();
});

test('V2 SimKit pack ships its pinned expectation', () => {
  const stem = 'goal-cloud-spot-price-stability-score-v2-proof';
  const pack = parse(readFileSync(`src/ux-sim/worlds/packs/supervisors/${stem}.yaml`, 'utf8'));
  const rows = JSON.parse(readFileSync(`src/ux-sim/worlds/expect/supervisors/${stem}.json`, 'utf8')).entries;
  expect(rows[`supervisors/${pack.scenarios[0].id}`].expect).toBe('green');
});

for (const edge of ['preempt', 'legacy'] as const) test(`onboardedAt ready/busy/ready edge: ${edge}`, () => runOnboardedAtProof(tmpdir(), edge));
