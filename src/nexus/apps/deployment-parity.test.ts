import { expect, test } from 'bun:test';
import {
  buildDeploymentParityTable,
  observeDeploymentParity,
  relayParityProbes,
  verifySameRelayLineage,
  type ParityDeclarations,
  type ParityObservations,
} from './deployment-parity.js';

const identity = {
  runId: 'run-1',
  deploymentId: 'dep-1',
  docDigest: 'sha256:doc-111',
  artifactDigest: 'sha256:abc',
  publicUrl: 'https://demo-app--handle.elanous.app',
};

function tableOf(declared: Partial<ParityDeclarations>, observed: Partial<ParityObservations>) {
  return buildDeploymentParityTable(
    identity,
    { container: null, port: null, dbSchema: null, endpoint: null, ...declared },
    { containerPid: null, listeningPort: null, dbSchema: null, endpointStatus: null, ...observed },
  );
}

test('DOC-DEPLOY-PARITY: declared==observed across all four dimensions -> mismatch=0 unmeasured_required=0', () => {
  const t = tableOf(
    { container: 'bun-sandbox:pid=42', port: 8123, dbSchema: 'CREATE TABLE t(id INTEGER PRIMARY KEY)', endpoint: 'HTTP 200' },
    { containerPid: 42, listeningPort: 8123, dbSchema: 'CREATE TABLE t(id INTEGER PRIMARY KEY)', endpointStatus: 200 },
  );
  expect(t.rows.map((r) => `${r.dimension}:${r.status}`).sort()).toEqual([
    'container:match',
    'db-schema:match',
    'endpoint:match',
    'port:match',
  ]);
  expect(t.mismatch).toBe(0);
  expect(t.unmeasuredRequired).toBe(0);
  expect(t.pass).toBe(true);
  for (const r of t.rows) {
    expect(r.declaredSource).toBe('seal-or-doc');
    expect(['live-runtime', 'relay-probe']).toContain(r.observedSource);
  }
});

test('DOC-DEPLOY-PARITY: declared port != observed port -> mismatch', () => {
  const t = tableOf({ port: 8123 }, { listeningPort: 9999 });
  expect(t.rows.find((r) => r.dimension === 'port')?.status).toBe('mismatch');
  expect(t.mismatch).toBe(1);
  expect(t.unmeasuredRequired).toBe(0);
  expect(t.pass).toBe(false);
});

test('DOC-DEPLOY-PARITY: declared but unobserved (probe failed) -> unmeasured_required, not match', () => {
  const t = tableOf({ port: 8123, dbSchema: 'CREATE TABLE t(id INTEGER)' }, {});
  expect(t.rows.find((r) => r.dimension === 'port')?.status).toBe('unmeasured_required');
  expect(t.rows.find((r) => r.dimension === 'db-schema')?.status).toBe('unmeasured_required');
  expect(t.unmeasuredRequired).toBe(2);
  expect(t.mismatch).toBe(0);
  expect(t.pass).toBe(false);
});

test('DOC-DEPLOY-PARITY: no declarations at all -> all observed-only, mismatch=0 unmeasured_required=0', () => {
  const t = tableOf({}, { containerPid: 7, listeningPort: 3000, dbSchema: 'empty', endpointStatus: 200 });
  expect(t.rows.every((r) => r.status === 'observed-only')).toBe(true);
  expect(t.rows.every((r) => r.declaredSource === 'none')).toBe(true);
  expect(t.unmeasuredRequired).toBe(0);
  expect(t.mismatch).toBe(0);
  expect(t.pass).toBe(true);
});

test('DOC-DEPLOY-PARITY: probes never copy declared into observed — throwing probes yield unmeasured_required', async () => {
  const t = await observeDeploymentParity(
    identity,
    { port: 8123, endpoint: 'HTTP 200' },
    { containerPid: 42, listeningPort: 8123 },
    {
      fetchEndpoint: async () => { throw new Error('relay unreachable'); },
      fetchDbSchema: async () => null,
    },
  );
  const ep = t.rows.find((r) => r.dimension === 'endpoint');
  expect(ep?.status).toBe('unmeasured_required');
  expect(ep?.observed).toBeNull();
  expect(t.rows.find((r) => r.dimension === 'port')?.status).toBe('match');
});

test('DOC-DEPLOY-PARITY (#37983 mustFix): slow probe fetch hits AbortSignal.timeout -> null (unmeasured), never hangs', async () => {
  using slowServer = Bun.serve({
    port: 0,
    fetch: () => new Promise<Response>(() => { /* never resolves */ }),
  });
  const probes = relayParityProbes(50);
  const started = Date.now();
  const endpoint = await probes.fetchEndpoint(`http://localhost:${slowServer.port}/`);
  const schema = await probes.fetchDbSchema(`http://localhost:${slowServer.port}/`);
  const elapsed = Date.now() - started;
  expect(endpoint).toBeNull();
  expect(schema).toBeNull();
  // 출처: #37983 — 두 프로브 모두 마감(50ms x 2) 안에 null 강등됨을 검증
  expect(elapsed).toBeLessThan(5_000);
});

test('DOC-DEPLOY-PARITY (#37983 mustFix): fast probes observe live HTTP status and DB schema normally', async () => {
  using okServer = Bun.serve({
    port: 0,
    fetch: (req) => req.url.endsWith('/api/schema')
      ? new Response('CREATE TABLE t(id INTEGER PRIMARY KEY)')
      : new Response('ok'),
  });
  const probes = relayParityProbes(5_000);
  const endpoint = await probes.fetchEndpoint(`http://localhost:${okServer.port}/`);
  const schema = await probes.fetchDbSchema(`http://localhost:${okServer.port}/`);
  expect(endpoint).toBe(200);
  expect(schema).toBe('CREATE TABLE t(id INTEGER PRIMARY KEY)');
});

test('DOC-DEPLOY-PARITY: verifySameRelayLineage enforces identical run/doc/artifact/relay URL and zero mismatch/unmeasured', () => {
  const clean = tableOf(
    { container: 'bun-sandbox:pid=42', port: 8123, dbSchema: 'CREATE TABLE t(id INT)', endpoint: 'HTTP 200' },
    { containerPid: 42, listeningPort: 8123, dbSchema: 'CREATE TABLE t(id INT)', endpointStatus: 200 },
  );
  expect(verifySameRelayLineage(clean, identity)).toEqual({ ok: true, reasons: [] });

  const localhostCast = verifySameRelayLineage(clean, { ...identity, publicUrl: 'http://127.0.0.1:8123/' });
  expect(localhostCast.ok).toBe(false);
  expect(localhostCast.reasons).toContain('RELAY_URL_MISMATCH');

  const wrongDoc = verifySameRelayLineage(clean, { ...identity, docDigest: 'sha256:other-doc' });
  expect(wrongDoc.ok).toBe(false);
  expect(wrongDoc.reasons).toContain('DOC_DIGEST_MISMATCH');

  const withMismatch = tableOf({ port: 8123 }, { listeningPort: 9999 });
  const badParity = verifySameRelayLineage(withMismatch, identity);
  expect(badParity.ok).toBe(false);
  expect(badParity.reasons).toContain('PARITY_MISMATCH:1');
});
