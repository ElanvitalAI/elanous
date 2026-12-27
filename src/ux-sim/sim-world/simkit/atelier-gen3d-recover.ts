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
  const requests: Array<{ method: string; path: string }> = [];
  const pollsUntilDone = opts.pollsUntilDone ?? 2;
  let n = 0;

  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    auths.add(new Headers(init.headers).get('authorization') ?? '');
    const u = new URL(url);
    requests.push({ method: init.method ?? 'GET', path: u.pathname });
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
  return { fetch, tasks, auths, state, calls, requests, peak: () => peak };
}

export function gen3dRecoveryFixture(opts: {
  job?: 'image-to-3d-meshy' | 'text-to-3d';
  root?: string;
  nowMs?: number;
  finish?: FakeMeshyFinish;
  create?: FakeMeshyOptions['create'];
  pollMs?: number;
  stopDuringPoll?: boolean;
  queueProbe?: boolean;
  stopOnRefusal?: boolean;
} = {}) {
  const stop = new AbortController();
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
    budgetMicros: opts.queueProbe ? price * 2 : price,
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
  let releasePoll!: () => void;
  let pollEntered!: () => void;
  const pollBlocked = new Promise<void>(resolve => { pollEntered = resolve; });
  const pollGate = new Promise<void>(resolve => { releasePoll = resolve; });
  let firstPoll = true;
  let queueEntered!: () => void;
  const queued = new Promise<void>(resolve => { queueEntered = resolve; });
  let runs = 0;
  const innerAdapter = meshyAdapter({
    maxConcurrent: opts.queueProbe ? 1 : undefined,
    fetch: async (url, init) => {
      if (opts.queueProbe && firstPoll && (init?.method ?? 'GET') === 'GET') {
        firstPoll = false; pollEntered(); await pollGate;
      }
      const response = await meshy.fetch(url, init!);
      if (opts.stopOnRefusal && response.status === 402) stop.abort();
      return response;
    },
    sleep: async (ms) => { time += ms; if (opts.stopDuringPoll) stop.abort(); },
    now: () => time,
    pollMs,
    apiBase: 'https://api.meshy.test',
  });
  const adapter: typeof innerAdapter = {
    ...innerAdapter,
    run(job, ctx) {
      const result = innerAdapter.run(job, ctx);
      if (opts.queueProbe && ++runs === 2) queueEntered();
      return result;
    },
  };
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
  const post = async (path: string, body: object, seat = owner, signal?: AbortSignal) => {
    const response = await fetch(`${ORIGIN}/v1/grant/${path}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${seat.token}` },
      ...(path === 'run' && (signal || opts.stopDuringPoll || opts.stopOnRefusal) ? { signal: signal ?? stop.signal } : {}),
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
    run: (seat = owner, signal?: AbortSignal) => post('run', { job, input }, seat, signal),
    pollBlocked, releasePoll, queued,
    recover: (seat = owner, request_id = '0193a1b2-task-0001') => post('recover', { request_id }, seat),
    ledger: () => store.db.query('SELECT entry_id,kind,delta_micros FROM compute_grant_ledger ORDER BY rowid').all(),
    cost: () => store.committed(grant.id),
    secretFree: (...responses: unknown[]) => !JSON.stringify([audit, responses]).includes(FAKE_MESHY_KEY)
      && !JSON.stringify([audit, responses]).includes(FAKE_MESHY_KEY.slice(4, 30)),
    close: () => { store.close(); if (ownedRoot) rmSync(root, { recursive: true, force: true }); },
  };
}

