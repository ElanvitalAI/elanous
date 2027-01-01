import { describe, expect, test } from 'bun:test';
import Bonjour from 'bonjour-service';
import { announceDoor } from './announce.js';

type RecordData = { name: string; type: string; ttl: number; data: unknown };
function capture() {
  const packets: RecordData[][] = [];
  const bonjour = new Bonjour();
  const server = bonjour as unknown as { server: { mdns: { respond: (records: RecordData[], done?: () => void) => void } } };
  server.server.mdns.respond = (records, done) => { packets.push(records); done?.(); };
  return { packets, factory: () => bonjour };
}

describe('door announcement', () => {
  test('publishes only a generated label and port and sends a goodbye once', () => {
    const a = capture();
    const stop = announceDoor(43210, a.factory); // not-policy: test port
    expect(a.packets).toHaveLength(1);
    const records = a.packets[0]!;
    const ptr = records.find(r => r.type === 'PTR' && r.name === '_elanous-door._tcp.local');
    expect(ptr).toBeDefined();
    expect(ptr!.data).toMatch(/^Elanous [0-9a-f]{16}\._elanous-door\._tcp\.local$/);
    const srv = records.find(r => r.type === 'SRV');
    expect(srv?.data).toMatchObject({ port: 43210, target: expect.stringMatching(/^elanous-[0-9a-f]{16}\.local$/) });
    expect(records.find(r => r.type === 'TXT')?.data).toEqual([]);
    expect(records.some(r => r.type === 'AAAA')).toBe(false); // The door listens on an IPv4 address.
    stop();
    stop();
    expect(a.packets).toHaveLength(2);
    expect(a.packets[1]!.every(r => r.ttl === 0)).toBe(true);
  });
  test('a delayed publish completion cannot revive a closed announcement', async () => {
    const packets: RecordData[][] = [];
    const completions: Array<() => void> = [];
    const bonjour = new Bonjour();
    const server = bonjour as unknown as { server: { mdns: { respond: (records: RecordData[], done?: () => void) => void } } };
    server.server.mdns.respond = (records, done) => { packets.push(records); if (done) completions.push(done); };
    const stop = announceDoor(43210, () => bonjour); // not-policy: test port
    stop();
    expect(packets).toHaveLength(2);
    completions[0]!();
    completions[1]!();
    await new Promise(resolve => setTimeout(resolve, 3200)); // wait-reason: the library retries its first publication after three seconds
    expect(packets).toHaveLength(2);
  });
  test('different doors have different non-personal labels', () => {
    const a = capture(), b = capture();
    const stopA = announceDoor(43210, a.factory); // not-policy: test port
    const stopB = announceDoor(43211, b.factory); // not-policy: test port
    expect(a.packets[0]!.find(r => r.type === 'PTR')!.data).not.toEqual(b.packets[0]!.find(r => r.type === 'PTR')!.data);
    stopA(); stopB();
  });
});
