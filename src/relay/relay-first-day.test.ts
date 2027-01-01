// The first bytes of a day wait for the member server's numbers. Against a member server that does not know the question, or says nothing, that may cost a
// short wait and nothing else: every byte arrives, in order, and no connection closes. The computer and the phone here know nothing of pacing.
import { afterEach, describe, expect, test } from 'bun:test';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { challengeMessage, generateDaemonKeyPair, serverIdFromPublicKey } from './channel.js';
import { connectRelayHost } from './host-connector.js';
import { managedHostAttestationMessage, managedHostKeyProofMessage, type ManagedHostRouteAttestationPayload } from './managed-host-enrollment.js';
import { enrollmentPolicy } from './enrollment-policy.js';
import { startRelayServer } from './relay-server.js';
import { createRelayTrafficLedger } from './relay-traffic-ledger.js';
import { startRelayUsageReporter } from './relay-usage-reporter.js';

const undo: (() => void)[] = [];
afterEach(() => { for (const f of undo.splice(0).reverse()) f(); });
async function until<T>(f: () => T | undefined | null | false, what: string): Promise<T> {
  for (let n = 0; n < 800; n++) { const v = f(); if (v) return v; await Bun.sleep(10); }
  throw new Error(`not within 8 s: ${what}`);
}
/** The member server before the day's numbers: a question it does not know is a wrong report (400). «silent» takes the question and never answers. */
type Kind = 'old' | 'silent' | 'new';
function memberServer(first: Kind) {
  const state = { kind: first, questions: 0 };
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, idleTimeout: 30, async fetch(request) {
    const body = await request.json() as { month: string; bytes: number; slowDay?: string };
    state.questions++;
    if (state.kind === 'silent') return new Promise<Response>(() => {});
    if (state.kind === 'new' && body.slowDay && body.bytes === undefined) return Response.json({ month: body.slowDay.slice(0, 7), slowDay: body.slowDay, totalBytes: 0, slowTotalBytes: 0, relayTotalBytes: 0, relaySlowBytes: 0 });
    if (Object.keys(body).sort().join() !== 'bytes,memberId,month,relayId,sequence') return new Response('Invalid report', { status: 400 });
    return Response.json({ month: body.month, totalBytes: body.bytes });
  } });
  undo.push(() => { void server.stop(true); });
  return { state, url: `http://127.0.0.1:${server.port}` };
}
async function world(kind: Kind) {
  const root = mkdtempSync(join(tmpdir(), 'relay-first-day-')); undo.push(() => rmSync(root, { recursive: true, force: true }));
  const computers = await Promise.all(['ann', 'bob'].map(async (name) => {
    const daemonKeys = await generateDaemonKeyPair(), signing = generateKeyPairSync('ed25519');
    return { name, daemonKeys, key: signing.privateKey, serverId: serverIdFromPublicKey(daemonKeys.publicKey), pub: (signing.publicKey.export({ format: 'der', type: 'spki' }) as Buffer).subarray(-32).toString('base64url') };
  }));
  const issuer = generateKeyPairSync('ed25519'), issuerPub = (issuer.publicKey.export({ format: 'der', type: 'spki' }) as Buffer).subarray(-32).toString('base64url');
  const clock = { add: 0 }, now = () => Date.now() + clock.add, ledger = createRelayTrafficLedger(join(root, 'traffic.sqlite'), root, 'relay-a', now), member = memberServer(kind);
  // The customers' relay: 20 MB a minute, pacing on, the month's amounts of the policy. Both are free members who came by themselves: whoever the operator lists is not limited.
  const relay = startRelayServer({ hostname: '127.0.0.1', port: 0, publicDomain: 'elanous.app', memberRequired: true, trafficNowForTesting: now, trafficStore: ledger,
    trafficCap: { pacedHostFrames: true, free: { memberBytesPerMinute: 20_000_000, connectionBytesPerMinute: 20_000_000, monthBytes: enrollmentPolicy.freeMonthlyBytes, slowBytesPerSecond: enrollmentPolicy.freeSlowBytesPerSecond,
      slowBurstBytes: enrollmentPolicy.freeSlowBurstBytes, slowDayBytes: enrollmentPolicy.freeSlowDayBytes, slowestBytesPerSecond: enrollmentPolicy.freeSlowestBytesPerSecond } },
    trustedHostKeys: new Map(), hostOwnerMemberIds: new Map(), publicDispatchRoutes: new Map(), managedHostEnrollment: { issuerPublicKeys: new Map([['fixture', issuerPub]]) },
    validateMemberToken: async (t) => (t.startsWith('emt_') ? { memberId: t.slice(4) } : null) });
  for (const c of computers) {
    const at = Date.now(), attestation: ManagedHostRouteAttestationPayload = { schema: 'elanous-relay-host-enroll/v1', issuerId: 'fixture', serverId: c.serverId, hostSigningPublicKey: c.pub, ownerMemberId: c.name, user: c.name, app: 'notes',
      nonce: `synthetic-nonce-00000${c.name}`, issuedAt: new Date(at).toISOString(), expiresAt: new Date(at + 900_000).toISOString() };
    expect(relay.enrollManagedHost({ attestation, issuerSignature: sign(null, managedHostAttestationMessage(attestation), issuer.privateKey).toString('base64url'), hostKeyProof: sign(null, managedHostKeyProofMessage(attestation), c.key).toString('base64url') }).ok).toBe(true);
  }
  undo.push(() => relay.stop());
  const reporter = startRelayUsageReporter({ nexusUrl: 'https://member.invalid', credential: `eru_${'a'.repeat(32)}`, ledger, fetcher: ((_url: unknown, init?: RequestInit) => fetch(member.url, init)) as typeof fetch });
  undo.push(() => reporter.stop());
  return { relay, computers, member, clock };
}
type World = Awaited<ReturnType<typeof world>>;
function socket(url: string, token: string) {
  const ws = new WebSocket(url, [token]), said: Record<string, unknown>[] = [], got: Uint8Array[] = [], state = { closed: 0, why: '' };
  ws.binaryType = 'arraybuffer'; undo.push(() => ws.close());
  ws.onmessage = (e) => { if (typeof e.data === 'string') said.push(JSON.parse(e.data) as Record<string, unknown>); else got.push(new Uint8Array(e.data as ArrayBuffer)); };
  ws.onclose = (e) => { state.closed = e.code; state.why = e.reason; };
  return { ws, said, got, state, heard: (type: string) => until(() => said.find((m) => m.type === type), type) };
}
/** Neither side ever asks for a place to send, and neither reads the relay's words about waiting. */
async function oldPair(w: World, at: number) {
  const c = w.computers[at]!, host = socket(`ws://127.0.0.1:${w.relay.port}/host?serverId=${c.serverId}`, `emt_${c.name}`), { nonce } = await host.heard('challenge') as { nonce: string };
  host.ws.send(JSON.stringify({ type: 'auth', publicKey: c.pub, signature: sign(null, challengeMessage(c.serverId, nonce), c.key).toString('base64url') })); await host.heard('authenticated');
  const phone = socket(`ws://127.0.0.1:${w.relay.port}/client?serverId=${c.serverId}`, `emt_${c.name}`), { clientId } = await phone.heard('connected') as { clientId: number };
  const answer = (b: Uint8Array) => { const f = new Uint8Array(b.length + 4); new DataView(f.buffer).setUint32(0, clientId); f.set(b, 4); host.ws.send(f); };
  return { host, phone, answer, open: () => expect([host.state, phone.state]).toEqual([{ closed: 0, why: '' }, { closed: 0, why: '' }]) };
}
const piece = (n: number, size = 1000) => new Uint8Array(size).fill(n);
/** Twelve pieces there and twelve back, sent at once. Gives the time until the last of them. */
async function talk(p: Awaited<ReturnType<typeof oldPair>>, size = 1000) {
  const began = Date.now(), h = p.host.got.length, q = p.phone.got.length;
  for (let n = 1; n <= 12; n++) p.phone.ws.send(piece(n, size));
  for (let n = 1; n <= 12; n++) p.answer(piece(n, size));
  await until(() => p.host.got.length >= h + 12 && p.phone.got.length >= q + 12, 'all pieces');
  expect(p.host.got.slice(h).map((f) => [f.length - 4, f[4]!])).toEqual(Array.from({ length: 12 }, (_, n) => [size, n + 1]));
  expect(p.phone.got.slice(q).map((f) => [f.length, f[0]!])).toEqual(Array.from({ length: 12 }, (_, n) => [size, n + 1]));
  p.open(); return Date.now() - began;
}