// Each refusal is exercised in its own billed run so that a previous guard cannot mask it.
async function recoveryEdges(): Promise<string[]> {
  type Fixture = ReturnType<typeof gen3dRecoveryFixture>;
  type Initial = Awaited<ReturnType<Fixture['run']>>;
  const finish = async (f: Fixture) => {
    const cost = f.cost();
    const ledger = JSON.stringify(f.ledger());
    const polls = f.meshy.calls.polls;
    const requestCount = f.meshy.requests.length;
    f.meshy.state.finish = 'SUCCEEDED';
    const response = await f.recover();
    const url = response.body.output?.modelUrl;
    const download = url ? await f.fetch(url, { headers: { authorization: `Bearer ${f.owner.token}` } }) : null;
    const bytes = download ? Buffer.from(await download.arrayBuffer()) : null;
    return { response, bytes, costDelta: f.cost() - cost, ledgerSame: JSON.stringify(f.ledger()) === ledger,
      polls: f.meshy.calls.polls - polls, creates: f.meshy.calls.creates, copies: f.copies(), requests: f.meshy.requests.slice(requestCount) };
  };
  const kept = async (f: Fixture) => {
    const x = await finish(f);
    return [x.response.status, x.response.body.output?.format, x.response.body.output?.fileStatus, x.bytes?.equals(FAKE_MESHY_GLB), x.copies];
  };
  const polling = async (f: Fixture) => { const x = await finish(f); return [x.polls, x.creates, x.requests]; };
  const cost = async (f: Fixture) => { const x = await finish(f); return [x.response.body.cost, x.costDelta, x.ledgerSame]; };
  const cases: Array<{ part: string; event: (f: Fixture, initial: Initial) => Promise<unknown>; expect: unknown }> = [
    { part: 'C1.1 billed deadline timeout', event: async (f, r) => [r.status, r.body.error?.message, f.cost(), f.meshy.calls.creates], expect: [502, 'poll-timeout', 600000, 1] },
    { part: 'C1.2 task id kept', event: async (f, r) => [r.body.request_id, !!f.store.recovery(f.owner.seat, '0193a1b2-task-0001')], expect: ['0193a1b2-task-0001', true] },
    { part: 'C1.3 model recovered and kept', event: kept, expect: [200, 'glb', 'kept', true, 1] },
    { part: 'C1.4 status polling only', event: polling, expect: [1, 1, [{ method: 'GET', path: '/openapi/v1/image-to-3d/0193a1b2-task-0001' }]] },
    { part: 'C1.5 zero added cost', event: cost, expect: [usd(0), 0, true] },
    { part: 'U1.1 billed relay timeout', event: async (f, r) => [r.status, r.body.error?.message, f.cost(), f.meshy.calls.creates], expect: [502, 'poll-timeout', 600000, 1] },
    { part: 'U1.2 task id kept', event: async (f, r) => [r.body.request_id, !!f.store.recovery(f.owner.seat, '0193a1b2-task-0001')], expect: ['0193a1b2-task-0001', true] },
    { part: 'U1.3 relay recovers GLB', event: kept, expect: [200, 'glb', 'kept', true, 1] },
    { part: 'U1.4 relay status polling only', event: polling, expect: [1, 1, [{ method: 'GET', path: '/openapi/v1/image-to-3d/0193a1b2-task-0001' }]] },
    { part: 'U1.5 relay ledger unchanged', event: cost, expect: [usd(0), 0, true] },
    { part: 'E1.8 no second create', event: async f => (await finish(f)).creates, expect: 1 },
    { part: 'E1.6 stopped billed task recovered', event: async () => {
      const s = gen3dRecoveryFixture({ stopDuringPoll: true });
      try {
        const r = await s.run();
        const records = s.store.db.query("SELECT request_id FROM compute_grant_ledger WHERE request_id IS NOT NULL").all();
        const count = s.ledger().length;
        const x = await finish(s);
        return [r.body.request_id, records.length, x.response.status, x.response.body.output?.format, x.response.body.output?.fileStatus,
          x.bytes?.equals(FAKE_MESHY_GLB), x.polls, x.creates, x.requests, x.costDelta, s.ledger().length === count];
      } finally { s.close(); }
    }, expect: ['0193a1b2-task-0001', 1, 200, 'glb', 'kept', true, 1, 1,
      [{ method: 'GET', path: '/openapi/v1/image-to-3d/0193a1b2-task-0001' }], 0, true] },
    { part: 'E1.7 queued relay stop before billing', event: async () => {
      const q = gen3dRecoveryFixture({ queueProbe: true, finish: 'FAILED' });
      try {
        const first = q.run();
        await q.pollBlocked;
        const stop = new AbortController();
        const second = q.run(q.other, stop.signal);
        await q.queued;
        stop.abort();
        q.releasePoll();
        await Promise.all([first, second]);
        const records = q.store.db.query('SELECT request_id FROM compute_grant_ledger WHERE seat_id=? AND request_id IS NOT NULL').all(q.other.seat).length;
        const settled = q.store.db.query("SELECT COALESCE(SUM(-delta_micros),0) AS n FROM compute_grant_ledger WHERE seat_id=? AND kind='settle'").get(q.other.seat) as { n: number };
        return [q.spec.serverless ?? false, q.meshy.calls.creates - 1, settled.n, records];
      } finally { q.releasePoll(); q.close(); }
    }, expect: [false, 0, 0, 0] },
    { part: 'E1.7 refused create leaves no recovery', event: async () => {
      const c = gen3dRecoveryFixture({ create: 'refuse', stopOnRefusal: true });
      try {
        await c.run();
        const records = c.store.db.query('SELECT request_id FROM compute_grant_ledger WHERE seat_id=? AND request_id IS NOT NULL').all(c.owner.seat).length;
        return [records, c.meshy.tasks.size, c.cost()];
      } finally { c.close(); }
    }, expect: [0, 0, 0] },
    { part: 'E1.1 still-running task', event: async f => (await f.recover()).body.status, expect: 'pending' },
    { part: 'E1.2 failed task', event: async f => { f.meshy.state.finish = 'FAILED'; return (await f.recover()).body.error?.code; }, expect: 'run-failed' },
    { part: 'E1.3 another seat', event: async f => (await f.recover(f.other)).body.error?.code, expect: 'not-found' },
    { part: 'E1.4 expired recovery', event: async f => { f.advance(f.policy.recovery!.windowMs); return (await f.recover()).body.error?.code; }, expect: 'recover-expired' },
    { part: 'E1.5 exhausted recovery', event: async f => { for (let i = 0; i < f.policy.recovery!.maxAttempts; i++) await f.recover(); return (await f.recover()).body.error?.code; }, expect: 'recover-exhausted' },
  ];
  const failures: string[] = [];
  for (const row of cases) {
    const f = gen3dRecoveryFixture();
    try {
      const initial = await f.run();
      const observed = await row.event(f, initial);
      if (JSON.stringify(observed) !== JSON.stringify(row.expect)) failures.push(`${row.part}: expected ${JSON.stringify(row.expect)}, observed ${JSON.stringify(observed)}`);
    } catch (e) {
      failures.push(`${row.part}: expected ${JSON.stringify(row.expect)}, observed exception ${String(e)}`);
    } finally { f.close(); }
  }
  return failures;
}

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'ATELIER-GEN3D-RECOVER',
  title: 'Recover one billed Meshy 3D model on its original seat at zero added cost',
  async run(ctx) {
    const edgeFailures = await recoveryEdges();
    if (edgeFailures.length) return { ok: false, reason: edgeFailures.join('\u2028'), diff: edgeFailures.join('\u2028') };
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
