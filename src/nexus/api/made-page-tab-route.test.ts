import { expect, test } from 'bun:test';
import { handleMadePages, madePageAt } from './made-page-tab-route.js';

const page = (words: string): string => `<!doctype html><html><head><title>x</title></head><body>${words}</body></html>`;
const hand = async (body: unknown, owner = true): Promise<{ status: number; path?: string }> => {
  const res = await handleMadePages(new Request('http://app/v1/made-pages', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) }), () => owner);
  return { status: res.status, ...await res.json() as { path?: string } };
};
const words = async (path: string): Promise<string> => await madePageAt('GET', path)!.text();

test('the owner hands over a page and gets an address nobody can guess; pressing again keeps it and shows the page as it is now', async () => {
  const first = await hand({ html: page('one') });
  expect(first.path).toMatch(/^\/made\/[0-9a-f]{32}$/);
  expect(await words(first.path!)).toContain('one');
  const again = await hand({ html: page('two'), at: first.path });
  expect(again.path).toBe(first.path!);
  expect(await words(first.path!)).toContain('two');
  expect((await hand({ html: page('one') })).path).not.toBe(first.path!);
  // an address the app never gave is not taken
  const made = `/made/${'a'.repeat(32)}`;
  expect((await hand({ html: page('x'), at: made })).path).not.toBe(made);
  expect(madePageAt('GET', made)!.status).toBe(404);
});

test('only the owner hands one over, only a whole page is taken, and only reading is answered', async () => {
  expect((await hand({ html: page('x') }, false)).status).toBe(401);
  for (const bad of [{ html: '<p>half' }, {}, 'not json', 'null']) expect((await hand(bad)).status).toBe(400);
  const { path } = await hand({ html: page('x') });
  expect(madePageAt('POST', path!)!.status).toBe(405);
  for (const other of ['/made/', '/made/../v1/works', `${path}/x`, '/made/ABC']) expect(madePageAt('GET', other)).toBeNull();
});

test('the page has no origin and nothing leaves it', async () => {
  const { path } = await hand({ html: page('x') });
  const policy = madePageAt('GET', path!)!.headers.get('content-security-policy')!;
  expect(policy).toStartWith('sandbox allow-scripts allow-forms;');
  expect(policy).not.toContain('allow-same-origin');
  for (const closed of ["default-src 'none'", "connect-src 'none'", "form-action 'none'", "frame-ancestors 'none'"]) expect(policy).toContain(closed);
});

test('old pages are let go: the app does not grow with every press', async () => {
  const first = (await hand({ html: page('old') })).path!;
  for (let i = 0; i < 12; i += 1) await hand({ html: page(String(i)) });
  expect(madePageAt('GET', first)!.status).toBe(404);
});
