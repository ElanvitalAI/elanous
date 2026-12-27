import { expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRelayTrafficLedger } from './relay-traffic-ledger.js';
import { createRelayTrafficMeter } from './relay-server.js';

test('text-labelled bytes remain charged across restart and cannot claim a fresh share', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'relay-text-share-')));
  const path = join(root, 'usage.sqlite');
  const config = { free: { memberBytesPerMinute: 8192, connectionBytesPerMinute: 8192 }, pacedHostFrames: true } as const;
  let now = 0;
  let ledger = createRelayTrafficLedger(path, root);
  try {
    let meter = createRelayTrafficMeter(config, () => now, ledger);
    expect(meter.charge('member', 'first', 409, 'egress', 'text')).toBe('allowed');
    ledger.close();
    ledger = createRelayTrafficLedger(path, root);
    meter = createRelayTrafficMeter(config, () => now, ledger);
    expect(meter.charge('member', 'second', 1, 'egress', 'text')).toBe('limited');
    expect(meter.charge('member', 'second', 7374, 'egress', 'bulk')).toBe('allowed');
    expect(meter.charge('member', 'second', 1, 'egress', 'bulk')).toBe('limited');
    now = 60_000;
    expect(meter.charge('member', 'third', 1, 'egress', 'text')).toBe('allowed');
  } finally {
    ledger.close();
    rmSync(root, { recursive: true, force: true });
  }
});
