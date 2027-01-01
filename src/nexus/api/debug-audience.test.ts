import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claimPhoneInvite, endPhone, makePhoneInvite } from '../../auth/phone-keys.js';
import { requestDebugAudience } from './debug-audience.js';
import type { MetaApiOpts } from './meta-api-opts.js';
import { registerRequestDevice } from './request-device.js';

let dir: string;
const before = process.env.ELANOUS_STATE_DIR;
const opts = { bearerToken: 'made-up-owner-token-0123456789' } as MetaApiOpts;

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'phone-owner-')); process.env.ELANOUS_STATE_DIR = dir; });
afterEach(() => { if (before === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = before; rmSync(dir, { recursive: true, force: true }); });

function ask(key: string, device?: string, how: 'socket' | 'header' = 'socket'): Request {
  const req = new Request('http://hq.example/v1/acp', { headers: how === 'socket' ? { 'sec-websocket-protocol': `elanous, bearer.${key}` } : { authorization: `Bearer ${key}` } });
  if (device) registerRequestDevice(req, device);
  return req;
}

test('the chat of the person\'s own phone is the owner\'s chat, on that phone alone', async () => {
  const got = claimPhoneInvite(makePhoneInvite({ dir, headquarters: true }).code, 'made-up phone', { dir, device: 'phone-A' })!;
  expect(await requestDebugAudience(ask(got.key, 'phone-A'), opts)).toBe('operator');
  expect(await requestDebugAudience(ask(got.key, 'phone-A', 'header'), opts)).toBe('operator');
  expect(await requestDebugAudience(ask(got.key, 'phone-B'), opts)).toBe('unknown');
  expect(await requestDebugAudience(ask(got.key), opts)).toBe('unknown');
  endPhone(got.phone.id, { dir });
  expect(await requestDebugAudience(ask(got.key, 'phone-A'), opts)).toBe('unknown');
});

test('a browser that shows no key is not the owner', async () => {
  const req = new Request('http://hq.example/v1/acp', { headers: { 'sec-fetch-site': 'same-origin' } });
  registerRequestDevice(req, 'phone-A');
  expect(await requestDebugAudience(req, opts)).toBe('unknown');
});
