import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setOpsValue } from '../kit/ops-values/door.js';
import { loadSpotPolicy, offerArg, type SpotPolicy } from './spot-workers.js';

const KEY = 'guardian-spot-workers.yaml#providers.gcp.regions.asia-northeast1.disk_gb';
/** The disk each Google spot offer asks for, by region. */
const disks = (p: SpotPolicy) => Object.fromEntries(p.offers.filter(o => o.provider === 'gcp' && o.market === 'spot').map(o => [o.region, offerArg(o, p).diskGb]));

// A-REGION-HAS-ITS-OWN-DISK-SIZE: every Tokyo offer carried `disk_gb: 150` by itself, so only a pull request could change the size.
test('the spots of Tokyo get the disk of their region, and the guardian can set it without a pull request', async () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-disk-')), now = new Date('2027-01-01T06:00:00Z');
  try {
    expect(disks(loadSpotPolicy(undefined, root, now))).toEqual({ 'asia-northeast3': 500, 'asia-northeast1': 300 });
    const ask = (value: number) => setOpsValue({ key: KEY, value: String(value), by: 'GUARDIAN', why: 'test' }, { stateRoot: root, now });
    expect((await ask(100)).ok).toBe(false);   // smaller than the image
    expect((await ask(400)).ok).toBe(false);   // over the last step of the disk rule
    expect((await ask(200)).ok).toBe(true);
    expect(disks(loadSpotPolicy(undefined, root, now))).toEqual({ 'asia-northeast3': 500, 'asia-northeast1': 200 });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
