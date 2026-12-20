import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import computeGrantPolicy from '../../../../graphs/policies/compute-grant.yaml';
import { serveStudioStdio } from '../../../../apps/desktop/src/studio-mcp/entry.js';
import { adoptSeat, readSeats, redeemCode, seatsFile } from '../../../kit/compute-grant/client.js';
import { parseGrantPolicy } from '../../../kit/compute-grant/policy.js';
import { meshyAdapter } from '../../../kit/compute-grant/providers.js';
import { makeGrantRelay } from '../../../kit/compute-grant/relay.js';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import {
  codexStatus, connectCodex, connectRefusalMessage, disconnectCodex, studioMcpPolicy,
  type CodexConnectDeps, type CodexSetupDeps,
} from '../../../kit/studio-mcp/connect.js';
import type { Gen3dRunner } from '../../../kit/studio-mcp/commands/gen3d.js';
import type { StudioContext } from '../../../kit/studio-mcp/registry.js';
import { createSeatImageRunner } from '../../../kit/studio-mcp/runner-image.js';
import { createSeatGen3dRunner } from '../../../kit/studio-mcp/runner-seat.js';
import type { SimWorldScenario } from '../types.js';

const original = Buffer.from('\uFEFF# Codex fixture\r\nmodel = "fixture"\r\n');
const header = `[mcp_servers.${studioMcpPolicy.server_key}]`;
const token = 'egs_synthetic_studio_fixture';
const fakeRelayBase = 'http://relay.test';
const fakeProviderKey = 'msy_SYNTHETIC_STUDIO_SIM_KEY_0123456789';
const glb = Buffer.from('676c5446020000000c000000', 'hex');
const photo = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jFTkAAAAASUVORK5CYII=', 'base64');
const jpegPhoto = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(128, 7)]);

const shippedMeshyJob = computeGrantPolicy.jobs['image-to-3d-meshy'];
const meshyRunCostMicros = Math.round(shippedMeshyJob.usd_per_run * 1e6);
const meshyJobPolicy = parseGrantPolicy({
  relay: { redeem_per_peer_per_min: computeGrantPolicy.relay.redeem_per_peer_per_min },
  jobs: { 'image-to-3d-meshy': shippedMeshyJob },
});

