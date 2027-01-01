import { expect, test } from 'bun:test';
import { createGmailConnect } from './gmail-connect.js';

test('owner consent uses read-only scope, PKCE and stores the refresh credential once', async () => {
  const saved = new Map<string, string>([['GOOGLE_OAUTH_CLIENT_ID', 'client'], ['GOOGLE_OAUTH_CLIENT_SECRET', 'secret']]);
  let exchanges = 0;
  const connect = createGmailConnect({ get: async id => saved.get(id), set: async (id, value) => { saved.set(id, value); }, fetch: async (url, init) => {
    expect(url).toBe('https://oauth2.googleapis.com/token');
    const form = init?.body as URLSearchParams; expect(form.get('code_verifier')).toBeTruthy(); expect(form.get('redirect_uri')).toBe('http://localhost:12345/app/automations/'); exchanges++;
    return Response.json({ refresh_token: 'private', scope: 'https://www.googleapis.com/auth/gmail.readonly' });
  } });
  const auth = new URL(await connect.start('http://localhost:12345'));
  expect(auth.searchParams.get('scope')).toBe('https://www.googleapis.com/auth/gmail.readonly'); expect(auth.searchParams.get('code_challenge_method')).toBe('S256');
  const callback = new URL(auth.searchParams.get('redirect_uri')!); callback.searchParams.set('state', auth.searchParams.get('state')!); callback.searchParams.set('code', 'approved');
  const id = await connect.complete(callback.toString());
  expect(JSON.parse(saved.get(id)!).refresh_token).toBe('private');
  await expect(connect.complete(callback.toString())).rejects.toThrow('authorization refused'); expect(exchanges).toBe(1);
});

test('remote origins, wrong state, expired grants and denied scopes do not store credentials', async () => {
  let now = 1, writes = 0;
  const connect = createGmailConnect({ get: async () => 'client', set: async () => { writes++; }, now: () => now, fetch: async () => Response.json({ refresh_token: 'private', scope: 'other' }) });
  await expect(connect.start('https://attacker.example')).rejects.toThrow('local browser required');
  const auth = new URL(await connect.start('http://127.0.0.1:12345'));
  const callback = new URL(auth.searchParams.get('redirect_uri')!); callback.searchParams.set('state', 'wrong'); callback.searchParams.set('code', 'code');
  await expect(connect.complete(callback.toString())).rejects.toThrow('authorization refused');
  callback.searchParams.set('state', auth.searchParams.get('state')!);
  await expect(connect.complete(callback.toString())).rejects.toThrow('authorization refused');
  const expired = new URL(await connect.start('http://127.0.0.1:12345')); callback.searchParams.set('state', expired.searchParams.get('state')!); now += 600001;
  await expect(connect.complete(callback.toString())).rejects.toThrow('authorization refused'); expect(writes).toBe(0);
});
