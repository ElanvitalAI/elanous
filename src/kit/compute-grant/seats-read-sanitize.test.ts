import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { checkMixedSeats } from '../../ux-sim/sim-world/desktop/seats-read-sanitize.js';
import { adoptSeatsInto, deviceSeatsFile, readSeats, seatsFile } from './client.js';

test('mixed seats survive grant me and desktop reads unchanged, then release', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mixed-seats-'));
  try {
    const failures: string[] = [];
    await checkMixedSeats(root, 1, (name, ok) => { if (!ok) failures.push(name); });
    expect(failures).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);

test('device adoption preserves seat order, empty job lists and pending retry records', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mixed-device-'));
  try {
    const path = seatsFile(root);
    const device = deviceSeatsFile(root);
    const first = { grant: 'first', jobs: [] };
    const last = { grant: 'last', jobs: ['gpu-probe'] };
    const pending = { code: 'retry', relay: 'relay', key: crypto.randomUUID(), at: new Date().toISOString() };
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify({
      seats: [first, null, 'broken', { jobs: [] }, { grant: 'bad' }, last],
      pending: [null, 'broken', {}, pending],
    }));
    expect(readSeats(path).map(s => s?.grant)).toEqual(['first', 'last']);
    await adoptSeatsInto(path, device);
    expect(readSeats(device).map(s => s.grant)).toEqual(['first', 'last']);
    const saved = JSON.parse(readFileSync(device, 'utf8'));
    expect(saved.pending.length).toBe(1);
    expect(saved.pending[0].key === pending.key).toBeTrue();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
