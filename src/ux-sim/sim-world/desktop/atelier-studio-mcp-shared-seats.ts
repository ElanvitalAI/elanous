import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import computeGrantPolicy from '../../../../graphs/policies/compute-grant.yaml';
import {
  createStudioEntryRunner, parseStudioEntryArgs, serveStudioStdio,
} from '../../../../apps/desktop/src/studio-mcp/entry.js';
import { adoptSeat, readSeats, redeemCode, seatsFile } from '../../../kit/compute-grant/client.js';
import { codexMcpStatePath } from '../../../kit/compute-grant/codex-mcp-setup.js';
import type { CodexSetupDeps } from '../../../kit/compute-grant/codex-setup.js';
import { parseGrantPolicy } from '../../../kit/compute-grant/policy.js';
import { meshyAdapter } from '../../../kit/compute-grant/providers.js';
import { makeGrantRelay } from '../../../kit/compute-grant/relay.js';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import {
  codexStatus, connectCodex, disconnectCodex, managedMarkers, studioMcpPolicy,
  type CodexConnectDeps,
} from '../../../kit/studio-mcp/connect.js';
import { createSeatImageRunner } from '../../../kit/studio-mcp/runner-image.js';
import type { SimWorldScenario } from '../types.js';
import { runSharedSeatsFailures } from './atelier-studio-mcp-shared-seats-failures.js';

const ORIGINAL = Buffer.from('\uFEFF# Codex shared-seats fixture\r\nmodel = "fixture"\r\n');
const HEADER = `[mcp_servers.${studioMcpPolicy.server_key}]`;
const FAKE_RELAY_BASE = 'http://relay.test';
const FAKE_PROVIDER_KEY = 'msy_SYNTHETIC_SHARED_SEATS_SIM_KEY_0123456789';
const ATELIER_IMAGE_TOKEN = 'egs_SYNTHETIC_SHARED_SEATS_IMAGE_TOKEN_01';
const GLB = Buffer.from('676c5446020000000c000000', 'hex');
const PNG_IMAGE = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jFTkAAAAASUVORK5CYII=', 'base64');
const JPEG_PHOTO = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(128, 7)]);

const shippedMeshyJob = computeGrantPolicy.jobs['image-to-3d-meshy'];
const meshyRunCostMicros = Math.round(shippedMeshyJob.usd_per_run * 1e6);
const meshyJobPolicy = parseGrantPolicy({
  relay: { redeem_per_peer_per_min: computeGrantPolicy.relay.redeem_per_peer_per_min },
  jobs: { 'image-to-3d-meshy': shippedMeshyJob },
});

function readManagedArgsFromConfig(config: string): string[] {
  const { startMarker, endMarker } = managedMarkers();
  const start = config.indexOf(startMarker);
  assert.ok(start >= 0, 'managed start marker missing');
  const end = config.indexOf(endMarker, start + startMarker.length);
  assert.ok(end > start, 'managed end marker missing');
  const body = config.slice(start + startMarker.length, end);
  const match = /^\s*args\s*=\s*(\[.*\])\s*$/m.exec(body);
  assert.ok(match?.[1], 'args line missing from managed block');
  return JSON.parse(match[1]) as string[];
}

