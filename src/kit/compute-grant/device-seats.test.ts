// CLASS-SEAT-ONE-PER-DEVICE — the device-common install id and seat file (client.ts). 🔗 내부 문서 `COMPUTE-GRANT` §9k
import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { adoptSeatsInto, deviceInstallId, deviceInstallIdFile, deviceSeatsFile, readSeats, redeemCode, seatsFile, type SeatEntry } from './client.js';
import { parseGrantPolicy } from './policy.js';
import { makeGrantRelay } from './relay.js';
import { GrantStore } from './store.js';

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

describe('CLASS-SHARED-CODE-SAME-ACCOUNT-ID — separate Windows PCs with identical account names and app data paths', () => {
  const sameWinUserData = 'C:\\Users\\Student\\AppData\\Roaming\\@elanous';
  const legacyHash = createHash('sha256').update(sameWinUserData).digest('hex');

  function makeRelayWorld() {
    const store = new GrantStore(':memory:', () => new Date('2026-12-20T10:00:00Z'));
    const policy = parseGrantPolicy({ relay: { redeem_per_peer_per_min: 50 }, jobs: { 'gpu-probe': { provider: 'runpod', image: 'img', gpu_types: ['G'], max_seconds: 360, max_usd_per_hour: 1 } } }); // 출처: 내부 문서 `COMPUTE-GRANT` §7 sim fixture
    const relay = makeGrantRelay({ store, policy: () => policy, adapters: {}, keyFor: async () => 'k', peer: (r) => r.headers.get('x-peer'), record() {}, now: () => Date.parse('2026-12-20T10:00:00Z') });
    const fetchAs = (peer: string) => (url: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers); headers.set('x-peer', peer);
      return relay.handle(new Request(url, { ...init, headers }));
    };
    const grant = store.createGrant({ label: 'Class', provider: 'runpod', secretRef: 'RUNPOD_API_KEY', budgetMicros: 10_000_000, perSeatMicros: 1_000_000, expiresAt: '2027-01-05T23:59:59.000Z', allow: ['gpu-probe'], runsPerHour: 20, concurrent: 1 }); // 출처: 내부 문서 `COMPUTE-GRANT` §7 sim fixture
    const share = store.share(grant.id, 2, null);
    return { store, grant, link: `http://relay.test/g/${share.code}`, fetchAs };
  }

  test('two fresh PCs with identical userDataDir get distinct ids and separate seats from a 2-seat code (no already-redeemed)', async () => {
    const { store, grant, link, fetchAs } = makeRelayWorld();

    const pc1Home = mkdtempSync(join(tmpdir(), 'win-pc1-'));
    const pc2Home = mkdtempSync(join(tmpdir(), 'win-pc2-'));

    const id1 = deviceInstallId(pc1Home, legacyHash, { userDataDir: sameWinUserData });
    const id2 = deviceInstallId(pc2Home, legacyHash, { userDataDir: sameWinUserData });
    expect(id1).not.toBe(id2);
    expect(id1).not.toBe(legacyHash);
    expect(id2).not.toBe(legacyHash);

    const r1 = await redeemCode(link, { install: deviceInstallId(pc1Home, legacyHash, { userDataDir: sameWinUserData }), name: 'PC1', seatsPath: deviceSeatsFile(pc1Home), fetch: fetchAs('pc1') });
    const r2 = await redeemCode(link, { install: deviceInstallId(pc2Home, legacyHash, { userDataDir: sameWinUserData }), name: 'PC2', seatsPath: deviceSeatsFile(pc2Home), fetch: fetchAs('pc2') });
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    const s1 = readSeats(deviceSeatsFile(pc1Home))[0]!;
    const s2 = readSeats(deviceSeatsFile(pc2Home))[0]!;
    expect(s1.seat).not.toBe(s2.seat);
    expect(store.seats(grant.id)).toHaveLength(2);
    // Re-running on PC1 keeps PC1's exact seat number and install id
    expect(deviceInstallId(pc1Home, legacyHash, { userDataDir: sameWinUserData })).toBe(id1);
    const r1Again = await redeemCode(link, { install: deviceInstallId(pc1Home, legacyHash, { userDataDir: sameWinUserData }), name: 'PC1', seatsPath: deviceSeatsFile(pc1Home), fetch: fetchAs('pc1') });
    expect(r1Again.ok).toBe(true);
    expect(readSeats(deviceSeatsFile(pc1Home))[0]!.seat).toBe(s1.seat);
  });

  test('existing installation with prior seats retains its legacy sha256(userDataDir) id and seat number', async () => {
    const { store, grant, link, fetchAs } = makeRelayWorld();

    // PC1 already redeemed before device-install-id existed (has legacy seats.json in userDataDir)
    const pc1Root = mkdtempSync(join(tmpdir(), 'win-legacy-pc1-'));
    const pc1Home = join(pc1Root, 'home');
    const pc1UserData = join(pc1Root, 'AppData', 'Roaming', '@elanous');
    const pc1Hash = createHash('sha256').update(pc1UserData).digest('hex');
    const before = await redeemCode(link, { install: pc1Hash, name: 'PC1', seatsPath: seatsFile(pc1UserData), fetch: fetchAs('pc1') });
    expect(before.ok).toBe(true);
    const originalSeat = readSeats(seatsFile(pc1UserData))[0]!.seat;

    await adoptSeatsInto(seatsFile(pc1UserData), deviceSeatsFile(pc1Home));
    expect(deviceInstallId(pc1Home, pc1Hash, { userDataDir: pc1UserData })).toBe(pc1Hash);
    expect(readSeats(deviceSeatsFile(pc1Home))[0]!.seat).toBe(originalSeat);

    // PC2 (fresh, separate filesystem with no prior seats) gets a distinct seat on the same 2-seat code, and PC1's seat number is untouched
    const pc2Root = mkdtempSync(join(tmpdir(), 'win-fresh-pc2-'));
    const pc2Home = join(pc2Root, 'home');
    const pc2UserData = join(pc2Root, 'AppData', 'Roaming', '@elanous');
    const r2 = await redeemCode(link, { install: deviceInstallId(pc2Home, pc1Hash, { userDataDir: pc2UserData }), name: 'PC2', seatsPath: deviceSeatsFile(pc2Home), fetch: fetchAs('pc2') });
    expect(r2.ok).toBe(true);
    expect(readSeats(deviceSeatsFile(pc2Home))[0]!.seat).not.toBe(originalSeat);
    expect(readSeats(deviceSeatsFile(pc1Home))[0]!.seat).toBe(originalSeat);
    expect(store.seats(grant.id).map(s => s.id)).toContain(originalSeat);
    expect(store.seats(grant.id)).toHaveLength(2);
  });
});
