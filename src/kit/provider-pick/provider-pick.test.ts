// PROVIDER-PICK-ALL-FOUR — the interface slice (resolve · KeyStore · model) the Atelier hand builds on. 🔗 COMPUTE-GRANT §9j · §9k
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { memoryKeyStore } from './key-store.js';
import { loadProviderPickPolicy } from './model.js';
import { resolve } from './resolve.js';

const policy = loadProviderPickPolicy();
const seatsAt = (jobs: string[][], until = '2099-01-01T00:00:00.000Z') => {
  const f = join(mkdtempSync(join(tmpdir(), 'pp-seats-')), 'compute-grant', 'seats.json');
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(f, JSON.stringify({ seats: jobs.map((j, i) => ({ relay: 'https://relay.test', grant: `g${i}`, seat: `seat_${i}`, token: `egs_${'x'.repeat(30)}${i}`, from: 'Class', jobs: j, until, redeemedAt: '2027-01-04T00:00:00.000Z' })), pending: [] }), { mode: 0o600 });
  return f;
};
const empty = () => seatsAt([]);

describe('PROVIDER-PICK — resolve(capability) → handle or guidance (never a value)', () => {

  test('exclude skips a failed (provider, source) pair so the next call is the fallback', async () => {
    const keys = memoryKeyStore({ MESHY_API_KEY: 'k' });
    const subs = { runpod: async () => true };
    const f = seatsAt([['image-to-3d']]);
    const first = await resolve('gen3d', { policy, keys, seatsFile: f, subscriptions: subs });
    expect(first).toMatchObject({ provider: 'meshy', source: 'own-key' });
    const next = await resolve('gen3d', { policy, keys, seatsFile: f, exclude: [{ provider: 'meshy', source: 'own-key' }] });
    expect(next).toMatchObject({ provider: 'runpod', source: 'seat' });
    const none = await resolve('gen3d', { policy, keys, seatsFile: f, exclude: [{ provider: 'meshy', source: 'own-key' }, { provider: 'runpod', source: 'seat' }] });
    expect('none' in none).toBe(true);
  });
  test('the shipped policy names the four capabilities and their sources', () => {
    expect(Object.keys(policy.capabilities).sort()).toEqual(['gen3d', 'image', 'llm', 'video']);
    expect(policy.order).toEqual(['own-key', 'seat', 'subscription']);
    expect(policy.capabilities.gen3d!.providers.map((p) => p.id)).toEqual(['runpod', 'meshy', 'higgsfield']);
  });

  test('own key first: a stored Meshy key wins over a class seat · the handle carries the ref, not the key', async () => {
    const keys = memoryKeyStore({ MESHY_API_KEY: 'msy-secret-value' });
    const r = await resolve('gen3d', { policy, keys, seatsFile: seatsAt([['image-to-3d']]) });
    expect(r).toEqual({ provider: 'meshy', source: 'own-key', handle: { source: 'own-key', keyRef: 'MESHY_API_KEY' } });
    expect(JSON.stringify(r)).not.toContain('msy-secret-value');
  });

  test('no key → the class seat whose jobs match (RunPod image-to-3d) · the token never appears', async () => {
    const f = seatsAt([['llm-key'], ['image-to-3d']]);
    const r = await resolve('gen3d', { policy, keys: memoryKeyStore(), seatsFile: f });
    expect(r).toMatchObject({ provider: 'runpod', source: 'seat', handle: { source: 'seat', seat: 'seat_1', job: 'image-to-3d', seatsFile: f } });
    expect(JSON.stringify(r)).not.toContain('egs_');
  });

  test('an expired seat is not offered · a subscription detector is the last source · nothing → guidance in the locale', async () => {
    const old = seatsAt([['image-to-3d']], '2000-01-01T00:00:00.000Z');
    expect(await resolve('gen3d', { policy, keys: memoryKeyStore(), seatsFile: old, locale: 'ko' })).toEqual({ none: true, guidance: policy.capabilities.gen3d!.guidance.ko });
    const r = await resolve('image', { policy, keys: memoryKeyStore(), seatsFile: empty(), subscriptions: { 'codex-subscription': async () => true } });
    expect(r).toEqual({ provider: 'codex-subscription', source: 'subscription', handle: { source: 'subscription', vendor: 'codex-subscription' } });
  });

  test("a person's pick (Settings) is tried alone · an unknown capability answers with guidance", async () => {
    const keys = memoryKeyStore({ MESHY_API_KEY: 'k' });
    const r = await resolve('gen3d', { policy, keys, seatsFile: seatsAt([['image-to-3d']]), pinned: { provider: 'runpod' } });
    expect(r).toMatchObject({ provider: 'runpod', source: 'seat' });
    expect(await resolve('sound', { policy, keys, seatsFile: empty() })).toEqual({ none: true, guidance: '' });
    for (const name of ['toString', '__proto__', 'constructor', 'hasOwnProperty']) expect(await resolve(name, { policy, keys, seatsFile: empty() })).toEqual({ none: true, guidance: '' });
  });
});
