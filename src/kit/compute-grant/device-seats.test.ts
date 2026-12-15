// CLASS-SEAT-ONE-PER-DEVICE — the device-common install id and seat file (client.ts). 🔗 내부 문서 `COMPUTE-GRANT` §9k
import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { adoptSeatsInto, deviceInstallId, deviceInstallIdFile, deviceSeatsFile, readSeats, type SeatEntry } from './client.js';

const seat = (grant: string, id: string, token = `tok-${id}`): SeatEntry => ({ relay: 'https://relay.test', grant, seat: id, token, from: 'Class', jobs: ['text-to-3d'],
  until: '2027-01-04T14:59:59.000Z', redeemedAt: '2026-12-15T00:00:00.000Z', code: 'ELN-AAAA-BBBB' });

describe('device install id', () => {
  test('created once under ~/.elanous, taking over the first app\'s own id · later apps get the same id', () => {
    const home = mkdtempSync(join(tmpdir(), 'device-id-'));
    const desktopOld = 'a'.repeat(64); // the desktop's old sha256(userData) id
    expect(deviceInstallId(home, desktopOld)).toBe(desktopOld);
    expect(readFileSync(deviceInstallIdFile(home), 'utf8').trim()).toBe(desktopOld);
    expect(deviceInstallId(home, 'atelier-own-id-1234')).toBe(desktopOld); // Atelier later: the device's id, not its own
    expect(deviceInstallId(home)).toBe(desktopOld);
  });
  test('no valid id to adopt → a random one the relay accepts · a broken file is replaced only by a valid read', () => {
    const home = mkdtempSync(join(tmpdir(), 'device-id-'));
    const id = deviceInstallId(home, 'bad id!');
    expect(id).toMatch(/^[A-Za-z0-9-]{8,64}$/);
    expect(id).not.toBe('bad id!');
    expect(deviceInstallId(home)).toBe(id);
  });
});

describe('device install id — a broken file (review r1 ①)', () => {
  test('an empty or broken id file is replaced once and the id then stays the same on every call (no new seat per run)', async () => {
    const { mkdirSync } = await import('node:fs');
    for (const broken of ['', 'not an id!\n', '#'.repeat(200)]) {
      const home = mkdtempSync(join(tmpdir(), 'device-id-broken-'));
      mkdirSync(join(home, '.elanous'), { recursive: true });
      writeFileSync(deviceInstallIdFile(home), broken);
      const first = deviceInstallId(home, 'a'.repeat(64));
      expect(first).toBe('a'.repeat(64)); // the app's own earlier id is still the one taken over
      expect(readFileSync(deviceInstallIdFile(home), 'utf8').trim()).toBe(first);
      expect(deviceInstallId(home)).toBe(first);
      expect(deviceInstallId(home, 'other-app-id-0001')).toBe(first);
    }
  });
});

describe('seat file adoption', () => {
  test('an app\'s own seats move into the device file once — nothing lost, duplicates kept once, the old file renamed', async () => {
    const home = mkdtempSync(join(tmpdir(), 'device-seats-'));
    const appFile = join(home, 'appData', 'compute-grant', 'seats.json');
    const device = deviceSeatsFile(home);
    await adoptSeatsInto(join(home, 'none.json'), device); // no old file → nothing
    expect(existsSync(device)).toBe(false);
    const { mkdirSync } = await import('node:fs');
    mkdirSync(join(home, 'appData', 'compute-grant'), { recursive: true });
    writeFileSync(appFile, JSON.stringify({ seats: [seat('g_meshy', 's1'), seat('g_runpod', 's2')], pending: [{ code: 'ELN-AAAA-BBBB', relay: 'https://relay.test', key: 'k', at: 'x' }] }));
    mkdirSync(join(home, '.elanous'), { recursive: true });
    writeFileSync(device, JSON.stringify({ seats: [seat('g_meshy', 's1', 'device-wins')], pending: [] }));
    expect(await adoptSeatsInto(appFile, device)).toEqual({ moved: 1 });
    const merged = readSeats(device);
    expect(merged.map((x) => `${x.grant}/${x.seat}/${x.token}`).sort()).toEqual(['g_meshy/s1/device-wins', 'g_runpod/s2/tok-s2']);
    expect(JSON.parse(readFileSync(device, 'utf8')).pending).toHaveLength(1);
    expect(existsSync(appFile)).toBe(false);
    expect(existsSync(`${appFile}.moved-to-device`)).toBe(true);
    expect(await adoptSeatsInto(appFile, device)).toEqual({ moved: 0 }); // once
  });
  test('a corrupt app seat file is never treated as empty: it throws and stays where it is', async () => {
    const home = mkdtempSync(join(tmpdir(), 'device-seats-'));
    const appFile = join(home, 'seats.json');
    writeFileSync(appFile, '{not json');
    await expect(adoptSeatsInto(appFile, deviceSeatsFile(home))).rejects.toThrow();
    expect(existsSync(appFile)).toBe(true);
  });
});
