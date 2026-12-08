// BOOTH-STUDIO-GPU-SOURCE — Booth Studio photo-to-3D: own key or granted seat within $0.10, CPU fallback
// (SIMKIT 내부 문서 `SIMKIT` §4). run() drives the REAL route code (src/kit/booth-studio-gpu/convert.ts)
// against fake devices in ctx.universeRoot and checks each done-when line against independent literals.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { convertPhotoTo3d, glbBytes, type RouteEvent } from '../../../kit/booth-studio-gpu/convert.js';
import type { SeatEntry } from '../../../kit/compute-grant/client.js';

const PHOTO = Buffer.from('sim-photo-one-booth-prop', 'utf8');

function writeSeats(path: string, seats: SeatEntry[]): void {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, `${JSON.stringify({ seats, pending: [] }, null, 2)}\n`);
}

function seatEntry(untilMs: number): SeatEntry {
  return {
    relay: 'http://relay.test', grant: 'grant-1', seat: 'seat-1',
    token: 'egs_t000000000000000000000000000000000',
    from: 'Owner', jobs: ['image-to-3d'],
    until: new Date(untilMs).toISOString(),
    redeemedAt: new Date(untilMs - 86_400_000).toISOString(),
  };
}

/** A valid GLB the fake model host serves — same container the real provider returns. */
function remoteGlb(): Buffer {
  const json = Buffer.from('{"asset":{"version":"2.0"},"scene":0,"scenes":[{"nodes":[0]}],"nodes":[{"mesh":0}],"meshes":[{"primitives":[{"attributes":{"POSITION":0}}]}],"accessors":[{"bufferView":0,"componentType":5126,"count":1,"type":"VEC3"}],"bufferViews":[{"buffer":0,"byteOffset":0,"byteLength":96}],"buffers":[{"byteLength":96}]}', 'utf8');
  const jsonPad = (4 - (json.length % 4)) % 4;
  const total = 12 + 8 + json.length + jsonPad + 8 + 96;
  const buf = Buffer.alloc(total);
  buf.writeUInt32LE(0x46546c67, 0);
  buf.writeUInt32LE(2, 4);
  buf.writeUInt32LE(total, 8);
  buf.writeUInt32LE(json.length + jsonPad, 12);
  buf.writeUInt32LE(0x4e4f534a, 16);
  json.copy(buf, 20);
  const binOffset = 20 + json.length + jsonPad;
  buf.writeUInt32LE(96, binOffset);
  buf.writeUInt32LE(0x004e4942, binOffset + 4);
  return buf;
}

