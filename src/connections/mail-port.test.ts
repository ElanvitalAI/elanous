import { expect, test } from 'bun:test';
import { createGmailMailPort, linesOfPage, provenBy } from './mail-port.js';

const LIST = `/messages?maxResults=100&q=${encodeURIComponent('from:shop@example.test after:4')}`;

test('Gmail reads metadata first, pages, and reads only the requested plain body', async () => {
  const calls: string[] = [];
  const port = createGmailMailPort({ secret: async () => 'private-token', fetch: async (input, init) => {
    const url = String(input); calls.push(url);
    expect((init?.headers as Record<string, string>).authorization).toBe('Bearer private-token');
    if (url.endsWith(LIST)) return Response.json({ messages: [{ id: 'one' }], nextPageToken: 'next' });
    if (url.endsWith(`${LIST}&pageToken=next`)) return Response.json({ messages: [{ id: 'two' }] });
    if (url.includes('format=metadata')) return Response.json({ id: url.includes('/one?') ? 'one' : 'two', internalDate: '5000', payload: { headers: [{ name: 'From', value: 'Shop <shop@example.test>' }, { name: 'Subject', value: 'parcel' }, ...(url.includes('/one?') ? [{ name: 'Authentication-Results', value: 'mx.google.com; dkim=pass header.i=@example.test header.s=a header.b=x; spf=pass (google.com: ok) smtp.mailfrom=shop@example.test; dmarc=pass (p=REJECT sp=REJECT dis=NONE) header.from=example.test' }] : [])] } });
    return Response.json({ id: 'one', payload: { mimeType: 'multipart/alternative', parts: [{ mimeType: 'text/plain', body: { data: Buffer.from('date: today').toString('base64url') } }] } });
  } });
  expect(await port.from('account', 'shop@example.test', 4999)).toEqual([{ id: 'one', sender: 'shop@example.test', subject: 'parcel', at: 5000, proven: true }, { id: 'two', sender: 'shop@example.test', subject: 'parcel', at: 5000, proven: false }]);
  expect(calls.some((url) => url.includes('format=full'))).toBe(false);
  expect(await port.body('account', 'one')).toBe('date: today');
  expect(calls.filter((url) => url.includes('format=full')).length).toBe(1);
});

test('refresh credentials obtain and reuse an access token without exposing the refresh token to Gmail', async () => {
  const urls: string[] = [];
  const credentials = JSON.stringify({ type: 'gmail-oauth-refresh', client_id: 'client', client_secret: 'secret', refresh_token: 'refresh' });
  const port = createGmailMailPort({ secret: async () => credentials, fetch: async (input, init) => {
    urls.push(input);
    if (input === 'https://oauth2.googleapis.com/token') {
      expect(String(init?.body)).toContain('grant_type=refresh_token');
      return Response.json({ access_token: 'access', expires_in: 3600 });
    }
    expect((init?.headers as Record<string, string>).authorization).toBe('Bearer access');
    return Response.json({ messages: [] });
  } });
  expect(await port.from('account', 'shop@example.test', 4999)).toEqual([]);
  expect(await port.from('account', 'shop@example.test', 4999)).toEqual([]);
  expect(urls.filter((u) => u === 'https://oauth2.googleapis.com/token')).toHaveLength(1);
});

test('missing credentials, HTTP errors and malformed pages fail closed', async () => {
  const missing = createGmailMailPort({ secret: async () => undefined, fetch: async () => { throw Error('must not fetch'); } });
  await expect(missing.from('account', 'a@example.test', 0)).rejects.toThrow('mailbox unavailable');
  const bad = createGmailMailPort({ secret: async () => 'token', fetch: async () => new Response('secret details', { status: 401 }) });
  await expect(bad.from('account', 'a@example.test', 0)).rejects.toThrow('mailbox unavailable');
  const malformed = createGmailMailPort({ secret: async () => 'token', fetch: async () => Response.json({ messages: 'wrong' }) });
  await expect(malformed.from('account', 'a@example.test', 0)).rejects.toThrow('mailbox unavailable');
  await expect(malformed.body('account', '../x')).rejects.toThrow('mailbox unavailable');
});

test('a mail that is only a page is read as the lines a person sees; a mail that is gone is null', async () => {
  expect(linesOfPage('<head><title>x</title></head><style>a{}</style><p>Hi&nbsp;you</p>\r\n<table><tr><td>date:</td><td><b>today</b> &amp; &#8361;5</td></tr></table>')).toBe('Hi you\ndate: today & ₩5');
  const port = createGmailMailPort({ secret: async () => 'token', fetch: async (input) => input.includes('/gone?') ? new Response(null, { status: 404 })
    : Response.json({ id: 'page', payload: { mimeType: 'multipart/alternative', parts: [{ mimeType: 'text/plain', body: { data: '' } }, { mimeType: 'text/html', body: { data: Buffer.from('<div>date: today</div>').toString('base64url') } }] } }) });
  expect([await port.body('account', 'page'), await port.body('account', 'gone')]).toEqual(['date: today', null]);
});

test('only Google’s own words about the sender’s very domain prove a mail', () => {
  const of = (result: string) => provenBy(result, 'shop@example.test');
  expect([
    "mx.google.com; dmarc=pass (p=NONE) header.from=example.test", "mx.google.com;\r\n       dkim=pass header.i=@example.test header.s=a; spf=none", "mx.google.com; dkim=fail header.i=@other.test; dkim=pass header.d=EXAMPLE.test",
  ].map(of)).toEqual([true, true, true]);
  expect([
    '', 'mail.other.test; dmarc=pass header.from=example.test', 'mx.google.com; spf=pass smtp.mailfrom=shop@example.test', 'mx.google.com; dkim=pass header.i=@other.test; dmarc=fail header.from=example.test',
    'mx.google.com; dkim=pass header.i=@example.test.other.test', 'mx.google.com; dmarc=pass header.from=other.test', 'mx.google.com; dkim=pass header.i=@example.test; dmarc=fail header.from=example.test',
    'mx.google.com; spf=fail (no; dmarc=pass header.from=example.test) smtp.mailfrom=x', 'mx.google.com; spf=fail smtp.mailfrom="x; dmarc=pass header.from=example.test"', 'mx.google.com; spf=fail smtp.mailfrom="x; dmarc=pass header.from=example.test',
  ].map(of)).toEqual(Array(10).fill(false));
});
