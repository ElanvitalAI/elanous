// ELN-INPUT-API §3 — the els forwarder: the request shape, one JSON line to the pane's own input socket (a fake eln on a real
// unix socket here), the peer check, the «@path» fallback for an eln without the API. Literals only (rule 11).
import { afterEach, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { elnInputMessage, elnInputSocketPath, forwardElnInput, type ElnInputPorts } from './eln-input.js';

const SOCKET_SAFE_TMP = tmpdir().length > 40 ? '/tmp' : tmpdir();
const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => { for (const fn of cleanups.splice(0).reverse()) await fn(); });
const dir = (): string => { const d = mkdtempSync(join(SOCKET_SAFE_TMP, 'elnin-')); cleanups.push(() => rmSync(d, { recursive: true, force: true })); return d; };

/** A fake eln input socket: records each request line, answers what `reply` says. */
async function fakeEln(elsDir: string, pane: string, reply: (request: Record<string, unknown>) => Record<string, unknown>): Promise<{ received: Array<Record<string, unknown>> }> {
  const received: Array<Record<string, unknown>> = [];
  const path = elnInputSocketPath(elsDir, pane);
  mkdirSync(join(elsDir, 'eln-input'), { recursive: true, mode: 0o700 });
  const server: Server = createServer((socket) => {
    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      const at = buffer.indexOf('\n');
      if (at < 0) return;
      const request = JSON.parse(buffer.slice(0, at)) as Record<string, unknown>;
      received.push(request);
      socket.end(`${JSON.stringify(reply(request))}\n`);
    });
  });
  await new Promise<void>((resolve) => server.listen(path, resolve));
  chmodSync(path, 0o600);
  cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return { received };
}

function ports(elsDir: string, opts: { peerOk?: boolean } = {}): ElnInputPorts & { pasted: Array<[string, string, string]> } {
  const pasted: Array<[string, string, string]> = [];
  return {
    elsDir, pasted,
    peerPid: () => 4242,
    verifyPeer: async (_pane, pid) => pid === 4242 && opts.peerOk !== false,
    pasteAttach: async (pane, path, source) => { pasted.push([pane, path, source]); return { ok: true }; },
  };
}

test('the request shape: attach (absolute paths) · paste (1 MiB cap) · draft (get · set · append) · state; anything else refused', () => {
  expect(elnInputMessage({ action: 'attach', paths: ['/a.md', '/b.png', '/c'], source: 'files' }, 'in-1')).toEqual({ v: 1, id: 'in-1', op: 'attach', paths: ['/a.md', '/b.png', '/c'], source: 'files' });
  expect(elnInputMessage({ action: 'attach', paths: ['rel.md'] }, 'in-2')).toEqual({ ok: false, code: 'bad-request', message: 'eln input attach: absolute paths only' });
  expect(elnInputMessage({ action: 'paste', text: 'make: *** [test] Error 1', asFile: true, source: 'cli' }, 'in-3')).toEqual({ v: 1, id: 'in-3', op: 'paste', text: 'make: *** [test] Error 1', asFile: true, source: 'cli' });
  expect(elnInputMessage({ action: 'paste', text: 'x'.repeat(1_048_577) }, 'in-4')).toEqual({ ok: false, code: 'too-large', message: 'eln input paste: more than 1048576 bytes — write a file and attach it' });   // 출처: graphs/policies/eln-input.yaml text_max_bytes
  expect(elnInputMessage({ action: 'draft', draft: 'append', text: ' and the log' }, 'in-5')).toEqual({ v: 1, id: 'in-5', op: 'draft', action: 'append', text: ' and the log', source: 'els' });
  expect(elnInputMessage({ action: 'draft' }, 'in-6')).toEqual({ v: 1, id: 'in-6', op: 'draft', action: 'get', source: 'els' });
  expect(elnInputMessage({ action: 'state', source: 'Bad Source!' }, 'in-7')).toEqual({ v: 1, id: 'in-7', op: 'state', source: 'els' });
  expect(elnInputMessage({ action: 'type' as never }, 'in-8')).toEqual({ ok: false, code: 'bad-request', message: 'eln input: action must be attach · paste · draft · submit · state' });
});

test('three files in ONE line to the pane\'s own socket; the eln\'s answer (applied · ids) comes back as is', async () => {
  const els = dir();
  const eln = await fakeEln(els, 'pA', (request) => ({ ok: true, id: request.id, applied: true, attachmentIds: ['a1', 'a2', 'a3'] }));
  const got = await forwardElnInput(ports(els), 'pA', { op: 'eln-input', action: 'attach', paths: ['/w/a.md', '/w/b.png', '/w/logs'], source: 'files' });
  expect(eln.received).toHaveLength(1);
  expect(eln.received[0]).toMatchObject({ v: 1, op: 'attach', paths: ['/w/a.md', '/w/b.png', '/w/logs'], source: 'files' });
  expect(got).toMatchObject({ ok: true, applied: true, attachmentIds: ['a1', 'a2', 'a3'] });
  expect(String(got.id)).toBe(String(eln.received[0]!.id));
});

test('the person is typing: the eln queues it and says so', async () => {
  const els = dir();
  await fakeEln(els, 'pA', (request) => ({ ok: true, id: request.id, queued: true, position: 1, reason: 'person-typing' }));
  expect(await forwardElnInput(ports(els), 'pA', { op: 'eln-input', action: 'paste', text: 'tail of the log', source: 'side-shell' })).toMatchObject({ ok: true, queued: true, position: 1, reason: 'person-typing' });
});

test('a socket served by another process than the tab: refused, nothing sent', async () => {
  const els = dir();
  const eln = await fakeEln(els, 'pA', (request) => ({ ok: true, id: request.id, applied: true }));
  expect(await forwardElnInput(ports(els, { peerOk: false }), 'pA', { op: 'eln-input', action: 'state' })).toEqual({ ok: false, code: 'peer-mismatch', message: 'the process on the eln input socket is not that tab' });
  expect(eln.received).toEqual([]);
});

test('no input API (an older eln): attach falls back to «@path» per file; any other action says so', async () => {
  const els = dir();
  const p = ports(els);
  expect(await forwardElnInput(p, 'pA', { op: 'eln-input', action: 'attach', paths: ['/w/a.md', '/w/b.md'], source: 'side-shell' })).toMatchObject({ ok: true, applied: true, fallback: 'paste', attached: 2 });
  expect(p.pasted).toEqual([['pA', '/w/a.md', 'side-shell'], ['pA', '/w/b.md', 'side-shell']]);
  expect(await forwardElnInput(p, 'pA', { op: 'eln-input', action: 'draft', draft: 'get' })).toEqual({ ok: false, code: 'no-input-api', message: 'this tab has no eln input API (no socket)' });
});

test('a plain file where the socket should be: refused, never read', async () => {
  const els = dir();
  mkdirSync(join(els, 'eln-input'), { recursive: true });
  writeFileSync(elnInputSocketPath(els, 'pA'), 'not a socket', { mode: 0o600 });
  expect(await forwardElnInput(ports(els), 'pA', { op: 'eln-input', action: 'state' })).toEqual({ ok: false, code: 'denied', message: 'the eln input socket is not this user\'s private socket' });
});
