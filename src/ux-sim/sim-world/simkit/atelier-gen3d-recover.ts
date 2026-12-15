import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import raw from '../../../../graphs/policies/compute-grant.yaml';
import { GrantFiles } from '../../../kit/compute-grant/files.js';
import { holdMicros, parseGrantPolicy, usd } from '../../../kit/compute-grant/policy.js';
import { meshyAdapter } from '../../../kit/compute-grant/providers.js';
import { makeGrantRelay, type GrantAuditRow } from '../../../kit/compute-grant/relay.js';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import { createStudioRegistry } from '../../../kit/studio-mcp/registry.js';
import { createSeatGen3dRunner } from '../../../kit/studio-mcp/runner-seat.js';
import { createStudioServer } from '../../../kit/studio-mcp/server.js';
import type { SimWorldScenario } from '../types.js';

export const FAKE_MESHY_KEY = 'msy_SIMKEY0123456789abcdefINSTRUCTORSECRET';
export const FAKE_MESHY_JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(128, 7)]);
export const FAKE_MESHY_GLB = Buffer.concat([Buffer.from('glTF'), Buffer.alloc(60, 1)]);

const ORIGIN = 'https://relay.test';
const FIXED_EPOCH_MS = Date.parse('2026-12-16T00:00:00Z');
const DEFAULT_JOB = 'image-to-3d-meshy';

export type FakeMeshyFinish = 'SUCCEEDED' | 'FAILED' | 'CANCELED' | 'EXPIRED' | 'IN_PROGRESS' | 'PENDING' | 'never';

export interface FakeMeshyOptions {
  key?: string;
  create?: 'ok' | 'refuse' | 'lost' | 'echo';
  finish?: FakeMeshyFinish;
  busyOnce?: boolean;
  pollsUntilDone?: number;
  missingModelLink?: boolean;
  statusError?: number | Error;
}

/** Shared fake Meshy HTTP API for both text-to-3d (v2) and image-to-3d (v1), reused by meshy.sim.test.ts,
 *  gen3d-recover.test.ts, and simkit/ATELIER-GEN3D-RECOVER. */
export function fakeMeshy(opts: FakeMeshyOptions = {}) {
  const key = opts.key ?? FAKE_MESHY_KEY;
  let busy = !!opts.busyOnce;
  let running = 0;
  let peak = 0;
  const tasks = new Map<string, { prompt?: string; imageUrl?: string; polls: number; finished: boolean; kind: 'text' | 'image' }>();
  const auths = new Set<string>();
  const state: { finish: FakeMeshyFinish; statusError?: number | Error; missingModelLink: boolean } = {
    finish: opts.finish ?? 'SUCCEEDED',
    statusError: opts.statusError,
    missingModelLink: !!opts.missingModelLink,
  };
  const calls = { creates: 0, polls: 0 };
  const pollsUntilDone = opts.pollsUntilDone ?? 2;
  let n = 0;

  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    auths.add(new Headers(init.headers).get('authorization') ?? '');
    const u = new URL(url);
    const isTextCreate = init.method === 'POST' && u.pathname === '/openapi/v2/text-to-3d';
    const isImageCreate = init.method === 'POST' && u.pathname === '/openapi/v1/image-to-3d';
    if (isTextCreate || isImageCreate) {
      calls.creates++;
      if (opts.create === 'refuse') return Response.json({ message: 'Insufficient credits' }, { status: 402 });
      if (opts.create === 'lost') throw new Error('socket hang up');
      if (busy) {
        busy = false;
        return Response.json({ message: 'NoMorePendingTasks' }, { status: 429 });
      }
      if (opts.create === 'echo') return new Response(`bad gateway for Bearer ${key} (${key.slice(4, 30)})`, { status: 502 });
      const id = `0193a1b2-task-${String(++n).padStart(4, '0')}`;
      const body = JSON.parse(String(init.body)) as { prompt?: string; image_url?: string };
      tasks.set(id, {
        prompt: body.prompt,
        imageUrl: body.image_url,
        polls: 0,
        finished: false,
        kind: isImageCreate ? 'image' : 'text',
      });
      running++;
      peak = Math.max(peak, running);
      return Response.json({ result: id }, { status: 202 });
    }
    const textMatch = /^\/openapi\/v2\/text-to-3d\/(.+)$/.exec(u.pathname);
    const imageMatch = /^\/openapi\/v1\/image-to-3d\/(.+)$/.exec(u.pathname);
    const match = textMatch ?? imageMatch;
    const expectedKind = imageMatch ? 'image' : 'text';
    const taskId = match?.[1];
    const t = taskId ? tasks.get(taskId) : undefined;
    if (!t || t.kind !== expectedKind) return Response.json({ message: 'not found' }, { status: 404 });
    calls.polls++;
    if (state.statusError !== undefined) {
      if (state.statusError instanceof Error) throw state.statusError;
      return Response.json({ message: key }, { status: state.statusError });
    }
    t.polls++;
    if (state.finish === 'PENDING') return Response.json({ id: taskId, status: 'PENDING', progress: 0 });
    if (state.finish === 'never' || state.finish === 'IN_PROGRESS' || t.polls < pollsUntilDone) {
      return Response.json({ id: taskId, status: 'IN_PROGRESS', progress: 40 });
    }
    if (state.finish === 'FAILED' || state.finish === 'CANCELED' || state.finish === 'EXPIRED') {
      if (!t.finished) { t.finished = true; running--; }
      return Response.json({ id: taskId, status: state.finish, task_error: { message: `server error near ${key}` } });
    }
    if (!t.finished) { t.finished = true; running--; }
    const signed = `https://assets.meshy.test/${taskId}/model.glb?Expires=1799999999&Signature=${'s'.repeat(700)}&Key-Pair-Id=K2ABCDEF`;
    return Response.json({
      id: taskId,
      status: 'SUCCEEDED',
      progress: 100,
      model_urls: state.missingModelLink ? {} : { glb: signed, fbx: 'x' },
      thumbnail_url: `https://assets.meshy.test/${taskId}/preview.png`,
      api_key: key,
    });
  };
  return { fetch, tasks, auths, state, calls, peak: () => peak };
}

