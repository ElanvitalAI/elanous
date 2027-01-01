import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import policyYaml from '../../../../graphs/policies/compute-grant.yaml';
import { GrantFiles } from '../../../kit/compute-grant/files.js';
import { parseGrantPolicy } from '../../../kit/compute-grant/policy.js';
import { meshyAdapter, runpodServerlessAdapter } from '../../../kit/compute-grant/providers.js';
import { withPeer } from '../../../kit/compute-grant/relay-peer.js';
import { makeGrantRelay, type GrantAuditRow } from '../../../kit/compute-grant/relay.js';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import type { SimWorldScenario } from '../types.js';

export type Conversion = 'complete' | 'failed' | 'timeout' | 'canceled' | 'bad-gzip' | 'not-glb' | 'unconfigured' | 'oversized' | 'other-job' | 'other-job-at-limit' | 'worker-key';
const origin = 'http://relay.test';
const providerKey = 'synthetic-instructor-credential';
const job = 'image-to-3d';
const endpoints = '/v2/fixture-endpoint';
const glb = Buffer.from('676c54460200000018000000040000004a534f4e7b7d2020', 'hex');
const photo = join(import.meta.dir, '../../../../apps/desktop/src/booth-studio/fixtures/golden-v1/01-reception-counter.jpg');