export async function studioFixture<T>(run: (fixture: {
  cwd: string;
  codexHome: string;
  path: string;
  image: string;
  desktopCommand: string;
  atelierCommand: string;
  desktopDeps: CodexConnectDeps;
  atelierDeps: CodexConnectDeps;
}) => Promise<T>, root = tmpdir()): Promise<T> {
  const cwd = await mkdtemp(join(root, 'studio-mcp-'));
  try {
    const codexHome = join(cwd, 'Users', 'student', 'AppData', 'Local', 'Codex');
    await mkdir(codexHome, { recursive: true });
    const path = join(codexHome, 'config.toml');
    const image = join(cwd, 'photo.png');
    await writeFile(path, original);
    await writeFile(image, photo);
    const programsDir = join(cwd, 'Users', 'student', 'AppData', 'Local', 'Programs');
    await mkdir(programsDir, { recursive: true });
    const desktopCommand = join(programsDir, 'elanous.exe');
    const atelierCommand = join(programsDir, 'atelier.exe');
    await writeFile(desktopCommand, '');
    await writeFile(atelierCommand, '');
    const kitDeps: CodexSetupDeps = {
      home: cwd,
      platform: 'win32',
      env: { CODEX_HOME: codexHome },
      protect: () => {},
    };
    const entry = join(cwd, 'studio-mcp', 'entry.js');
    const desktopDeps: CodexConnectDeps = { kitDeps, command: desktopCommand, entry };
    const atelierDeps: CodexConnectDeps = { kitDeps, command: atelierCommand, entry };
    return await run({ cwd, codexHome, path, image, desktopCommand, atelierCommand, desktopDeps, atelierDeps });
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

export function fakeSeatRunner(state: 'active' | 'absent' | 'withdrawn' | 'used-up') {
  const calls: string[] = [];
  let holds = 0;
  async function relay(path: string, authorization: string, image: Buffer, signal: AbortSignal) {
    signal.throwIfAborted();
    assert.equal(path, '/v1/grant/run');
    assert.equal(authorization, `Bearer ${token}`);
    assert.deepEqual(image, photo);
    calls.push(path);
    if (state !== 'active') return { refused: 'seat-ended', detail: authorization } as const;
    holds++;
    try {
      calls.push('image-to-3d-meshy');
      return { glb, engine: 'meshy', source: 'seat', left: '4 credits' } as const;
    } finally {
      holds--;
    }
  }
  const runner: Gen3dRunner = {
    async run(input, signal) {
      if (state === 'absent') return { refused: 'no-credit', detail: token };
      return relay('/v1/grant/run', `Bearer ${token}`, await readFile(input.image_path!), signal);
    },
  };
  return { runner, calls, get holds() { return holds; } };
}

interface ToolReply {
  isError: boolean;
  content: Array<{ type: 'text'; text: string }>;
  structuredContent: { glb_path?: string; engine?: string; source?: string; left?: string; code?: string; message?: string };
}

export async function callStudio(ctx: StudioContext, image_path: string, out_dir?: string, forbiddenSecret = token) {
  const requests = [
    { id: 1, method: 'initialize' },
    { method: 'notifications/initialized' },
    { id: 2, method: 'tools/list' },
    { id: 3, method: 'tools/call', params: { name: 'gen3d', arguments: { image_path, out_dir } } },
    { id: 4, method: 'tools/call', params: { name: 'unknown' } },
  ];
  let stdout = '';
  await serveStudioStdio(
    Readable.from(requests.map(request => JSON.stringify({ jsonrpc: '2.0', ...request }) + '\n')),
    new Writable({ write(chunk, _encoding, done) { stdout += chunk.toString(); done(); } }),
    ctx,
  );
  const lines = stdout.trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(lines.map(line => line.id), [1, 2, 3, 4]);
  assert.equal(lines[0].result.serverInfo.name, studioMcpPolicy.server_key);
  assert.deepEqual(lines[1].result.tools.map((tool: { name: string }) => tool.name), ['gen3d', 'open.in_atelier', 'booth.place', 'panel.generate', 'image', 'video', 'booth.render', 'export.psd']);
  assert.deepEqual(Object.keys(lines[1].result.tools[0].inputSchema.properties), ['image_path', 'request_id', 'prompt', 'quality', 'out_dir']);
  assert.equal(lines[3].error.code, -32602);
  assert.ok(!stdout.includes(forbiddenSecret));
  return { result: lines[2].result as ToolReply, stdout };
}

export async function runStudioCore() {
  await studioFixture(async ({ cwd, path, image, desktopDeps }) => {
    assert.deepEqual(await connectCodex('elanous-desktop', desktopDeps), {
      ok: true, changed: true, owners: ['elanous-desktop'],
    });
    assert.ok((await readFile(path)).includes(header));
    const seat = fakeSeatRunner('active');
    const outDir = join(cwd, 'out');
    const { result } = await callStudio({ cwd, runner: seat.runner }, image, outDir);
    const output = result.structuredContent;
    assert.equal(result.isError, false);
    assert.equal(output.engine, 'meshy');
    assert.equal(output.source, 'seat');
    const files = await readdir(outDir);
    assert.equal(files.length, 1);
    assert.equal(output.glb_path, join(outDir, files[0]!));
    const bytes = await readFile(output.glb_path);
    assert.deepEqual(bytes, glb);
    assert.ok(!bytes.includes(token));
    assert.deepEqual(seat.calls, ['/v1/grant/run', 'image-to-3d-meshy']);
    assert.equal(seat.holds, 0);
    assert.deepEqual(await disconnectCodex('elanous-desktop', desktopDeps), { restored: true, owners: [] });
    assert.deepEqual(await readFile(path), original);
  });
}

async function runStudioEdges() {
  await studioFixture(async ({ cwd, path, image, desktopCommand, atelierCommand, desktopDeps, atelierDeps }) => {
    assert.deepEqual(await connectCodex('elanous-desktop', desktopDeps), {
      ok: true, changed: true, owners: ['elanous-desktop'],
    });
    assert.deepEqual(await connectCodex('atelier', atelierDeps), {
      ok: true, changed: false, owners: ['elanous-desktop', 'atelier'],
    });
    const before = await readFile(path);
    assert.equal(before.toString().split(header).length, 2);
    assert.deepEqual(await disconnectCodex('atelier', atelierDeps), { restored: false, owners: ['elanous-desktop'] });
    assert.deepEqual(await readFile(path), before);
    await rm(desktopCommand);
    assert.deepEqual(await connectCodex('atelier', atelierDeps), {
      ok: true, changed: true, owners: ['elanous-desktop', 'atelier'],
    });
    const takenOver = await readFile(path, 'utf8');
    assert.ok(takenOver.includes(JSON.stringify(atelierCommand)));
    assert.equal(takenOver.split(header).length, 2);
    assert.deepEqual(await disconnectCodex('elanous-desktop', desktopDeps), { restored: false, owners: ['atelier'] });
    assert.deepEqual(await disconnectCodex('atelier', atelierDeps), { restored: true, owners: [] });
    assert.deepEqual(await readFile(path), original);

    const manual = Buffer.concat([original, Buffer.from(`\r\n${header}\r\ncommand = "manual"\r\n`)]);
    await writeFile(path, manual);
    assert.deepEqual(await codexStatus(desktopDeps), { status: 'manual-config' });
    assert.deepEqual(await connectCodex('elanous-desktop', desktopDeps), {
      ok: false,
      code: 'server-key-taken',
      message: connectRefusalMessage('server-key-taken', 'en'),
      owners: [],
    });
    assert.deepEqual(await readFile(path), manual);

    const seat = fakeSeatRunner('absent');
    const { result } = await callStudio({ cwd, runner: seat.runner, locale: 'ko' }, image);
    assert.equal(result.structuredContent.code, 'no-credit');
    assert.deepEqual(result.content, [{ type: 'text', text: studioMcpPolicy.refusals['no-credit'].ko }]);
    assert.equal(result.isError, false);
    assert.deepEqual(seat.calls, []);

    // Capture both process streams so a diagnostic write cannot leak the fake token unnoticed.
    const entry = fileURLToPath(new URL('../../../../apps/desktop/src/studio-mcp/entry.ts', import.meta.url));
    const program = `
      import { serveStudioStdio } from ${JSON.stringify(entry)};
      import { fakeSeatRunner } from ${JSON.stringify(fileURLToPath(import.meta.url))};
      await serveStudioStdio(process.stdin, process.stdout, {
        cwd: process.cwd(), runner: fakeSeatRunner('absent').runner,
      });
    `;
    const request = JSON.stringify({
      jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'gen3d', arguments: { image_path: image } },
    });
    const child = Bun.spawn([process.execPath, '--eval', program], {
      cwd, stdin: new Blob([request, '\n']), stdout: 'pipe', stderr: 'pipe',
    });
    const [stdout, stderr, exit] = await Promise.all([
      new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
    ]);
    assert.equal(exit, 0);
    assert.ok(!stdout.includes(token) && !stderr.includes(token));
    assert.equal(stderr, '');
    assert.equal(JSON.parse(stdout).result.structuredContent.code, 'no-credit');
    assert.deepEqual((await readdir(cwd)).sort(), ['Users', 'photo.png']);
  });
}

/** Driver-real scene: real connect.ts + codex-mcp-setup kit + real gen3d + runner-seat + runGen3dOnSeat + fake relay HTTP. */
export async function runStudioConnectReal() {
  await studioFixture(async ({ cwd, path, atelierDeps }) => {
    let clock = Date.parse('2027-01-04T01:00:00Z');
    const now = () => clock;
    const store = new GrantStore(':memory:', () => new Date(now()));
    const meshyFetch = async (url: string, init: RequestInit): Promise<Response> => {
      const u = new URL(url);
      if (init.method === 'POST' && u.pathname === '/openapi/v1/image-to-3d') {
        return Response.json({ result: 'meshy-real-1' }, { status: 202 });
      }
      if (u.pathname === '/openapi/v1/image-to-3d/meshy-real-1') {
        return Response.json({
          id: 'meshy-real-1',
          status: 'SUCCEEDED',
          model_urls: { glb: 'https://assets.meshy.test/meshy-real-1/model.glb' },
        });
      }
      return new Response('not-found', { status: 404 });
    };
    const relay = makeGrantRelay({
      store,
      policy: () => meshyJobPolicy,
      adapters: {
        meshy: meshyAdapter({
          fetch: meshyFetch,
          sleep: async (ms) => { clock += ms; },
          now,
          pollMs: 100,
          apiBase: 'https://api.meshy.test',
        }),
      },
      keyFor: async () => fakeProviderKey,
      peer: () => 'p',
      record: () => {},
      now,
    });
    let relayRunCalls = 0;
    const fakeRelayFetch = async (url: string, init?: RequestInit) => {
      if (url.startsWith(fakeRelayBase)) {
        if (url.endsWith('/v1/grant/run')) relayRunCalls++;
        return relay.handle(new Request(url, init));
      }
      return new Response(glb, { status: 200, headers: { 'content-type': 'model/gltf-binary' } });
    };

    const grant = store.createGrant({
      label: 'Class 3D',
      provider: 'meshy',
      secretRef: 'meshy-class',
      budgetMicros: meshyRunCostMicros * 10,
      perSeatMicros: meshyRunCostMicros * 2,
      expiresAt: '2027-01-04T14:59:59.000Z',
      allow: ['image-to-3d-meshy'],
      runsPerHour: computeGrantPolicy.defaults.runs_per_seat_per_hour,
      concurrent: computeGrantPolicy.defaults.concurrent_per_seat,
    });
    const code = store.share(grant.id, 5, null).code;
    const seatsPath = seatsFile(join(cwd, 'instance'));
    const emptySeatsPath = seatsFile(join(cwd, 'empty-instance'));
    const redeemed = await redeemCode(`${fakeRelayBase}/g/${code}`, {
      install: 'install-atelier-real',
      name: 'atelier',
      seatsPath,
      fetch: fakeRelayFetch,
      want: ['credits'],
    });
    assert.equal(redeemed.ok, true);
    const seatToken = readSeats(seatsPath)[0]!.token;

    const connectDeps: CodexConnectDeps = { ...atelierDeps, seatsPath };
    assert.deepEqual(await connectCodex('atelier', connectDeps), {
      ok: true, changed: true, owners: ['atelier'],
    });
    assert.deepEqual(await codexStatus(connectDeps), {
      status: 'connected', activeOwner: 'atelier', owners: ['atelier'],
    });
    const writtenConfig = await readFile(path, 'utf8');
    assert.equal(writtenConfig.split(header).length, 2);
    assert.ok(writtenConfig.includes('ELECTRON_RUN_AS_NODE = "1"'));
    assert.ok(writtenConfig.includes(`tool_timeout_sec = ${studioMcpPolicy.tool_timeout_sec}`));
    assert.ok(!writtenConfig.includes(seatToken));
    assert.ok(!writtenConfig.includes(fakeProviderKey));

    const photoPath = join(cwd, 'prop.jpg');
    const outDir = join(cwd, 'out');
    await writeFile(photoPath, jpegPhoto);
    const runner = createSeatGen3dRunner({ seatsPath, fetch: fakeRelayFetch, now });
    const { result, stdout } = await callStudio({ cwd, runner }, photoPath, outDir, seatToken);
    assert.equal(result.isError, false);
    assert.equal(result.structuredContent.engine, 'meshy');
    assert.equal(result.structuredContent.source, 'seat');
    assert.equal(result.structuredContent.left, '$0.60');
    assert.equal(result.structuredContent.glb_path, join(outDir, 'prop.glb'));
    const glbBytes = await readFile(result.structuredContent.glb_path);
    assert.deepEqual(glbBytes, glb);
    assert.ok(!stdout.includes(fakeProviderKey));
    assert.ok(!glbBytes.includes(seatToken));
    assert.equal(relayRunCalls, 1);

    assert.deepEqual(await disconnectCodex('atelier', connectDeps), { restored: true, owners: [] });
    assert.deepEqual(await codexStatus(connectDeps), { status: 'disconnected' });
    assert.deepEqual(await readFile(path), original);

    // Edge 1: person's own table with the same key → server-key-taken (ko/en), config.toml untouched.
    const manual = Buffer.concat([original, Buffer.from(`\r\n${header}\r\ncommand = "manual.exe"\r\n`)]);
    await writeFile(path, manual);
    assert.deepEqual(await connectCodex('atelier', { ...connectDeps, locale: 'en' }), {
      ok: false, code: 'server-key-taken', message: connectRefusalMessage('server-key-taken', 'en'), owners: [],
    });
    assert.deepEqual(await connectCodex('atelier', { ...connectDeps, locale: 'ko' }), {
      ok: false, code: 'server-key-taken', message: connectRefusalMessage('server-key-taken', 'ko'), owners: [],
    });
    assert.deepEqual(await readFile(path), manual);

    // Edge 2: no seat → no-credit, 0 relay calls.
    const noSeatCallsBefore = relayRunCalls;
    const noSeatRunner = createSeatGen3dRunner({ seatsPath: emptySeatsPath, fetch: fakeRelayFetch, now });
    const noSeat = await callStudio({ cwd, runner: noSeatRunner, locale: 'ko' }, photoPath, outDir, seatToken);
    assert.equal(noSeat.result.isError, false);
    assert.equal(noSeat.result.structuredContent.code, 'no-credit');
    assert.equal(relayRunCalls, noSeatCallsBefore);

    // Edge 3: > 4 MiB photo → bad-image, 0 relay calls.
    const cap = computeGrantPolicy.jobs['image-to-3d-meshy'].max_image_bytes;
    const oversizePath = join(cwd, 'oversize.jpg');
    await writeFile(oversizePath, Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(cap + 1 - 4, 7)]));
    const oversizeCallsBefore = relayRunCalls;
    const oversize = await callStudio({ cwd, runner }, oversizePath, outDir, seatToken);
    assert.equal(oversize.result.isError, false);
    assert.equal(oversize.result.structuredContent.code, 'bad-image');
    assert.equal(relayRunCalls, oversizeCallsBefore);

    // Edge 4: only expired seat(s) with allowed job → seat-ended, 0 relay calls.
    const expiredCallsBefore = relayRunCalls;
    const expiredRunner = createSeatGen3dRunner({
      seatsPath,
      fetch: fakeRelayFetch,
      now: () => Date.parse('2027-01-05T00:00:00Z'),
    });
    const expired = await callStudio({ cwd, runner: expiredRunner, locale: 'ko' }, photoPath, outDir, seatToken);
    assert.equal(expired.result.isError, false);
    assert.equal(expired.result.structuredContent.code, 'seat-ended');
    assert.equal(relayRunCalls, expiredCallsBefore);
  });
}