/** The fake device tier inside the scenario universe: the seat relay's /v1/grant/run and the model host. */
function fakeRemote(glb: Buffer, cost: string): typeof globalThis.fetch {
  return Object.assign(async (url: string | URL | Request) => {
    const href = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
    if (href.includes('/v1/grant/run')) {
      return new Response(JSON.stringify({ ok: true, job: 'image-to-3d', output: { modelUrl: 'https://models.example.test/prop.glb', format: 'glb' }, cost, left: '$0.97', seconds: 36 }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(new Uint8Array(glb), { status: 200, headers: { 'content-type': 'model/gltf-binary' } });
  }, { preconnect: () => {} });
}

const SIM_POLICY = {
  mcpUrl: 'https://mcp.example.test/', serverlessUrl: 'https://jobs.example.test/v2/',
  gpuPool: 'synthetic-pool', gpuType: 'synthetic-gpu', model: 'synthetic-model',
  secretRef: 'test-key', idleSeconds: 5, pollMs: 100, requestMs: 1000,
};
const SIM_APPROVAL = {
  line: 'synthetic-approval', endpoint: 'synthetic-endpoint', workerImage: 'synthetic-worker',
  maxSeconds: 60, startupSeconds: 60, maxMicros: 100_000, microsPerSecond: 100,
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'BOOTH-STUDIO-GPU-SOURCE',
    title: "Booth Studio photo-to-3D: own key or granted seat within $0.10, CPU fallback",
    async run(ctx) {
      const universe = ctx.universeRoot;
      const fail = (diff: string, reason: string) => ({ ok: false as const, diff, reason });

      // Done-when 1: 사진 1장 → 3D 1개가 좌석으로 (≤ $0.10) — the seat route writes one GLB within the ceiling.
      const seatOut = join(universe, 'seat', 'prop.glb');
      const seatSeats = join(universe, 'seat', 'seats.json');
      writeSeats(seatSeats, [seatEntry(Date.now() + 90 * 86_400_000)]);
      const seatEvents: RouteEvent[] = [];
      const seatResult = await convertPhotoTo3d(PHOTO, {
        outPath: seatOut, seatsPath: seatSeats, policy: SIM_POLICY, approval: SIM_APPROVAL,
        fetch: fakeRemote(remoteGlb(), '$0.03'), onEvent: (e) => seatEvents.push(e),
      });
      if (!seatResult.ok || seatResult.source !== 'seat') {
        return fail(`seat route did not convert: ${JSON.stringify({ ok: seatResult.ok, source: seatResult.source })}`, 'seat-route-failed');
      }
      const seatGlb = readFileSync(seatOut);
      if (!glbBytes(seatGlb) || seatGlb.length !== remoteGlb().length) {
        return fail('seat route did not write one GLB 3D asset', 'seat-glb-missing');
      }
      if (seatResult.costMicros !== 30_000 || seatResult.costMicros > 100_000) {
        return fail(`seat cost ${seatResult.costMicros} not within the $0.10 ceiling`, 'seat-cost-over-ceiling');
      }
      if (!seatEvents.some((e) => e.kind === 'converted' && e.source === 'seat')) {
        return fail('no converted event for the seat route', 'seat-event-missing');
      }

      // Done-when 2: 좌석 없으면 CPU 폴백 — no live seat (expired) ⇒ the CPU route still produces one 3D asset.
      const cpuOut = join(universe, 'cpu-fallback', 'prop.glb');
      const cpuSeats = join(universe, 'cpu-fallback', 'seats.json');
      writeSeats(cpuSeats, [seatEntry(Date.now() - 86_400_000)]);
      const cpuEvents: RouteEvent[] = [];
      const cpuResult = await convertPhotoTo3d(PHOTO, {
        outPath: cpuOut, seatsPath: cpuSeats, policy: SIM_POLICY, approval: SIM_APPROVAL,
        fetch: fakeRemote(remoteGlb(), '$0.03'), onEvent: (e) => cpuEvents.push(e),
      });
      if (!cpuResult.ok || cpuResult.source !== 'cpu') {
        return fail(`CPU fallback did not convert: ${JSON.stringify({ ok: cpuResult.ok, source: cpuResult.source })}`, 'cpu-fallback-failed');
      }
      const cpuGlb = readFileSync(cpuOut);
      if (!glbBytes(cpuGlb)) {
        return fail('CPU fallback did not write one GLB 3D asset', 'cpu-glb-missing');
      }
      if (cpuResult.costMicros !== 0) {
        return fail(`CPU fallback cost ${cpuResult.costMicros} is not 0`, 'cpu-cost-not-zero');
      }
      if (!cpuEvents.some((e) => e.kind === 'fallback' && e.reason === 'no-seat')) {
        return fail('no no-seat fallback event before the CPU route', 'cpu-event-missing');
      }

      ctx.recorder.event('seat-route', { source: seatResult.source, costMicros: seatResult.costMicros, glbBytes: seatGlb.length });
      ctx.recorder.event('cpu-fallback', { source: cpuResult.source, costMicros: cpuResult.costMicros, glbBytes: cpuGlb.length });
      ctx.recorder.step('seat-within-ceiling', 1);
      ctx.recorder.step('cpu-fallback-one-glb', 1);
      ctx.recorder.event('simkit.metric', { name: 'booth_studio_conversions', value: 2 });
      return { ok: true };
    },
  },
];