export function gen3dRecoveryFixture(opts: {
  job?: 'image-to-3d-meshy' | 'text-to-3d';
  root?: string;
  nowMs?: number;
  finish?: FakeMeshyFinish;
  create?: FakeMeshyOptions['create'];
  pollMs?: number;
} = {}) {
  const ownedRoot = !opts.root;
  const root = opts.root ?? mkdtempSync(join(tmpdir(), 'gen3d-recover-'));
  mkdirSync(root, { recursive: true });
  const policy = parseGrantPolicy(raw);
  const job = opts.job ?? DEFAULT_JOB;
  const spec = policy.jobs[job]!;
  const price = holdMicros(spec);
  let time = opts.nowMs ?? FIXED_EPOCH_MS;
  const store = new GrantStore(join(root, 'fixture.sqlite'), () => new Date(time));
  const grant = store.createGrant({
    label: 'NURION',
    provider: spec.provider,
    secretRef: 'meshy-fixture',
    allow: [job],
    budgetMicros: price,
    perSeatMicros: price,
    expiresAt: '2099-01-01T00:00:00Z',
    runsPerHour: policy.defaults.runsPerSeatPerHour,
    concurrent: policy.defaults.concurrentPerSeat,
  });
  const { code } = store.share(grant.id, 2, null);
  const redeem = (install: string) => {
    const seat = store.redeem(code, install, 'NURION');
    if (!seat.ok) throw new Error(seat.refusal);
    return {
      relay: ORIGIN,
      grant: grant.id,
      seat: seat.seat.id,
      token: seat.token,
      from: 'NURION',
      jobs: [job],
      until: '2099-01-01T00:00:00Z',
      redeemedAt: new Date(time).toISOString(),
    };
  };
  const owner = redeem('fixture-owner');
  const other = redeem('fixture-other');
  const audit: GrantAuditRow[] = [];
  const meshy = fakeMeshy({
    key: FAKE_MESHY_KEY,
    finish: opts.finish ?? 'never',
    create: opts.create,
    pollsUntilDone: 1,
  });
  const pollMs = opts.pollMs ?? Math.max(1000, Math.floor((spec.maxSeconds * 1000) / 4));
  const adapter = meshyAdapter({
    fetch: meshy.fetch,
    sleep: async (ms) => { time += ms; },
    now: () => time,
    pollMs,
    apiBase: 'https://api.meshy.test',
  });
  let copies = 0;
  const files = new GrantFiles(store.db, root, () => policy.files, {
    now: () => time,
    fetch: async (url) => {
      copies++;
      return /^https:\/\/assets\.meshy\.test\/.+\/model\.glb/.test(url)
        ? new Response(FAKE_MESHY_GLB, { status: 200, headers: { 'content-type': 'model/gltf-binary' } })
        : new Response(null, { status: 404 });
    },
  });
  const relay = makeGrantRelay({
    store,
    files,
    policy: () => policy,
    adapters: { [spec.provider]: adapter },
    peer: () => 'fixture',
    now: () => time,
    keyFor: async () => FAKE_MESHY_KEY,
    record: (row) => audit.push(row),
  });
  const fetch = (url: string, init?: RequestInit) => relay.handle(new Request(url, init));
  const input = job === 'image-to-3d-meshy'
    ? { image_b64: FAKE_MESHY_JPEG.toString('base64') }
    : { prompt: 'a minimal exhibition stool' };
  const post = async (path: string, body: object, seat = owner) => {
    const response = await fetch(`${ORIGIN}/v1/grant/${path}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${seat.token}` },
      body: JSON.stringify(body),
    });
    return {
      status: response.status,
      body: await response.json() as {
        ok?: boolean;
        status?: string;
        request_id?: string;
        cost?: string;
        left?: string;
        error?: { code: string; message?: string };
        output?: { taskId?: string; requestId?: string; modelUrl?: string; thumbnailUrl?: string | null; format?: string; fileStatus?: string };
      },
    };
  };
  return {
    root, store, policy, meshy, adapter, files, owner, other, grant, job, spec, price, fetch, input, audit,
    copies: () => copies,
    advance: (ms: number) => { time += ms; },
    now: () => time,
    run: (seat = owner) => post('run', { job, input }, seat),
    recover: (seat = owner, request_id = '0193a1b2-task-0001') => post('recover', { request_id }, seat),
    ledger: () => store.db.query('SELECT entry_id,kind,delta_micros FROM compute_grant_ledger ORDER BY rowid').all(),
    cost: () => store.committed(grant.id),
    secretFree: (...responses: unknown[]) => !JSON.stringify([audit, responses]).includes(FAKE_MESHY_KEY)
      && !JSON.stringify([audit, responses]).includes(FAKE_MESHY_KEY.slice(4, 30)),
    close: () => { store.close(); if (ownedRoot) rmSync(root, { recursive: true, force: true }); },
  };
}

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'ATELIER-GEN3D-RECOVER',
  title: 'Recover one billed Meshy 3D model on its original seat at zero added cost',
  async run(ctx) {
    const f = gen3dRecoveryFixture({ root: join(ctx.universeRoot, 'gen3d-recover') });
    try {
      const cwd = realpathSync(f.root);
      const photo = join(cwd, 'stool.jpg');
      writeFileSync(photo, FAKE_MESHY_JPEG);
      const ownerSeats = join(cwd, 'owner-seats.json');
      const otherSeats = join(cwd, 'other-seats.json');
      writeFileSync(ownerSeats, JSON.stringify({ seats: [f.owner] }));
      writeFileSync(otherSeats, JSON.stringify({ seats: [f.other] }));
      const registry = createStudioRegistry();
      const ownerServer = createStudioServer(registry, {
        cwd,
        runner: createSeatGen3dRunner({ seatsPath: ownerSeats, fetch: f.fetch, now: f.now }),
      });
      const otherServer = createStudioServer(registry, {
        cwd,
        runner: createSeatGen3dRunner({ seatsPath: otherSeats, fetch: f.fetch, now: f.now }),
      });
      const multiServer = createStudioServer(registry, {
        cwd,
        runner: createSeatGen3dRunner({ seatsPaths: [otherSeats, ownerSeats], fetch: f.fetch, now: f.now }),
      });
      const callTool = async (
        server: ReturnType<typeof createStudioServer>,
        id: number,
        args: Record<string, unknown>,
      ) => {
        const res = await server({
          jsonrpc: '2.0',
          id,
          method: 'tools/call',
          params: { name: 'gen3d', arguments: args },
        });
        return (res?.result as {
          isError?: boolean;
          structuredContent?: {
            code?: string;
            message?: string;
            request_id?: string;
            glb_path?: string;
            engine?: string;
            source?: string;
            seconds?: number;
          };
        })?.structuredContent ?? {};
      };

      const listed = await ownerServer({ jsonrpc: '2.0', id: 0, method: 'tools/list' });
      const gen3dTool = (listed?.result as { tools?: Array<{ name: string; inputSchema?: { properties?: Record<string, unknown> } }> })
        ?.tools?.find((t) => t.name === 'gen3d');
      const schemaHasRequestId = Boolean(gen3dTool?.inputSchema?.properties && 'request_id' in gen3dTool.inputSchema.properties);

      // 1. MCP tools/call gen3d → fake Meshy hits deadline → refusal carries request_id, charged once.
      const timedOut = await callTool(ownerServer, 1, { image_path: 'stool.jpg', out_dir: 'models' });
      const requestId = timedOut.request_id;
      const before = f.ledger();
      const costBefore = f.cost();

      // 2. MCP refusals: foreign seat, invalid request_id, and conflicting image_path + request_id.
      const pollsBeforeBad = f.meshy.calls.polls;
      const badId = await callTool(ownerServer, 2, { request_id: '../evil', out_dir: 'models' });
      const conflict = await callTool(ownerServer, 3, { image_path: 'stool.jpg', request_id: requestId ?? '0193a1b2-task-0001', out_dir: 'models' });
      const noRelayOnBadArgs = f.meshy.calls.polls === pollsBeforeBad;
      const denied = await callTool(otherServer, 4, { request_id: requestId ?? '0193a1b2-task-0001', out_dir: 'models' });
      const pending = await callTool(ownerServer, 5, { request_id: requestId ?? '0193a1b2-task-0001', out_dir: 'models' });

      // 3. Fake Meshy finishes → MCP tools/call gen3d { request_id } returns standard GLB frame at zero added cost.
      f.meshy.state.finish = 'SUCCEEDED';
      const recovered = await callTool(multiServer, 6, { request_id: requestId ?? '0193a1b2-task-0001', out_dir: 'models' });
      const outDir = join(cwd, 'models');
      const savedPath = typeof recovered.glb_path === 'string' ? recovered.glb_path : '';
      const rel = savedPath ? relative(outDir, resolve(savedPath)) : '';
      const inOutDir = !!rel && !isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`);
      const mcpSaved = inOutDir && Buffer.compare(readFileSync(savedPath), FAKE_MESHY_GLB) === 0;

      // 4. Relay replay returns cached kept GLB URL + format:'glb' + $0.00 cost.
      const replay = await f.recover(f.owner, requestId ?? '0193a1b2-task-0001');
      const url = replay.body.output?.modelUrl;
      const downloaded = url
        ? Buffer.from(await (await f.fetch(url, { headers: { authorization: `Bearer ${f.owner.token}` } })).arrayBuffer())
        : null;
      const unchanged = JSON.stringify(before) === JSON.stringify(f.ledger()) && f.cost() === costBefore;
      const ok = schemaHasRequestId &&
        timedOut.code === 'engine-unavailable' &&
        typeof requestId === 'string' && requestId === '0193a1b2-task-0001' &&
        costBefore === f.price &&
        badId.code === 'bad-arguments' && conflict.code === 'bad-arguments' && noRelayOnBadArgs &&
        denied.code === 'not-found' &&
        pending.code === 'recover-pending' && pending.request_id === requestId &&
        recovered.engine === 'meshy' && recovered.source === 'seat' && typeof recovered.seconds === 'number' &&
        mcpSaved &&
        replay.status === 200 && replay.body.cost === usd(0) &&
        replay.body.output?.format === 'glb' &&
        typeof url === 'string' && url.includes('/v1/grant/files/') &&
        downloaded !== null && Buffer.compare(downloaded, FAKE_MESHY_GLB) === 0 &&
        f.copies() === 1 && f.meshy.calls.creates === 1 &&
        unchanged && f.secretFree(timedOut, badId, conflict, denied, pending, recovered, replay);
      ctx.recorder.event('grant.gen3d.recovery', {
        ok, schemaHasRequestId, mcpSaved, unchanged, cost: f.cost(), creates: f.meshy.calls.creates,
        polls: f.meshy.calls.polls, copies: f.copies(), denied: denied.code,
        pending: pending.code, badId: badId.code, conflict: conflict.code, replay: replay.status,
      });
      return ok
        ? { ok: true }
        : { ok: false, reason: 'gen3d-recovery', diff: 'Check MCP gen3d tools/call recovery, seat binding, retained GLB and unchanged ledger' };
    } finally { f.close(); }
  },
}];