const most = { old: 1_500, silent: 4_500 }; // not-policy: a test's patience; the question itself ends after 3 s
for (const kind of ['old', 'silent'] as const) describe(`a member server that is ${kind}`, () => {
  test('the first bytes of an old phone and an old computer arrive, and nothing closes', async () => {
    const w = await world(kind), one = await oldPair(w, 0), took = await talk(one);
    expect(w.member.state.questions).toBeGreaterThan(0); expect(took).toBeLessThan(most[kind]);
    if (kind === 'silent') expect(took).toBeGreaterThan(1_000); // it really waited
    expect(await talk(one)).toBeLessThan(500);
    expect(await talk(await oldPair(w, 1))).toBeLessThan(500); // the next person does not wait for a server that is known to be away
    console.log(`first talk, ${kind}: ${took} ms`);
  }, 30_000);
  test('a page asked for over the address is answered, not refused', async () => {
    const w = await world(kind), c = w.computers[0]!;
    const host = await connectRelayHost({ relayUrl: `ws://127.0.0.1:${w.relay.port}/host`, daemonKeys: c.daemonKeys, hostSigningKey: c.key, getMemberToken: () => `emt_${c.name}`, handleRequest: () => new Response('hello') });
    undo.push(() => host.close()); await until(() => w.relay.publicHostReady(c.serverId), 'the computer');
    const began = Date.now(), seen = await Promise.all([1, 2, 3].map(async () => { const r = await fetch(`http://127.0.0.1:${w.relay.port}/`, { headers: { host: `notes--${c.name}.elanous.app`, authorization: `Bearer emt_${c.name}` } }); return [r.status, await r.text()]; }));
    expect(seen).toEqual([[200, 'hello'], [200, 'hello'], [200, 'hello']]); expect(Date.now() - began).toBeLessThan(most[kind]);
  }, 30_000);
  test('midnight passes while much is being sent', async () => {
    const w = await world(kind), one = await oldPair(w, 0); await talk(one);
    w.clock.add = 24 * 60 * 60_000; expect(await talk(one, 70_000)).toBeLessThan(most[kind] + 1_000);
  }, 30_000);
});
test('a member server that answered all day and says nothing at midnight costs the same short wait', async () => {
  const w = await world('new'), one = await oldPair(w, 0); await talk(one); expect(await talk(one)).toBeLessThan(500);
  w.member.state.kind = 'silent'; w.clock.add = 24 * 60 * 60_000; const took = await talk(one, 70_000);
  expect(took).toBeGreaterThan(1_000); expect(took).toBeLessThan(most.silent + 1_000);
}, 30_000);
