import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';

const PAGE = `<!doctype html>
<html lang="en"><meta charset="utf-8"><title>Fictional sign-in</title>
<style>input[name="username"] { -webkit-text-security: disc; }</style>
<form id="signin" method="post">
<label>Account <input name="username" autocomplete="username"></label>
<label>Passphrase <input name="password" type="password" autocomplete="current-password"></label>
<button type="submit">Sign in</button></form>
<button id="prepare" type="button" disabled>Prepare fictional sign-in</button>
<button id="compare" type="button" disabled>Compare</button><p id="result" role="status"></p>
<script>
(async () => {
  const result = document.querySelector('#result');
  let expected;
  try {
    const response = await fetch('/fixture', { cache: 'no-store' });
    if (!response.ok) throw new Error('fixture unavailable');
    expected = await response.json();
  } catch {
    result.textContent = 'unavailable';
    return;
  }
  if (!expected || typeof expected.username !== 'string' || !/^[0-9a-f]{48}$/.test(expected.username) || typeof expected.password !== 'string' || !/^[0-9a-f]{48}$/.test(expected.password)) { result.textContent = 'unavailable'; return; }
  const form = document.querySelector('#signin');
  const username = form.elements.namedItem('username');
  const password = form.elements.namedItem('password');
  let prepared = false;
  document.querySelector('#prepare').addEventListener('click', () => {
    prepared = true;
    username.value = expected.username;
    password.value = expected.password;
    username.dispatchEvent(new Event('input', { bubbles: true }));
    password.dispatchEvent(new Event('input', { bubbles: true }));
  });
  form.addEventListener('submit', event => { event.preventDefault(); form.remove(); result.textContent = 'signed in'; });
  document.querySelector('#compare').addEventListener('click', () => {
    result.textContent = !prepared && username.value === expected.username && password.value === expected.password ? 'same as before' : 'different';
  });
  document.querySelector('#prepare').disabled = false;
  document.querySelector('#compare').disabled = false;
})().catch(() => { document.querySelector('#result').textContent = 'unavailable'; });
</script></html>`;

/** An ephemeral loopback-only page: the fictional values never enter a file. */
export async function startTestPage(): Promise<{ url: string; close(): Promise<void> }> {
  const fixture = { username: randomBytes(24).toString('hex'), password: randomBytes(24).toString('hex') };
  const server = createServer((request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    // The fixture is confidential even though it is fictional: do not let a
    // framed page or an accidental external resource carry it out of the run.
    response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'");
    response.setHeader('Referrer-Policy', 'no-referrer');
    if (request.method !== 'GET') { response.writeHead(405); response.end(); return; }
    if (request.url === '/') { response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); response.end(PAGE); return; }
    if (request.url === '/fixture') { response.writeHead(200, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(fixture)); return; }
    response.writeHead(404); response.end();
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve(); });
  });
  const address = server.address();
  if (!address || typeof address === 'string') { server.close(); throw new Error('test page has no loopback address'); }
  return { url: `http://127.0.0.1:${address.port}/`, close: () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())) };
}