export async function convertPhoto(mode: Conversion, maxPhoto = false, grantProvider?: 'runpod' | 'meshy') {
  const root = mkdtempSync(join(tmpdir(), 'grant-runpod-'));
  let clock = Date.parse('2027-01-04T01:00:00Z');
  const now = () => clock;
  const store = new GrantStore(join(root, 'grants.db'), () => new Date(now()));
  const policy = parseGrantPolicy(policyYaml);
  const isMeshy = mode === 'other-job' || mode === 'other-job-at-limit';
  const abort = new AbortController();
  const audit: GrantAuditRow[] = [];
  const calls: string[] = [];
  let seat: { seat: string; token: string };
  let held = 0;
  let polls = 0;
  let secretReads = 0;
  let inputMatches = false;
  let providerAuthenticated = true;
  const bytes = maxPhoto || mode === 'oversized'
    ? Buffer.alloc(mode === 'oversized' ? 4_194_305 : 4_194_304, 0x61)
    : grantProvider === 'meshy' ? Buffer.from('fixture-photo') : Buffer.from(await Bun.file(photo).arrayBuffer());
  const encoded = bytes.toString('base64');
  const adapter = runpodServerlessAdapter({
    host: mode === 'unconfigured' ? undefined : { endpoint: 'fixture-endpoint', usdPerHour: 0.72 },
    now,
    sleep: async ms => { clock += mode === 'timeout' ? 600_000 : ms; },
    fetch: async (url, init) => {
      const path = new URL(url).pathname;
      calls.push(`${init.method} ${path}`);
      providerAuthenticated &&= new Headers(init.headers).get('authorization') === `Bearer ${providerKey}`;
      if (path === endpoints + '/run') {
        held = store.committed(grant.id, seat.seat);
        const { input, policy: bounds } = JSON.parse(String(init.body));
        inputMatches = input.image_b64 === encoded && input.model === (maxPhoto ? 'triposr' : 'trellis2') &&
          input.texture_size === 1024 && input.decimation === 100000 &&
          Object.keys(input).length === 4 && bounds.ttl === 1_800_000 && bounds.executionTimeout === 600_000;
        return Response.json({ id: 'fixture-job', status: 'IN_QUEUE' });
      }
      if (path === endpoints + '/cancel/fixture-job') return Response.json({ status: 'CANCELLED' });
      if (path !== endpoints + '/status/fixture-job') return new Response(null, { status: 404 });
      if (mode === 'failed') return Response.json({ status: 'FAILED', error: providerKey });
      if (mode === 'canceled' && polls === 0) {
        abort.abort();
        // Hold the fake status request open until the relay observes the disconnect.
        await new Promise<void>((resolve, reject) => {
          const id = setTimeout(resolve, 500);
          const stopped = () => { clearTimeout(id); reject(new Error('upstream request aborted')); };
          if (init.signal?.aborted) stopped();
          else init.signal?.addEventListener('abort', stopped, { once: true });
        });
      }
      if (++polls === 1) return Response.json({ status: 'IN_PROGRESS' });
      const result = mode === 'not-glb' ? Buffer.from('not a GLB')
        : mode === 'worker-key' ? Buffer.concat([glb, Buffer.from(providerKey)]) : glb;
      const zipped = mode === 'bad-gzip' ? Buffer.from('broken gzip') : gzipSync(result);
      return Response.json({ status: 'COMPLETED', executionTime: 150_500, output: { glb_gz_b64: zipped.toString('base64'), format: providerKey } });
    },
  });
  const files = new GrantFiles(store.db, root, () => policy.files);
  const relay = makeGrantRelay({
    store, files, now, policy: () => policy,
    adapters: {
      'runpod-serverless': adapter,
      meshy: meshyAdapter({ fetch: async () => {
        calls.push('POST Meshy');
        return new Response(null, { status: 400 });
      } }),
    },
    peer: () => 'fixture-peer',
    keyFor: async () => { secretReads++; return providerKey; },
    record: row => audit.push(row),
  });
  const grant = store.createGrant({
    label: 'NURION', provider: grantProvider ?? (isMeshy ? 'meshy' : 'runpod-serverless'), secretRef: 'fixture-key-reference',
    budgetMicros: 2_000_000, perSeatMicros: 1_000_000,
    expiresAt: '2027-01-04T14:59:59.000Z', allow: [isMeshy ? 'text-to-3d' : job], runsPerHour: 20, concurrent: 1,
  });
  try {
    const { code } = store.share(grant.id, 2, null);
    const redeem = await relay.handle(new Request(origin + '/v1/grant/redeem', {
      method: 'POST', body: JSON.stringify({ code, install: 'install-fixture-0001', name: 'NURION' }),
    }));
    if (!redeem.ok) throw new Error(`Could not redeem simulation seat: HTTP ${redeem.status}`);
    seat = await redeem.json() as { seat: string; token: string };
    const headers = { authorization: `Bearer ${seat.token}` };
    const meshyEnvelopeBytes = JSON.stringify({ job: 'text-to-3d', input: { prompt: 'a chair', padding: '' } }).length;
    const paddingBytes = 65536 - meshyEnvelopeBytes + (mode === 'other-job' ? 1 : 0);
    const post = {
      job: isMeshy ? 'text-to-3d' : job,
      input: isMeshy ? { prompt: 'a chair', padding: 'a'.repeat(paddingBytes) }
        : { image_b64: encoded, ...(maxPhoto ? { model: 'preview' } : {}), upload_url: 'ignored' },
    };
    const init = { method: 'POST', headers, body: JSON.stringify(post), signal: abort.signal };
    let response: Response;
    if (mode === 'canceled') {
      const { promise, resolve, reject } = Promise.withResolvers<Response>();
      const server = Bun.serve({
        hostname: '127.0.0.1', port: 0,
        async fetch(req, srv) {
          try {
            const reply = await relay.handle(withPeer(req, srv.requestIP(req)?.address, []), () => srv.timeout(req, 0));
            resolve(reply.clone());
            return reply;
          } catch (error) {
            reject(error);
            return new Response(null, { status: 500 });
          }
        },
      });
      try {
        await fetch(new URL('/v1/grant/run', server.url), init).catch(error => {
          if (!abort.signal.aborted) throw error;
        });
        response = await promise;
      } finally {
        await server.stop(true);
      }
    } else {
      response = await relay.handle(new Request(origin + '/v1/grant/run', init));
    }
    const output = await response.json() as { output?: { modelUrl?: string; fileUrl?: string }; error?: { code: string }; seconds?: number };
    const ledger = store.db.query<{ kind: string; delta_micros: number }, []>(
      'SELECT kind, delta_micros FROM compute_grant_ledger ORDER BY rowid',
    ).all();
    const fileRows = store.db.query('SELECT * FROM compute_grant_files').all();
    const status = response.status;
    const link = output.output?.fileUrl;
    const get = link ? await relay.handle(new Request(link, { headers })) : null;
    const mime = get?.headers.get('content-type');
    const downloaded = get && Buffer.from(await get.arrayBuffer());
    const unauthorized = link ? (await relay.handle(new Request(link))).status : null;
    let seatOwned: number | null = null;
    if (link) {
      const other = store.redeem(store.share(grant.id, 2, null).code, 'install-fixture-0002', 'NURION');
      if (!other.ok) throw new Error('Could not create second simulation seat');
      seatOwned = (await relay.handle(new Request(link, { headers: { authorization: `Bearer ${other.token}` } }))).status;
    }
    const dump = store.db.serialize().toString('latin1');
    const secretFree = ![providerKey, seat.token].some(secret =>
      dump.includes(secret) || JSON.stringify({ audit, output }).includes(secret) || downloaded?.includes(secret));
    return {
      status, output, held, committed: store.committed(grant.id), ledger, calls, polls, secretReads, inputMatches,
      grantProvider: store.grant(grant.id)?.provider,
      providerAuthenticated, secretFree, files: fileRows.length, mime, downloaded: downloaded?.toString('hex'),
      unauthorized, seatOwned,
    };
  } finally {
    store.db.close();
    rmSync(root, { recursive: true, force: true });
  }
}