export async function runSharedSeatsReal(universeRoot?: string) {
  const base = universeRoot ?? tmpdir();
  await mkdir(base, { recursive: true });
  const root = await mkdtemp(join(base, 'studio-shared-seats-'));
  try {
    const codexHome = join(root, 'Users', 'student', 'AppData', 'Local', 'Codex');
    const programsDir = join(root, 'Users', 'student', 'AppData', 'Local', 'Programs');
    await mkdir(codexHome, { recursive: true });
    await mkdir(programsDir, { recursive: true });

    const configPath = join(codexHome, 'config.toml');
    await writeFile(configPath, ORIGINAL);

    const desktopCommand = join(programsDir, 'elanous.exe');
    const atelierCommand = join(programsDir, 'atelier.exe');
    const desktopEntry = join(programsDir, 'elanous-resources', 'studio-mcp', 'entry.cjs');
    const atelierEntry = join(programsDir, 'atelier-resources', 'studio-mcp', 'entry.cjs');
    await writeFile(desktopCommand, '');
    await writeFile(atelierCommand, '');

    const kitDeps: CodexSetupDeps = {
      home: root,
      platform: 'win32',
      env: { CODEX_HOME: codexHome },
      protect: () => {},
    };

    const desktopSeats = seatsFile(join(root, 'desktop-user-data'));
    const atelierSeats = seatsFile(join(root, 'atelier-user-data'));

    let clock = Date.parse('2027-01-04T01:00:00Z');
    const now = () => clock;
    const store = new GrantStore(':memory:', () => new Date(now()));
    const meshyFetch = async (url: string, init: RequestInit): Promise<Response> => {
      const u = new URL(url);
      if (init.method === 'POST' && u.pathname === '/openapi/v1/image-to-3d') {
        return Response.json({ result: 'meshy-shared-1' }, { status: 202 });
      }
      if (u.pathname === '/openapi/v1/image-to-3d/meshy-shared-1') {
        return Response.json({
          id: 'meshy-shared-1',
          status: 'SUCCEEDED',
          model_urls: { glb: 'https://assets.meshy.test/meshy-shared-1/model.glb' },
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
      keyFor: async () => FAKE_PROVIDER_KEY,
      peer: () => 'p',
      record: () => {},
      now,
    });

    let relayRunCalls = 0;
    let imageRunCalls = 0;
    let imageBadgeCalls = 0;
    const fakeRelayFetch = async (url: string, init?: RequestInit) => {
      if (url === `${FAKE_RELAY_BASE}/llm/openai/v1/images` && init?.method === 'POST') {
        assert.equal(new Headers(init.headers).get('authorization'), `Bearer ${ATELIER_IMAGE_TOKEN}`);
        imageRunCalls++;
        return Response.json({ data: [{ b64_json: PNG_IMAGE.toString('base64') }], usage: { cost: 0.039 } });
      }
      if (url === `${FAKE_RELAY_BASE}/v1/grant/me` && init?.method === 'GET') {
        assert.equal(new Headers(init.headers).get('authorization'), `Bearer ${ATELIER_IMAGE_TOKEN}`);
        imageBadgeCalls++;
        return Response.json({ badge: { left: '$1.80' } });
      }
      if (url.startsWith(FAKE_RELAY_BASE)) {
        if (url.endsWith('/v1/grant/run')) relayRunCalls++;
        return relay.handle(new Request(url, init));
      }
      return new Response(GLB, { status: 200, headers: { 'content-type': 'model/gltf-binary' } });
    };

    const grant = store.createGrant({
      label: 'Class 3D Shared',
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

    // Both files exist, but only the second owner has redeemed a seat.
    await mkdir(dirname(desktopSeats), { recursive: true });
    await writeFile(desktopSeats, JSON.stringify({ seats: [], pending: [] }));
    const redeemed = await redeemCode(`${FAKE_RELAY_BASE}/g/${code}`, {
      install: 'install-atelier-shared',
      name: 'atelier',
      seatsPath: atelierSeats,
      fetch: fakeRelayFetch,
      want: ['credits'],
    });
    assert.equal(redeemed.ok, true);
    const seatToken = readSeats(atelierSeats)[0]!.token;
    await adoptSeat({
      relay: FAKE_RELAY_BASE,
      grant: 'grant-atelier-image',
      seat: 'seat-atelier-image',
      token: ATELIER_IMAGE_TOKEN,
      from: 'Class Image Shared',
      jobs: ['llm-key'],
      until: '2027-01-04T14:59:59.000Z',
      redeemedAt: '2027-01-04T00:00:00.000Z',
      llm: { provider: 'fixture', envKey: '', profile: '', providerId: '', model: '' },
    }, atelierSeats);

    const desktopDeps: CodexConnectDeps = {
      kitDeps, command: desktopCommand, entry: desktopEntry, seatsPath: desktopSeats,
    };
    const atelierDeps: CodexConnectDeps = {
      kitDeps, command: atelierCommand, entry: atelierEntry, seatsPath: atelierSeats,
    };

    // 1. Desktop registers first with its own (empty) seats path.
    assert.deepEqual(await connectCodex('elanous-desktop', desktopDeps), {
      ok: true, changed: true, owners: ['elanous-desktop'],
    });

    // 2. Atelier registers second with its seats path: desktop's command stays, both --seats appear in args.
    assert.deepEqual(await connectCodex('atelier', atelierDeps), {
      ok: true, changed: true, owners: ['elanous-desktop', 'atelier'],
    });
    assert.deepEqual(await codexStatus({ kitDeps }), {
      status: 'connected', activeOwner: 'elanous-desktop', owners: ['elanous-desktop', 'atelier'],
    });

    const configAfterBoth = await readFile(configPath, 'utf8');
    assert.equal(configAfterBoth.split(HEADER).length, 2);
    assert.ok(configAfterBoth.includes(`command = ${JSON.stringify(desktopCommand)}`));
    assert.ok(!configAfterBoth.includes(seatToken));
    assert.ok(!configAfterBoth.includes(ATELIER_IMAGE_TOKEN));
    assert.ok(!configAfterBoth.includes(FAKE_PROVIDER_KEY));

    const writtenArgs = readManagedArgsFromConfig(configAfterBoth);
    assert.deepEqual(writtenArgs, [desktopEntry, '--seats', desktopSeats, '--seats', atelierSeats]);

    // 3. Parse the written server args via real entry.ts and run tools/call gen3d and image over stdio.
    const { seatsPaths } = parseStudioEntryArgs(writtenArgs.slice(1));
    assert.deepEqual(seatsPaths, [desktopSeats, atelierSeats]);

    const photoPath = join(root, 'prop.jpg');
    const outDir = join(root, 'out');
    await writeFile(photoPath, JPEG_PHOTO);

    const runner = createStudioEntryRunner(seatsPaths, { fetch: fakeRelayFetch, now });
    const imageRunner = createSeatImageRunner({ seatsPaths, fetch: fakeRelayFetch, now });

    const requests = [
      { jsonrpc: '2.0', id: 1, method: 'initialize' },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'gen3d', arguments: { image_path: photoPath, out_dir: outDir } } },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'image', arguments: { prompt: 'paper lantern', width: 1536, height: 1024, out_dir: 'pictures' } } },
    ];
    let stdout = '';
    await serveStudioStdio(
      Readable.from(requests.map((r) => `${JSON.stringify(r)}\n`)),
      new Writable({ write(chunk, _enc, done) { stdout += chunk.toString(); done(); } }),
      { cwd: root, runner, imageRunner },
    );
    assert.ok(!stdout.includes(seatToken));
    assert.ok(!stdout.includes(ATELIER_IMAGE_TOKEN));
    assert.ok(!stdout.includes(FAKE_PROVIDER_KEY));
    const replies = stdout.trim().split('\n').map((line) => JSON.parse(line));
    assert.equal(replies.length, 3);
    const reply = replies[1].result as {
      isError: boolean;
      structuredContent: { glb_path: string; engine: string; source: string; left?: string };
    };
    assert.equal(reply.isError, false);
    assert.equal(reply.structuredContent.engine, 'meshy');
    assert.equal(reply.structuredContent.source, 'seat');
    assert.equal(reply.structuredContent.left, '$0.60');
    assert.equal(reply.structuredContent.glb_path, join(outDir, 'prop.glb'));
    assert.deepEqual(await readFile(reply.structuredContent.glb_path), GLB);
    assert.equal(relayRunCalls, 1);

    const imageReply = replies[2].result as {
      isError: boolean;
      structuredContent: { png_path: string; seconds: number; left?: string };
    };
    assert.equal(imageReply.isError, false);
    assert.equal(imageReply.structuredContent.left, '$1.80');
    assert.ok(Number.isFinite(imageReply.structuredContent.seconds) && imageReply.structuredContent.seconds >= 0);
    const pngBytes = await readFile(imageReply.structuredContent.png_path);
    assert.deepEqual(pngBytes, PNG_IMAGE);
    assert.ok(!pngBytes.includes(ATELIER_IMAGE_TOKEN));
    assert.equal(imageRunCalls, 1);
    assert.equal(imageBadgeCalls, 1);

    // 4. Desktop disconnects first → only desktop's --seats is removed; atelier's --seats remains.
    assert.deepEqual(await disconnectCodex('elanous-desktop', { kitDeps }), {
      restored: false, owners: ['atelier'],
    });
    const configAfterDesktopLeaves = await readFile(configPath, 'utf8');
    assert.equal(configAfterDesktopLeaves.split(HEADER).length, 2);
    assert.deepEqual(readManagedArgsFromConfig(configAfterDesktopLeaves), [desktopEntry, '--seats', atelierSeats]);

    // 5. Atelier disconnects last → config.toml restored byte-for-byte and sidecars removed.
    assert.deepEqual(await disconnectCodex('atelier', { kitDeps }), {
      restored: true, owners: [],
    });
    assert.deepEqual(await codexStatus({ kitDeps }), { status: 'disconnected' });
    assert.deepEqual(await readFile(configPath), ORIGINAL);
    const statePath = codexMcpStatePath(studioMcpPolicy.server_key, kitDeps);
    await assert.rejects(readFile(statePath));
    await assert.rejects(readFile(`${statePath.replace(/\.json$/, '')}.owners.json`));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'ATELIER-STUDIO-MCP-SHARED-SEATS',
    title: 'Desktop and Atelier share one elanous-studio server with per-owner --seats and byte-for-byte restore',
    async run({ universeRoot, recorder }) {
      await runSharedSeatsReal(universeRoot);
      await runSharedSeatsFailures();
      recorder.event('studio-mcp.shared-seats', {
        owners: ['elanous-desktop', 'atelier'],
        commandKept: true,
        atelierSeatUsed: true,
        atelierImageSeatUsed: true,
        bytesRestored: true,
      });
      return { ok: true };
    },
  },
];
