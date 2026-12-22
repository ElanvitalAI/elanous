import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
const exec = promisify(execFile);
const run = async (cmd: string, args: string[], timeout: number) => (await exec(cmd, args, { timeout, maxBuffer: 8 * 1024 * 1024 })).stdout.trim();
type Offer = { provider: string; region: string; zone: string; type: string; project?: string; impersonate?: string };
type Ports = { run: typeof run; fetch: typeof fetch };
/** Read-only adapter: auth stays in memory; no credential or provider error body is returned. */
export async function spotPrice(o: Offer, policy: { gcp: string; azure: string; request_timeout_s: number; max_pages: number }, ports: Ports = { run, fetch }): Promise<{ usd: number | null; evictionRate?: number | null }> {
  const timeout = Math.min(60000, Math.max(1000, policy.request_timeout_s * 1000));
  const maxPages = Math.min(100, Math.max(1, Math.floor(policy.max_pages)));
  const command = (cmd: string, args: string[]) => ports.run(cmd, args, timeout);
  const get = async (url: URL, token?: string) => {
    const r = await ports.fetch(url, { signal: AbortSignal.timeout(timeout), headers: token ? { Authorization: `Bearer ${token}` } : {} });
    if (!r.ok) throw Error('price unavailable');
    return r.json() as Promise<any>;
  };
  try {
    if (o.provider === 'azure') {
      const url = new URL(policy.azure!);
      if (![o.region, o.type].every(s => /^[a-zA-Z0-9_-]+$/.test(s))) return { usd: null };
      url.searchParams.set('$filter', `serviceName eq 'Virtual Machines' and armRegionName eq '${o.region}' and armSkuName eq '${o.type}' and priceType eq 'Consumption'`);
      const items: any[] = []; let next: URL | undefined = url; let pages = 0;
      do {
        if (++pages > maxPages) throw Error('price page limit');
        const page = await get(next); items.push(...(page.Items ?? []));
        next = page.NextPageLink ? new URL(page.NextPageLink) : undefined;
        if (next && next.origin !== url.origin) throw Error('invalid price page');
      } while (next);
      const prices = items.filter(r => r.currencyCode === 'USD' && r.unitOfMeasure === '1 Hour' && r.isPrimaryMeterRegion
        && / Spot$/.test(r.skuName) && !/Windows/i.test(r.productName) && r.retailPrice > 0);
      const usd = prices.length === 1 ? prices[0].retailPrice : null;
      let evictionRate: number | null = null;
      try {
        const result = JSON.parse(await command('az', ['graph', 'query', '-q', `SpotResources | where type =~ 'microsoft.compute/skuspotevictionrate/location' | where sku.name =~ '${o.type}' and location =~ '${o.region}' | project rate=tostring(properties.evictionRate)`, '-o', 'json']));
        const rate = String(result.data?.[0]?.rate ?? '').match(/^(?:\d+\s*-\s*)?(\d+)\+?%$/);
        if (rate) evictionRate = Math.min(1, Number(rate[1]) / 100);
      } catch { /* optional provider signal */ }
      return { usd, evictionRate };
    }
    if (o.provider !== 'gcp') return { usd: null };
    const identity = o.impersonate ? [`--impersonate-service-account=${o.impersonate}`] : [];
    const token = await command('gcloud', ['auth', 'print-access-token', ...identity]);
    const shape = JSON.parse(await command('gcloud', ['compute', 'machine-types', 'describe', o.type, `--zone=${o.zone}`, `--project=${o.project}`, '--format=json', ...identity]));
    const url = new URL(policy.gcp!); url.searchParams.set('currencyCode', 'USD');
    const skus: any[] = []; let pageToken = ''; let pages = 0;
    do {
      if (++pages > maxPages) throw Error('price page limit');
      url.searchParams.set('pageToken', pageToken);
      const page = await get(url, token); skus.push(...(page.skus ?? [])); pageToken = page.nextPageToken ?? '';
    } while (pageToken);
    const family = o.type.split('-')[0]!.toUpperCase();
    const candidates = skus.filter(s => s.category?.usageType === 'Preemptible' && s.serviceRegions?.includes(o.region)
      && s.description.toUpperCase().split(/[^A-Z0-9]+/).includes(family));
    const rate = (unit: string): number => {
      const matches = candidates.flatMap(s => s.pricingInfo?.slice(-1) ?? []).filter(p => p.pricingExpression?.usageUnit === unit);
      if (matches.length !== 1) throw Error('ambiguous SKU');
      const tiers = matches[0].pricingExpression.tieredRates;
      if (tiers.length !== 1 || (tiers[0].startUsageAmount ?? 0) !== 0 || tiers[0].unitPrice.currencyCode !== 'USD') throw Error('unsupported tier');
      return Number(tiers[0].unitPrice.units ?? 0) + Number(tiers[0].unitPrice.nanos ?? 0) / 1e9;
    };
    const usd = rate('h') * shape.guestCpus + rate('GiBy.h') * shape.memoryMb / 1024;
    return { usd: Number.isFinite(usd) && usd > 0 ? usd : null };
  } catch { return { usd: null }; }
}
if (import.meta.main) {
  const policy = parse(readFileSync(new URL('../../graphs/policies/guardian-spot-workers.yaml', import.meta.url), 'utf8')).price.sources;
  console.log(JSON.stringify(await spotPrice(JSON.parse(await Bun.stdin.text()), policy)));
}
