// A small device reaches its own person's computer through a relay that demands a member, and reaches nothing else. A real relay, the real host
// connector and real sockets on one computer.
import { afterEach, describe, expect, test } from 'bun:test';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { createPhoneChannel, generateDaemonKeyPair, serverIdFromPublicKey } from './channel.js';
import { DEVICE_LINE_PROTOCOL, DEVICE_LINES_MOST, deviceTicketHash, readDeviceTickets, type DeviceTicket } from './device-tickets.js';
import { connectRelayHost, type RelayDeviceEnd, type RelayDeviceLine } from './host-connector.js';
import { startRelayServer } from './relay-server.js';

const undo: (() => void)[] = [];
afterEach(() => { for (const f of undo.splice(0).reverse()) f(); });
async function until<T>(f: () => T | undefined | null | false, what: string): Promise<T> {
  for (let n = 0; n < 300; n++) { const v = f(); if (v) return v; await Bun.sleep(10); }
  throw new Error(`not within 3 s: ${what}`);
}
const ticket = (): string => `edt_${randomBytes(32).toString('base64url')}`;
const named = (t: string, more: Partial<DeviceTicket> = {}): DeviceTicket => ({ hash: deviceTicketHash(t), until: Date.now() + 60_000, ...more });
const words = (b: Uint8Array): string => new TextDecoder().decode(b), bytes = (t: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(t);

async function computer(member: string) {
  const daemonKeys = await generateDaemonKeyPair(), signing = generateKeyPairSync('ed25519');
  return { member, daemonKeys, key: signing.privateKey, serverId: serverIdFromPublicKey(daemonKeys.publicKey), pub: (signing.publicKey.export({ format: 'der', type: 'spki' }) as Buffer).subarray(-32).toString('base64url') };
}
type Computer = Awaited<ReturnType<typeof computer>>;
function relayFor(computers: Computer[], deviceTickets = true) {
  const relay = startRelayServer({ hostname: '127.0.0.1', port: 0, memberRequired: true, ...(deviceTickets ? { deviceTickets: true } : {}), trustedHostKeys: new Map(computers.map((c) => [c.serverId, c.pub])),
    hostOwnerMemberIds: new Map(computers.map((c) => [c.serverId, c.member])), validateMemberToken: async (t) => t.startsWith('emt_') ? { memberId: t.slice(4) } : null });
  undo.push(() => relay.stop());
  return relay;
}
type Relay = ReturnType<typeof relayFor>;
/** The computer's end: it answers every device line with the same words, and counts what reached its request road. */
async function connect(relay: Relay, c: Computer, doors = true) {
  const lines: (RelayDeviceLine & { heard: string[]; over: boolean })[] = [], requests: string[] = [];
  const host = await connectRelayHost({ relayUrl: `ws://127.0.0.1:${relay.port}/host`, daemonKeys: c.daemonKeys, hostSigningKey: c.key, getMemberToken: () => `emt_${c.member}`,
    handleRequest: (r) => { requests.push(new URL(r.url).pathname); return new Response('the owner'); },
    ...(doors ? { onDeviceLine: (line: RelayDeviceLine): RelayDeviceEnd => { const one = { ...line, heard: [] as string[], over: false }; lines.push(one); return { take: (b) => { one.heard.push(words(b)); line.send(bytes(`heard ${words(b)}`)); }, gone: () => { one.over = true; } }; } } : {}) });
  undo.push(() => host.close());
  return { host, lines, requests };
}
function open(relay: Relay, serverId: string, protocols: string[]) {
  const ws = new WebSocket(`ws://127.0.0.1:${relay.port}/client?serverId=${serverId}`, protocols), got: string[] = [], state = { control: [] as string[], closed: 0 };
  ws.binaryType = 'arraybuffer'; undo.push(() => ws.close());
  ws.onmessage = (e) => { if (typeof e.data === 'string') state.control.push(e.data); else got.push(words(new Uint8Array(e.data as ArrayBuffer))); };
  ws.onclose = (e) => { state.closed = e.code; };
  return { ws, got, state, connected: () => until(() => state.control.some((m) => m.includes('"connected"')), 'connected'), closed: () => until(() => state.closed, 'closed') };
}
const device = (relay: Relay, serverId: string, t: string) => open(relay, serverId, [DEVICE_LINE_PROTOCOL, t]);

describe('device tickets', () => {
  test('a named ticket opens one line to that computer, both ways, and never its request road', async () => {
    const c = await computer('ann'), relay = relayFor([c]), end = await connect(relay, c), t = ticket();
    expect(end.host.nameDeviceTickets([named(t)])).toBe(true);
    const d = device(relay, c.serverId, t); await d.connected();
    d.ws.send(bytes('good morning')); await until(() => d.got[0], 'an answer');
    expect(d.got).toEqual(['heard good morning']); expect(end.lines[0]!.heard).toEqual(['good morning']);
    // What would open the owner's sealed channel is only bytes for the door.
    const phone = await createPhoneChannel(c.daemonKeys.publicKey, c.daemonKeys.publicKey); if (!phone.ok) throw new Error(phone.reason);
    d.ws.send(new Uint8Array(phone.value.phonePublicKey)); await until(() => end.lines[0]!.heard.length === 2, 'the bytes');
    expect(end.requests).toEqual([]);
  });
  test('a ticket nobody named, one that ended and one taken away are refused', async () => {
    const c = await computer('ann'), relay = relayFor([c]), end = await connect(relay, c), old = ticket(), away = ticket();
    end.host.nameDeviceTickets([named(old, { until: Date.now() - 1 }), named(away)]);
    end.host.nameDeviceTickets([]);
    for (const t of [ticket(), old, away]) expect(await device(relay, c.serverId, t).closed()).toBe(4401);
    expect(end.lines).toHaveLength(0);
  });
  test('a one-time ticket is worth one line, a standing one comes back', async () => {
    const c = await computer('ann'), relay = relayFor([c]), end = await connect(relay, c), once = ticket(), standing = ticket();
    end.host.nameDeviceTickets([named(once, { once: true }), named(standing)]);
    const first = device(relay, c.serverId, once); await first.connected();
    expect(await device(relay, c.serverId, once).closed()).toBe(4401);
    for (let n = 0; n < 2; n++) { const d = device(relay, c.serverId, standing); await d.connected(); d.ws.close(); await d.closed(); }
  });
  test('the ticket of one computer opens no other computer, and is no member token', async () => {
    const a = await computer('ann'), b = await computer('bob'), relay = relayFor([a, b]), ends = [await connect(relay, a), await connect(relay, b)], t = ticket();
    ends[0]!.host.nameDeviceTickets([named(t)]);
    expect(await device(relay, b.serverId, t).closed()).toBe(4401);
    const asHost = new WebSocket(`ws://127.0.0.1:${relay.port}/host?serverId=${a.serverId}`, [DEVICE_LINE_PROTOCOL, t]); let code = 0; asHost.onclose = (e) => { code = e.code; };
    expect(await until(() => code, 'closed')).toBe(4401);
    expect((await fetch(`http://127.0.0.1:${relay.port}/client?serverId=${a.serverId}`, { headers: { authorization: `Bearer ${t}` } })).status).toBe(401);
    expect(ends.flatMap((e) => e.lines)).toHaveLength(0);
  });
  test('the owner still comes in as before, on the request road, and finds room beside the devices', async () => {
    const c = await computer('ann'), relay = relayFor([c]), end = await connect(relay, c), t = ticket(); end.host.nameDeviceTickets([named(t)]);
    for (let n = 0; n < DEVICE_LINES_MOST; n++) await device(relay, c.serverId, t).connected();
    expect(await device(relay, c.serverId, t).closed()).toBe(1008);
    const owner = open(relay, c.serverId, ['emt_ann']); await owner.connected();
    expect(end.lines).toHaveLength(DEVICE_LINES_MOST);
    expect(relay.stats(c.serverId)?.clients).toBe(DEVICE_LINES_MOST + 1);
  });
  test('the computer closes a line, and its own end takes the tickets with it', async () => {
    const c = await computer('ann'), relay = relayFor([c]), end = await connect(relay, c), t = ticket(); end.host.nameDeviceTickets([named(t)]);
    const one = device(relay, c.serverId, t); await one.connected(); (await until(() => end.lines[0], 'line')).close();
    expect(await one.closed()).toBe(1000); await until(() => end.lines[0]!.over, 'told');
    const two = device(relay, c.serverId, t); await two.connected(); end.host.close();
    expect(await two.closed()).toBe(1012);
    const back = await connect(relay, c);
    expect(await device(relay, c.serverId, t).closed()).toBe(4401);
    back.host.nameDeviceTickets([named(t)]); await device(relay, c.serverId, t).connected();
  });
  test('without the start flag nothing changes: the host is told so and sends nothing, a ticket opens nothing', async () => {
    const c = await computer('ann'), relay = relayFor([c], false), end = await connect(relay, c), t = ticket();
    expect(end.host.nameDeviceTickets([named(t)])).toBe(false);
    expect(await device(relay, c.serverId, t).closed()).toBe(4401); expect(end.host.readyState).toBe(WebSocket.OPEN);
  });
  test('a computer without a device door closes such a line', async () => {
    const c = await computer('ann'), relay = relayFor([c]), end = await connect(relay, c, false), t = ticket(); end.host.nameDeviceTickets([named(t)]);
    expect(await device(relay, c.serverId, t).closed()).toBe(1000);
  });
  test('only a well-formed list is taken, and no ticket lives longer than a day without being named again', () => {
    const good = [deviceTicketHash('edt_x'), 5_000, 1];
    expect([...readDeviceTickets([good, [deviceTicketHash('edt_y'), 9e14]], 1_000)!.values()]).toEqual([{ hash: good[0] as string, until: 5_000, once: true }, { hash: deviceTicketHash('edt_y'), until: 1_000 + 86_400_000 }]);
    for (const bad of [null, {}, [['short', 5_000]], [[good[0], '5000']], [{}], new Array(33).fill(good)]) expect(readDeviceTickets(bad, 1_000)).toBeNull();
  });
});