const core = 'GRANT-RUNPOD-IMAGE-TO-3D';
const edgeModes = ['failed', 'timeout', 'canceled', 'bad-gzip', 'not-glb', 'unconfigured', 'other-job'] as const;
export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: core + '-LEGACY-GRANT',
    title: 'An existing RunPod credit runs a Serverless photo conversion',
    async run(ctx) {
      const r = await convertPhoto('complete', false, 'runpod');
      ctx.recorder.event('grant.runpod.legacy', {
        provider: r.grantProvider, status: r.status, code: r.output.error?.code,
        calls: r.calls, settled: r.committed, files: r.files, mime: r.mime,
      });
      return r.grantProvider === 'runpod' && r.status === 200 && r.committed === 30100 &&
        r.calls[0] === 'POST /v2/fixture-endpoint/run' && r.providerAuthenticated && r.inputMatches &&
        r.mime === 'model/gltf-binary' && r.output.output?.fileUrl?.includes('/v1/grant/files/') &&
        r.downloaded === '676c54460200000018000000040000004a534f4e7b7d2020'
        ? { ok: true } : { ok: false, reason: 'grant-runpod-legacy', diff: `HTTP ${r.status} ${r.output.error?.code ?? ''}` };
    },
  },
  {
    id: core,
    title: 'Seat hold, RunPod execution billing and GLB retention',
    async run(ctx) {
      const r = await convertPhoto('complete', true);
      ctx.recorder.event('grant.runpod.settlement', { held: r.held, settled: r.committed, files: r.files, secretFree: r.secretFree });
      return r.status === 200 && r.held === 166667 && r.committed === 30100 && r.files === 1 &&
        r.secretFree && r.inputMatches && r.providerAuthenticated
        ? { ok: true } : { ok: false, reason: 'grant-runpod-settlement', diff: 'Unexpected settlement or provider evidence' };
    },
  },
  {
    id: core + '-EDGES',
    title: 'Cancel and release failed conversions, keep request limits',
    async run(ctx) {
      for (const mode of edgeModes) {
        const r = await convertPhoto(mode);
        ctx.recorder.event('grant.runpod.edge', { mode, calls: r.calls, committed: r.committed, status: r.status });
        const rejected = mode === 'unconfigured' || mode === 'other-job';
        if (!r.secretFree || r.committed !== 0 || r.files !== 0 ||
            (rejected ? r.calls.length !== 0 || r.ledger.length !== 0 || r.status !== (mode === 'unconfigured' ? 501 : 403)
              : !r.calls.includes('POST /v2/fixture-endpoint/cancel/fixture-job') || r.ledger.length !== 3 || r.status !== 502)) {
          return { ok: false, reason: 'grant-runpod-edge', diff: mode };
        }
      }
      return { ok: true };
    },
  },
  {
    id: core + '-EVENT',
    title: 'A synthetic seat downloads its GLB from the relay',
    async run(ctx) {
      const r = await convertPhoto('complete');
      ctx.recorder.event('grant.runpod.download', { calls: r.calls, mime: r.mime, downloaded: r.downloaded, seatOwned: r.seatOwned });
      return r.status === 200 && r.polls === 2 && r.mime === 'model/gltf-binary' && r.seatOwned === 403 &&
        r.downloaded === '676c54460200000018000000040000004a534f4e7b7d2020'
        ? { ok: true } : { ok: false, reason: 'grant-runpod-download', diff: 'Unexpected GLB download or seat authorization evidence' };
    },
  },
];
