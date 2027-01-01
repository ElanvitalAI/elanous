import { expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { loadNexusAppHost } from './app-host.js';
import { createAppRequestMetrics } from './app-request-metrics.js';

test('an even number of response times uses the average of the two middle values', () => {
  const root = mkdtempSync(join(tmpdir(), 'app-median-'));
  try {
    const at = '2026-12-30T12:00:00.000Z';
    const rows = [1, 2, 8, 20].map(latencyMs => JSON.stringify({ slug: 'demo', at, hour: '2026-12-30T12:00Z', day: '2026-12-30', path: '/', status: 200, statusClass: '2xx', latencyMs, bytes: 0, visitorHash: null }));
    writeFileSync(join(root, 'requests.jsonl'), rows.join('\n') + '\n', { mode: 0o600 });
    expect(createAppRequestMetrics(root, { now: () => new Date(at) }).read('demo').medianResponseTimeMs).toBe(5);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('app host records real responses using the existing millisecond auth clock', async () => {
  const root = mkdtempSync(join(tmpdir(), 'app-metrics-clock-'));
  try {
    mkdirSync(join(root, 'apps', 'demo', 'out'), { recursive: true });
    writeFileSync(join(root, 'apps', 'demo', 'app.yaml'), 'apiVersion: elanous.app/v0\nslug: demo\ntitle: Demo\nfrontend:\n  kind: static-export\n  out: out\nroles:\n  public: { via: public-read }\n');
    writeFileSync(join(root, 'apps', 'demo', 'out', 'index.html'), 'hello');
    const host = loadNexusAppHost(join(root, 'apps'), undefined, {
      key: 'app-metrics-clock-test-key-at-least-32-bytes', now: () => 1798632000000,
    }).appHost;
    try {
      const res = await host.handle(new Request('http://demo.app.localhost/', { headers: { host: 'demo.app.localhost' } }));
      expect(res?.status).toBe(200);
      expect(await res?.text()).toBe('hello');
      expect(host.requestMetrics?.('demo')?.requests).toBe(1);
      expect(host.requestMetrics?.('demo')?.lastRequestAt).toBe('2026-12-30T12:00:00.000Z');
    } finally { host.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('app host records real responses without request secrets and exposes trusted metrics', async () => {
  const root = mkdtempSync(join(tmpdir(), 'app-metrics-'));
  try {
    mkdirSync(join(root, 'apps', 'demo', 'out'), { recursive: true });
    writeFileSync(join(root, 'apps', 'demo', 'app.yaml'), 'apiVersion: elanous.app/v0\nslug: demo\ntitle: Demo\nfrontend:\n  kind: static-export\n  out: out\nroles:\n  public: { via: public-read }\n');
    writeFileSync(join(root, 'apps', 'demo', 'out', 'index.html'), 'hello');
    const host = loadNexusAppHost(join(root, 'apps')).appHost;
    const res = await host.handle(new Request('http://demo.app.localhost/?token=supersecret', { headers: { host: 'demo.app.localhost', cookie: 'password=secret' } }));
    expect(res?.status).toBe(200);
    const metrics = host.requestMetrics('demo');
    expect(metrics?.requests).toBe(1);
    expect(metrics?.statuses['200']).toBe(1);
    expect(metrics?.lastRequestAt).toBeString();
    const files = readFileSync(join(root, 'app-request-metrics', 'requests.jsonl'), 'utf8');
    expect(files).not.toContain('supersecret');
    expect(files).not.toContain('password');
    host.close();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('app host metrics wrapper records an isolated missing route response', async () => {
  const root = mkdtempSync(join(tmpdir(), 'app-metrics-missing-route-'));
  try {
    mkdirSync(join(root, 'apps', 'demo', 'out'), { recursive: true });
    writeFileSync(join(root, 'apps', 'demo', 'app.yaml'), 'apiVersion: elanous.app/v0\nslug: demo\ntitle: Demo\nfrontend:\n  kind: static-export\n  out: out\nroles:\n  public: { via: public-read }\n');
    writeFileSync(join(root, 'apps', 'demo', 'out', 'index.html'), 'hello');
    const { appHost: host, issues } = loadNexusAppHost(join(root, 'apps'));
    try {
      expect(issues).toEqual([]);
      expect(host.slugs).toEqual(['demo']);
      const response = await host.handle(new Request('http://demo.app.localhost/missing', { headers: { host: 'demo.app.localhost' } }));
      expect(response?.status).toBe(404);
      expect(host.requestMetrics?.('demo')?.requests).toBe(1);
      expect(host.requestMetrics?.('demo')?.statuses['404']).toBe(1);
    } finally { host.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('streaming responses return and are counted before the body closes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'app-metrics-stream-'));
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  try {
    mkdirSync(join(root, 'apps', 'demo', 'out'), { recursive: true });
    writeFileSync(join(root, 'apps', 'demo', 'app.yaml'), 'apiVersion: elanous.app/v0\nslug: demo\ntitle: Demo\nfrontend:\n  kind: static-export\n  out: out\nroles:\n  public: { via: public-read }\n');
    writeFileSync(join(root, 'apps', 'demo', 'out', 'index.html'), 'hello');
    const host = loadNexusAppHost(join(root, 'apps')).appHost;
    try {
      const stream = new ReadableStream<Uint8Array>({ start(c) { controller = c; c.enqueue(new TextEncoder().encode('first')); } });
      const pending = host.handle(new Request('http://demo.app.localhost/', { headers: { host: 'demo.app.localhost' } }), '192.0.2.1', () => new Response(stream));
      // source: #63433 — the deadline detects waiting for an unfinished stream.
      // Wait only to distinguish a promptly returned response from a stalled one.
      const response = await Promise.race([pending, new Promise<undefined>(resolve => setTimeout(resolve, 250))]);
      expect(response?.status).toBe(200);
      expect(host.requestMetrics('demo')?.requests).toBe(1);
      expect(host.requestMetrics('demo')?.bytesSent).toBeNull();
      expect(new TextDecoder().decode((await response!.body!.getReader().read()).value)).toBe('first');
    } finally { controller?.close(); host.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('request metrics retain main host overrides and trusted transport identities', async () => {
  const root = mkdtempSync(join(tmpdir(), 'app-metrics-override-'));
  try {
    mkdirSync(join(root, 'apps', 'demo', 'out'), { recursive: true });
    writeFileSync(join(root, 'apps', 'demo', 'app.yaml'), 'apiVersion: elanous.app/v0\nslug: demo\ntitle: Demo\nfrontend:\n  kind: static-export\n  out: out\nroles:\n  public: { via: public-read }\n');
    writeFileSync(join(root, 'apps', 'demo', 'out', 'index.html'), 'hello');
    const host = loadNexusAppHost(join(root, 'apps')).appHost;
    try {
      const request = () => new Request('http://demo.app.localhost/', { headers: { host: 'demo.app.localhost', 'x-forwarded-for': 'spoofed' } });
      const first = await host.handle(request(), '192.0.2.1', () => new Response('maintenance', { status: 503 }));
      const second = await host.handle(request(), '192.0.2.2');
      expect(first?.status).toBe(503);
      expect(await first?.text()).toBe('maintenance');
      expect(second?.status).toBe(200);
      expect(host.requestMetrics?.('demo')?.requests).toBe(2);
      expect(host.requestMetrics?.('demo')?.statuses).toEqual({ '200': 1, '503': 1 });
      expect(Object.values(host.requestMetrics?.('demo')?.dailyDistinctVisitors ?? {})).toEqual([2]);
      expect(host.limitSnapshot?.('demo')).toBeDefined();
    } finally { host.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

const ask = () => new Request('http://demo.app.localhost/');

test('on Windows, where a folder has no owner bits, the count is written', () => {
  const root = mkdtempSync(join(tmpdir(), 'app-count-windows-')), folder = join(root, 'numbers');
  try {
    mkdirSync(folder); chmodSync(folder, 0o777);   // what node reports there for every folder
    expect(() => createAppRequestMetrics(folder, { platform: 'darwin' }).record('demo', ask(), new Response('a'), 0)).toThrow('untrusted metrics directory');
    const there = createAppRequestMetrics(folder, { platform: 'win32' });
    there.record('demo', ask(), new Response('a'), 0);
    expect(there.read('demo').requests).toBe(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an app opens although its visit cannot be counted', async () => {
  const root = mkdtempSync(join(tmpdir(), 'app-count-fails-'));
  try {
    mkdirSync(join(root, 'apps', 'demo', 'out'), { recursive: true });
    writeFileSync(join(root, 'apps', 'demo', 'app.yaml'), 'apiVersion: elanous.app/v0\nslug: demo\ntitle: Demo\nfrontend:\n  kind: static-export\n  out: out\nroles:\n  public: { via: public-read }\n');
    writeFileSync(join(root, 'apps', 'demo', 'out', 'index.html'), 'hello');
    writeFileSync(join(root, 'app-request-metrics'), 'a file stands where the folder belongs');
    const host = loadNexusAppHost(join(root, 'apps')).appHost;
    try {
      const res = await host.handle(new Request('http://demo.app.localhost/', { headers: { host: 'demo.app.localhost' } }));
      expect(res?.status).toBe(200);
      expect(await res?.text()).toBe('hello');
    } finally { host.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('what is past its days leaves the file at the first visit of a day, and nothing else does', () => {
  const root = mkdtempSync(join(tmpdir(), 'app-count-trim-'));
  try {
    chmodSync(root, 0o700);
    const row = (at: string) => JSON.stringify({ slug: 'demo', at, hour: at, day: at.slice(0, 10), path: '/', status: 200, statusClass: '2xx', latencyMs: 1, bytes: 0, visitorHash: null });
    writeFileSync(join(root, 'requests.jsonl'), [row('2026-12-01T00:00:00.000Z'), row('2026-12-30T00:00:00.000Z')].join('\n') + '\n', { mode: 0o600 });
    const count = createAppRequestMetrics(root, { now: () => new Date('2027-01-01T00:00:00.000Z') });
    count.record('demo', ask(), new Response('a'), 0);
    expect(readFileSync(join(root, 'requests.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line).at)).toEqual(['2026-12-30T00:00:00.000Z', '2027-01-01T00:00:00.000Z']);
    expect(readdirSync(root)).toEqual(['requests.jsonl']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