export async function runStudioImage() {
  await studioFixture(async ({ cwd }) => {
    const seatsPath = seatsFile(cwd);
    const now = Date.parse('2027-01-04T01:00:00Z');
    const calls: string[] = [];
    const prompt = 'A blue paper crane';
    const fakeFetch = async (url: string, init?: RequestInit) => {
      calls.push(url);
      if (new Headers(init?.headers).get('authorization') !== `Bearer ${token}`) return new Response(null, { status: 401 });
      if (url === fakeRelayBase + '/v1/grant/me' && init?.method === 'GET') {
        return Response.json({ badge: { left: '$1.23' } });
      }
      assert.equal(init?.method, 'POST');
      assert.deepEqual(JSON.parse(String(init.body)), { prompt, size: '1536x1024' });
      return Response.json({ data: [{ b64_json: photo.toString('base64') }], usage: { cost: 0.039 } });
    };
    const call = async (time: number) => {
      const requests = [
        { id: 1, method: 'initialize' }, { method: 'notifications/initialized' },
        { id: 2, method: 'tools/list' },
        { id: 3, method: 'tools/call', params: { name: 'image', arguments: { prompt, width: 1536, height: 1024, out_dir: 'pictures' } } },
      ];
      let stdout = '';
      await serveStudioStdio(
        Readable.from(requests.map(request => JSON.stringify({ jsonrpc: '2.0', ...request }) + '\n')),
        new Writable({ write(chunk, _encoding, done) { stdout += chunk.toString(); done(); } }),
        { cwd, runner: createSeatGen3dRunner({ seatsPath }), imageRunner: createSeatImageRunner({ seatsPath, now: () => time, fetch: fakeFetch }) },
      );
      assert.ok(!stdout.includes(token));
      const [init, list, reply] = stdout.trim().split('\n').map(line => JSON.parse(line).result);
      assert.equal(init.serverInfo.name, studioMcpPolicy.server_key);
      const tool = list.tools.find((item: { name: string }) => item.name === 'image');
      assert.deepEqual(tool.inputSchema.required, ['prompt']);
      assert.deepEqual(Object.keys(tool.inputSchema.properties), ['prompt', 'width', 'height', 'out_dir']);
      return reply.structuredContent;
    };
    assert.equal((await call(now)).code, 'no-credit');
    assert.equal(calls.length, 0);
    await adoptSeat({
      relay: fakeRelayBase, grant: 'fixture', seat: 'student', token, from: 'class', jobs: [],
      until: '2027-01-04T14:59:59Z', redeemedAt: new Date(now).toISOString(),
      llm: { provider: 'fixture', envKey: '', profile: '', providerId: '', model: '' },
    }, seatsPath);
    assert.equal((await call(Date.parse('2027-01-05T00:00:00Z'))).code, 'seat-ended');
    assert.equal(calls.length, 0);
    const result = await call(now);
    assert.deepEqual(calls, [fakeRelayBase + '/llm/openai/v1/images', fakeRelayBase + '/v1/grant/me']);
    assert.equal(result.left, '$1.23');
    assert.ok(Number.isFinite(result.seconds) && result.seconds >= 0);
    assert.equal(result.png_path, join(await realpath(cwd), 'pictures', 'image.png'));
    assert.deepEqual(await readFile(result.png_path), photo);
  });
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'ATELIER-MCP-SURFACE-MIN',
    title: 'Codex connects, generates a GLB, and restores settings',
    async run({ recorder }) {
      await runStudioCore();
      recorder.event('studio-mcp.connected-run-restored', { engine: 'meshy', source: 'seat' });
      return { ok: true };
    },
  },
  {
    id: 'ATELIER-MCP-SURFACE-MIN-EDGES',
    title: 'Shared ownership, manual settings, and private refusals',
    async run({ recorder }) {
      await runStudioEdges();
      recorder.event('studio-mcp.edges-verified', { sharedBlock: true, bytesRestored: true, manualBlockPreserved: true });
      return { ok: true };
    },
  },
  {
    id: 'ATELIER-MCP-SURFACE-MIN-CONNECT',
    title: 'Atelier real kit connect, runGen3dOnSeat GLB, restore and edges',
    async run({ recorder }) {
      await runStudioConnectReal();
      recorder.event('studio-mcp.connect-real', {
        owner: 'atelier',
        engine: 'meshy',
        left: '$0.60',
        bytesRestored: true,
        serverKeyTaken: true,
        noCreditRelayCalls: 0,
        oversizeRelayCalls: 0,
        expiredSeatEnded: true,
      });
      return { ok: true };
    },
  },
  {
    id: 'ATELIER-STUDIO-MCP-IMAGE',
    title: 'Generate a workspace PNG on a class seat and read the remaining credit',
    async run({ recorder }) {
      await runStudioImage();
      recorder.event('studio-mcp.image', { png: true, left: '$1.23', refusedRelayCalls: 0 });
      return { ok: true };
    },
  },
];
