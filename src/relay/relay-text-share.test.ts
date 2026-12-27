import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRelayTrafficMeter } from './relay-server.js';
import { createRelayTrafficLedger } from './relay-traffic-ledger.js';

test('a text label has a persisted small share and cannot bypass the shared member limit', () => {
  const root = mkdtempSync(join(tmpdir(), 'relay-text-share-'));
  const path = join(root, 'traffic.sqlite');
  const config = { free: { memberBytesPerMinute: 10_000, connectionBytesPerMinute: 10_000 }, pacedHostFrames: true as const };
  let now = 60_000;
  let store = createRelayTrafficLedger(path, root);
  try {
    let meter = createRelayTrafficMeter(config, () => now, store);
    expect(meter.charge('member', 'bulk', 9500, 'egress', 'bulk')).toBe('allowed');
    expect(meter.charge('member', 'bulk', 1, 'egress', 'bulk')).toBe('limited');
    expect(meter.charge('member', 'text', 500, 'egress', 'text')).toBe('allowed');
    store.close();
    store = createRelayTrafficLedger(path, root);
    meter = createRelayTrafficMeter(config, () => now, store);
    expect(meter.charge('member', 'new-computer', 1, 'egress', 'text')).toBe('limited');
    expect(meter.charge('other', 'other-computer', 1, 'egress', 'text')).toBe('allowed');
    now += 60_000;
    expect(meter.charge('member', 'new-computer', 1, 'egress', 'text')).toBe('allowed');
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});
