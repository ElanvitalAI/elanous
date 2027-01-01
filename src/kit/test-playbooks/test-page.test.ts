import { afterEach, expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { startTestPage } from './test-page.js';

const closes: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of closes.splice(0)) await close(); });

test('page controls stay disabled until the fixture is available and stay disabled on failure', async () => {
  const server = await startTestPage(); closes.push(server.close);
  const html = await (await fetch(server.url)).text();
  let finish!: (response: Response) => void;
  const pending = new Promise<Response>(resolve => { finish = resolve; });
  const dom = new JSDOM(html, { url: server.url, runScripts: 'dangerously', beforeParse(window) { window.fetch = (() => pending) as typeof window.fetch; } });
  const prepare = dom.window.document.querySelector('#prepare') as HTMLButtonElement;
  const compare = dom.window.document.querySelector('#compare') as HTMLButtonElement;
  expect(prepare.disabled).toBe(true);
  expect(compare.disabled).toBe(true);
  finish(new Response(null, { status: 503 }));
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(dom.window.document.querySelector('#result')?.textContent).toBe('unavailable');
  expect(prepare.disabled).toBe(true);
  expect(compare.disabled).toBe(true);
  dom.window.close();
});

test('disposable servers keep independent fixtures and stop serving on close', async () => {
  const [first, second] = await Promise.all([startTestPage(), startTestPage()]);
  closes.push(second.close);
  try {
    const firstFixture = await (await fetch(new URL('/fixture', first.url))).json() as { username: string; password: string };
    const secondFixture = await (await fetch(new URL('/fixture', second.url))).json() as typeof firstFixture;
    expect(firstFixture.username).not.toBe(secondFixture.username);
    expect(firstFixture.password).not.toBe(secondFixture.password);
  } finally {
    await first.close();
  }
  await expect(fetch(first.url)).rejects.toThrow();
  expect((await fetch(second.url)).status).toBe(200);
});

test('fixture request failures are visible and leave controls disabled', async () => {
  const server = await startTestPage(); closes.push(server.close);
  const html = await (await fetch(server.url)).text();
  const responses = [() => Promise.reject(new Error('offline')), () => Promise.resolve(new Response('broken json')), () => Promise.resolve(new Response('', { status: 503 }))];
  for (const response of responses) {
    const dom = new JSDOM(html, { url: server.url, runScripts: 'dangerously', beforeParse(window) { window.fetch = response as typeof window.fetch; } });
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(dom.window.document.querySelector('#result')?.textContent).toBe('unavailable');
    expect((dom.window.document.querySelector('#prepare') as HTMLButtonElement).disabled).toBe(true);
    expect((dom.window.document.querySelector('#compare') as HTMLButtonElement).disabled).toBe(true);
    dom.window.close();
  }
});

test('malformed fixture responses leave both controls disabled', async () => {
  const server = await startTestPage(); closes.push(server.close);
  const html = await (await fetch(server.url)).text();
  for (const payload of [null, {}, { username: '', password: '' }, { username: 'a'.repeat(48), password: null }, { username: 'z'.repeat(48), password: 'a'.repeat(48) }]) {
    const dom = new JSDOM(html, { url: server.url, runScripts: 'dangerously', beforeParse(window) { window.fetch = (() => Promise.resolve(Response.json(payload))) as typeof window.fetch; } });
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(dom.window.document.querySelector('#result')?.textContent).toBe('unavailable');
    expect((dom.window.document.querySelector('#prepare') as HTMLButtonElement).disabled).toBe(true);
    expect((dom.window.document.querySelector('#compare') as HTMLButtonElement).disabled).toBe(true);
    dom.window.close();
  }
});

test('the fictional page keeps values fresh and compares after a reload without placing them in HTML', async () => {
  const first = await startTestPage(); closes.push(first.close);
  const second = await startTestPage(); closes.push(second.close);
  const fixture = await (await fetch(new URL('/fixture', first.url))).json() as { username: string; password: string };
  const other = await (await fetch(new URL('/fixture', second.url))).json() as typeof fixture;
  expect(fixture.username !== other.username && fixture.password !== other.password).toBe(true);
  const response = await fetch(first.url);
  expect(response.headers.get('cache-control')).toBe('no-store');
  const html = await response.text();
  expect(!html.includes(fixture.username) && !html.includes(fixture.password)).toBe(true);
  const open = async () => {
    const dom = new JSDOM(html, { url: first.url, runScripts: 'dangerously', beforeParse(window) { window.fetch = (() => fetch(new URL('/fixture', first.url))) as typeof window.fetch; } });
    await new Promise(resolve => setTimeout(resolve, 30));
    return dom;
  };
  const page = await open();
  const doc = page.window.document;
  (doc.querySelector('#prepare') as HTMLButtonElement).click();
  (doc.querySelector('#compare') as HTMLButtonElement).click();
  expect(doc.querySelector('#result')?.textContent).toBe('different');
  (doc.querySelector('#signin') as HTMLFormElement).dispatchEvent(new page.window.Event('submit', { bubbles: true, cancelable: true }));
  expect(doc.querySelector('#result')?.textContent).toBe('signed in');
  expect(doc.querySelector('#signin')).toBeNull();
  page.window.close();
  const reloaded = await open();
  const next = reloaded.window.document;
  const account = next.querySelector('input[name=username]') as HTMLInputElement;
  const password = next.querySelector('input[name=password]') as HTMLInputElement;
  (next.querySelector('#compare') as HTMLButtonElement).click();
  expect(next.querySelector('#result')?.textContent).toBe('different');
  account.value = fixture.username; password.value = fixture.password;
  (next.querySelector('#compare') as HTMLButtonElement).click();
  expect(next.querySelector('#result')?.textContent).toBe('same as before');
  reloaded.window.close();
  expect((await fetch(first.url, { method: 'POST' })).status).toBe(405);
  expect((await fetch(new URL('/missing', first.url))).status).toBe(404);
});
