// HQ-DOOR — the program follows the owner's switch, dials with a key of its own, and refuses a computer that is no headquarters.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { connectRelayHost, RelayHostConnectorOptions, RelayHostIdentity } from '../relay/host-connector';
import type { HqDoorPorts } from './door';
import { HQ_DOOR_FILE, makeJoinCode, openDoor, readKept, shutDoor } from './kept';
import { doorIdentityFile, liveDoorPorts, runHqDoor } from './live';
import { newPasskey, signedBy } from './passkey';
import { playedFinger } from '../ux-sim/sim-world/nexus/HQ-DOOR-OPENS-DESIGN-ONLY';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'hq-door-live-')); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const never = () => { throw new Error('not asked here'); };
const ports = (): HqDoorPorts => ({ dir, pages: dir, signIn: { origin: 'https://s.example.com', page: 'https://s.example.com/' }, operator: never, boards: never, docs: never });
const until = async (ready: () => boolean): Promise<void> => { while (!ready()) await Bun.sleep(20); };

test('it dials only while the door is open, and off cuts the line', async () => {
  const dialled: RelayHostConnectorOptions[] = []; let cut = 0;
  const connect = (async (options: RelayHostConnectorOptions) => { dialled.push(options); return { serverId: 's', close: () => { cut++; } }; }) as unknown as typeof connectRelayHost;
  const running = runHqDoor(ports(), connect, async () => ({ daemonKeys: 'own', hostSigningKey: 'own' }) as unknown as RelayHostIdentity);
  try {
    expect(running.state()).toBe('shut');
    openDoor('hq.example.app', 'wss://relay.example.app', dir, dir);
    await until(() => running.state() === 'connected');
    expect(dialled).toHaveLength(1);
    expect(dialled[0]!.getMemberToken).toBeUndefined();
    expect((await dialled[0]!.handleRequest(new Request('http://hq.example.app/v1/terminals')))!.status).toBe(404);
    expect(dialled[0]!.hostSigningKey as unknown).toBe('own');
    expect(doorIdentityFile(dir)).not.toBe(join(dir, 'relay', 'host-key.json'));
    shutDoor(dir);
    expect((await dialled[0]!.handleRequest(new Request('http://hq.example.app/')))!.status).toBe(404);
    await until(() => running.state() === 'shut');
    expect(cut).toBe(1);
  } finally { running.stop(); }
});

test('a broken file keeps it shut; another address has no devices of the old one', () => {
  openDoor('hq.example.app', 'wss://relay.example.app', dir, dir); makeJoinCode(dir);
  openDoor('hq.example.app', 'wss://relay.example.app', dir, dir); expect(readKept(dir).join).not.toBeNull();
  openDoor('hq2.example.app', 'wss://relay.example.app', dir, dir); expect(readKept(dir).join).toBeNull();
  for (const bad of ['*.example.app', 'https://hq.example.app', 'hq', '']) expect(() => openDoor(bad, 'wss://relay.example.app', dir, dir)).toThrow();
  expect(() => openDoor('hq.example.app', 'ws://relay.example.app', dir, dir)).toThrow('wss');
  writeFileSync(join(dir, HQ_DOOR_FILE), '{"open":true}', { mode: 0o600 });
  expect(() => readKept(dir)).toThrow('malformed');
});

test('no headquarters, no door', () => {
  const gate = join(dir, 'gate.yaml'); writeFileSync(gate, 'schema: 1\nroutes: []\n');
  expect(() => liveDoorPorts(gate, dir, dir)).toThrow();
});

test('what a browser hands over is read exactly: broken bytes, another kind and a key that is no point are refused', () => {
  const want = { host: 'hq.example.app', question: 'q' };
  for (const bad of [undefined, null, {}, { client: 'x', data: 'x' }, { client: '%%', data: 'eA' }]) expect(newPasskey(bad, want)).toEqual({ ok: false, why: 'malformed' });
  const finger = playedFinger(), made = finger.make('q'), signed = finger.open('q');
  const key = newPasskey(made, want);
  if (!key.ok) throw new Error(key.why);
  expect(signedBy(signed, [key.value], want).ok).toBe(true);
  expect(signedBy({ ...signed, client: made.client }, [key.value], want)).toEqual({ ok: false, why: 'malformed' });
  expect(signedBy(signed, [], want)).toEqual({ ok: false, why: 'other-key' });
  const bytes = Buffer.from(made.data, 'base64url'); bytes[bytes.length - 1]! ^= 1;
  expect(newPasskey({ ...made, data: bytes.toString('base64url') }, want)).toEqual({ ok: false, why: 'malformed' });
});
