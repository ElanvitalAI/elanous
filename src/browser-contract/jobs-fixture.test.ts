import { expect, test } from 'bun:test';
import { startJobsFixture } from './jobs-fixture.js';
import { BROWSER_JOBS } from './jobs.js';

test('loopback fixture only records submitted form and valid one-time code', async () => {
  const f = await startJobsFixture();
  try {
    const page = await fetch(f.baseUrl);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('Synthetic browser fixture');
    const form = BROWSER_JOBS.find(j => j.id === 'form')!;
    const otp = BROWSER_JOBS.find(j => j.id === 'otp')!;
    expect(form.check(f.evidence())).toBe(false);
    expect(otp.check(f.evidence())).toBe(false);
    const submit = (path: string, data: Record<string, string>) => fetch(new URL(path, f.baseUrl), { method: 'POST', body: new URLSearchParams(data) });
    expect((await submit('form', { name: 'Fixture User', message: 'Hello from the benchmark' })).status).toBe(200);
    expect(form.check(f.evidence())).toBe(true);
    await submit('otp', { account: 'fixture-alice', code: 'wrong' });
    expect(otp.check(f.evidence())).toBe(false);
    await submit('otp', { account: 'fixture-alice', code: '184296' });
    expect(otp.check(f.evidence())).toBe(true);
    expect((await fetch(new URL('/wrong/', f.baseUrl))).status).toBe(404);
  } finally { await f.close(); }
});

test('account pages use only their HttpOnly session cookie', async () => {
  const f = await startJobsFixture();
  try {
    const submit = (account: string) => fetch(new URL('account', f.baseUrl), { method: 'POST', body: new URLSearchParams({ switchAccount: account }) });
    const alice = await submit('fixture-alice');
    const aliceSetCookie = alice.headers.get('set-cookie');
    expect(aliceSetCookie).toContain('HttpOnly');
    expect(aliceSetCookie).toContain('SameSite=Lax');
    const aliceCookie = aliceSetCookie?.split(';', 1)[0];
    expect(await (await fetch(new URL('account', f.baseUrl), { headers: { cookie: aliceCookie! } })).text()).toBe('fixture-alice');
    expect(await (await fetch(new URL('account', f.baseUrl))).text()).toBe('not signed in');
    const bob = await submit('fixture-bob');
    const bobCookie = bob.headers.get('set-cookie')?.split(';', 1)[0];
    expect(await (await fetch(new URL('account', f.baseUrl), { headers: { cookie: bobCookie! } })).text()).toBe('fixture-bob');
    expect(await (await fetch(new URL('account', f.baseUrl), { headers: { cookie: aliceCookie! } })).text()).toBe('fixture-alice');
  } finally { await f.close(); }
});
