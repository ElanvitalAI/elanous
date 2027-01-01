import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { currentBackendId, registerBackend, useBackend } from '../nexus/config/secrets/index.js';
import { readActions } from './list.js';
import { callOwnAddress, saveOwnCall, validateOwnCallAddress } from './own-calls.js';

test('asks with the host and value names before trying to get the address', async () => {
  const seen: unknown[] = [];
  await expect(callOwnAddress({ host: 'hooks.example.com', secretRef: 'missing-address', method: 'POST', values: { item: 'one', count: '2' } }, async (host, names) => {
    seen.push(host, names);
    return false;
  })).rejects.toThrow('approval-denied');
  expect(seen).toEqual(['hooks.example.com', ['item', 'count']]);
});

test('saves the address only in the vault and lists a send-out action', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'own-call-'));
  const previous = currentBackendId(), secrets = new Map<string, string>();
  registerBackend({ id: 'gcp', get: async (id) => secrets.get(id), set: async (id, value) => { secrets.set(id, value); }, delete: async (id) => secrets.delete(id), list: async () => [...secrets.keys()], isAvailable: async () => ({ ok: true }) });
  useBackend('gcp');
  try {
    const address = 'https://1.1.1.1/hook?token=hidden-value';
    const id = await saveOwnCall({ title: 'Notify warehouse', address, method: 'POST', values: { fixed: 'one' }, blanks: ['item'] }, dir);
    const file = readFileSync(join(dir, `${id}.yaml`), 'utf8');
    expect(file).not.toContain('hidden-value');
    const saved = parse(file);
    expect(secrets.get(saved.run.call.secretRef)).toBe(address);
    const ours = join(dir, 'ours'); mkdirSync(ours);
    const actions = readActions({ ours, mine: dir });
    expect(actions.actions.find((a) => a.id === id)?.kind).toBe('send-out');
  } finally { useBackend(previous); rmSync(dir, { recursive: true, force: true }); }
});

test('refuses insecure and private addresses when saving', async () => {
  const signal = new AbortController().signal;
  for (const address of ['http://example.com', 'https://user:pass@example.com/', 'https://127.0.0.1/', 'https://169.254.169.254/', 'https://[::1]/']) {
    await expect(validateOwnCallAddress(address, signal)).rejects.toThrow();
  }
});

import { describe } from 'bun:test';
import { EventEmitter } from 'node:events';
import type { request as httpsRequest, RequestOptions } from 'node:https';
import { executeOwnCall, isPublicOwnCallAddress, type DirectOwnCall } from './own-calls.js';

const call: DirectOwnCall = { url: 'https://example.com/path?q=1', method: 'POST', headers: { 'content-type': 'text/plain' }, secretHeaders: { authorization: 'ref:secret:key' }, body: 'exact' };
function fake(status = 200) {
  const captured: { options?: RequestOptions; body?: unknown; count: number } = { count: 0 };
  const request = ((options: RequestOptions, cb: (r: unknown) => void) => {
    captured.count++; captured.options = options;
    const req = new EventEmitter() as EventEmitter & { end: (body: unknown) => void; destroy: () => void };
    req.destroy = () => {}; req.end = body => { captured.body = body; queueMicrotask(() => cb({ statusCode: status, resume() {} })); };
    return req;
  }) as unknown as typeof httpsRequest;
  return { captured, request };
}
const resolve = async () => ['8.8.8.8'];
const readSecret = async () => 'Bearer hidden';
describe('own calls', () => {
  test('rejects private, mapped, metadata, special and malformed addresses', () => {
    for (const ip of ['127.0.0.1','10.0.0.1','169.254.169.254','100.64.0.1','::1','::ffff:8.8.8.8','fc00::1','fe80::1','2001:db8::1','bad']) expect(isPublicOwnCallAddress(ip)).toBe(false);
    for (const ip of ['8.8.8.8', '2606:4700:4700::1111']) expect(isPublicOwnCallAddress(ip)).toBe(true);
  });
  test('pins the checked address, sends exact approved fields and resolves secret by reference', async () => {
    const f = fake(); let refs: string[] = [];
    expect(await executeOwnCall(call, call, { resolve, request: f.request, readSecret: async ref => { refs.push(ref); return 'Bearer hidden'; } })).toEqual({ ok: true, status: 200, firstLine: '' });
    expect(refs).toEqual(['ref:secret:key']); expect(f.captured.body).toBe('exact');
    expect(f.captured.options?.method).toBe('POST'); expect(f.captured.options?.hostname).toBe('example.com');
    expect(f.captured.options?.headers).toEqual({ 'content-type': 'text/plain', authorization: 'Bearer hidden' });
    let pinned = ''; (f.captured.options!.lookup as Function)('example.com', {}, (_err: unknown, ip: string) => { pinned = ip; }); expect(pinned).toBe('8.8.8.8');
  });
  test('denies changed approval and mixed DNS answers before sending', async () => {
    const f = fake();
    expect(await executeOwnCall(call, { ...call, body: 'different' }, { resolve, readSecret, request: f.request })).toEqual({ ok: false, error: 'changed' });
    expect(await executeOwnCall(call, call, { resolve: async () => ['8.8.8.8', '127.0.0.1'], readSecret, request: f.request })).toEqual({ ok: false, error: 'address' });
    expect(f.captured.count).toBe(0);
  });
  test('refuses HTTP, URL credentials, missing vault secret and redirects without retry', async () => {
    const f = fake(302);
    for (const url of ['http://example.com/', 'https://user:pass@example.com/']) expect((await executeOwnCall({ ...call, url }, { ...call, url }, { resolve, request: f.request })).ok).toBe(false);
    expect(await executeOwnCall(call, call, { resolve, request: f.request })).toEqual({ ok: false, error: 'secret' });
    expect(await executeOwnCall(call, call, { resolve, readSecret, request: f.request })).toEqual({ ok: false, error: 'redirect' });
    expect(f.captured.count).toBe(1);
  });
});


describe('response handling', () => {
const call = { url: 'https://example.com/hidden-token', method: 'POST' };
const resolve = async () => ['8.8.8.8'];

function response(chunks: string[], broken = false) {
  return ((_options: unknown, callback: (res: unknown) => void) => {
    const req = new EventEmitter() as EventEmitter & { end(): void; destroy(): void };
    req.destroy = () => {};
    req.end = () => queueMicrotask(() => {
      const res = new EventEmitter() as EventEmitter & { statusCode: number; resume(): void; setEncoding(): void };
      res.statusCode = 200;
      res.setEncoding = () => {};
      res.resume = () => queueMicrotask(() => {
        for (const chunk of chunks) res.emit('data', chunk);
        if (broken) res.emit('error', new Error('broken')); else res.emit('end');
      });
      callback(res);
    });
    return req;
  }) as unknown as typeof httpsRequest;
}

test('response redacts the address secret and keeps only the first line', async () => {
  expect(await executeOwnCall(call, call, { resolve, request: response(['hidden-token\nignored']) })).toEqual({ ok: true, status: 200, firstLine: '' });
  expect(await executeOwnCall(call, call, { resolve, request: response(['accepted\n', 'ignored']) })).toEqual({ ok: true, status: 200, firstLine: 'accepted' });
});

test('broken response is not a successful send', async () => {
  expect(await executeOwnCall(call, call, { resolve, request: response(['partial'], true) })).toEqual({ ok: false, error: 'failed' });
});

});
