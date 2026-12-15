import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import { handleGen3dStart } from '../../../../apps/desktop/src/booth-studio/gen3d-main.js';
import { createGen3dProp, gen3dMeasurements, gen3dStatus, handleGen3dConfirm, handleGen3dGenerate, reduceGen3dProp } from '../../../../apps/desktop/src/booth-studio/gen3d-progress.js';
import { initialPropState, propPolicy, propRenderPlan, readPropGlb } from '../../../../apps/desktop/src/booth-studio/gen3d-props.js';
import { initialStudioState } from '../../../../apps/desktop/src/booth-studio/booth-model.js';
import { t } from '../../../../apps/desktop/src/booth-studio/booth-strings.js';
import type { SimWorldScenario } from '../types.js';
import { runpodEngine } from '../../../kit/atelier-gen3d/runpod.js';
import gpuPolicy from '../../../../graphs/policies/runpod-mcp-gpu.yaml';

const relay = 'https://relay.example.test';
const provider = new URL(gpuPolicy.serverlessUrl);
const token = 'egs_atelier_synthetic_token';
const runPath = '/v1/grant/run';
const filePath = '/v1/grant/files/run_1';
const bounds = { min: [0, -0.25, 0], max: [0.5, 0.25, 0.25] } as const; // Source: synthetic triangle bounds in metres

export function fixtureGlb(name = 'fixture'): Buffer {
  // Source: glTF 2.0 GLB container layout and a single triangle with the bounds above
  const positions = Buffer.from(new Float32Array([0, -0.25, 0, 0.5, 0.25, 0, 0, 0, 0.25]).buffer);
  const json = JSON.stringify({
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0, name }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', ...bounds }],
    bufferViews: [{ buffer: 0, byteLength: positions.length }], buffers: [{ byteLength: positions.length }],
  });
  const padded = Buffer.from(json.padEnd(Math.ceil(json.length / 4) * 4));
  const bytes = Buffer.alloc(28 + padded.length + positions.length);
  bytes.write('glTF');
  bytes.writeUInt32LE(2, 4);
  bytes.writeUInt32LE(bytes.length, 8);
  bytes.writeUInt32LE(padded.length, 12);
  bytes.writeUInt32LE(0x4e4f534a, 16);
  padded.copy(bytes, 20);
  bytes.writeUInt32LE(positions.length, 20 + padded.length);
  bytes.writeUInt32LE(0x004e4942, 24 + padded.length);
  positions.copy(bytes, 28 + padded.length);
  return bytes;
}

type Mode = 'success' | 'missing' | 'budget-exhausted' | 'provider-failed' | 'preview-failed' | 'quality-failed';
type Check = (name: string, actual: unknown, expected: unknown) => void;

async function exercise(mode: Mode, root: string, seed: number, check: Check) {
  const folder = await mkdtemp(join(root, 'atelier-engine-'));
  try {
    const photo = Buffer.from(`synthetic-photo-${seed}`);
    const seatsPath = join(folder, 'seats.json');
    if (mode !== 'missing') await writeFile(seatsPath, JSON.stringify({ pending: [], seats: [{
      relay, token, seat: 'seat_1', grant: 'grant_1', from: 'Fixture', jobs: ['image-to-3d'],
      until: '2027-01-01T00:00:00Z', redeemedAt: '2026-12-14T00:00:00Z',
    }] }));
    const submits: unknown[] = [];
    const timeline: string[] = [];
    let debits = 0;
    let stored: Buffer | undefined;
    const fakeProvider = async (request: Request) => {
      check('provider origin', new URL(request.url).origin, provider.origin);
      const { input } = await request.json() as { input: { image_b64: string; model: string } };
      submits.push(input);
      timeline.push(`submit:${input.model}`);
      return mode === 'provider-failed' || mode === `${input.model}-failed` ? Response.json({ status: 'FAILED' })
        : Response.json({ status: 'COMPLETED', output: { glb_gz_b64: gzipSync(fixtureGlb(input.model)).toString('base64') } });
    };
    const fetch = Object.assign(async (url: string | URL | Request, init?: RequestInit) => {
      const req = new Request(url, init);
      const { origin, pathname } = new URL(req.url);
      if (origin !== relay || req.headers.get('authorization') !== `Bearer ${token}`) throw new Error('Unexpected relay request');
      if (pathname === filePath && stored) return new Response(new Uint8Array(stored));
      if (pathname !== runPath) throw new Error('Unexpected relay path');
      const { job, input } = await req.json() as { job: string; input: { image_b64: string; model: string } };
      check('job allow list', job, 'image-to-3d');
      if (mode === 'budget-exhausted') return Response.json({ error: { code: mode } }, { status: 402 });
      const providerResult = await fakeProvider(new Request(new URL('fixture/runsync', provider), {
        method: 'POST', body: JSON.stringify({ input }),
      }));
      const result = await providerResult.json() as { status: string; output?: { glb_gz_b64: string } };
      if (!result.output) return Response.json({ error: { code: 'upstream-failed' } }, { status: 502 });
      stored = gunzipSync(Buffer.from(result.output.glb_gz_b64, 'base64'));
      debits++;
      return Response.json({ ok: true, cost: input.model === 'preview' ? '$0.001' : '$0.04', output: { modelUrl: relay + filePath } });
    }, { preconnect: () => {} });

    const initial = initialStudioState();
    const panelId = Object.keys(initial.panels)[0]!;
    const studio = {
      ...initial, selectedPanel: panelId,
      assets: [{ id: 'photo', name: 'fixture.png', widthPx: 32, heightPx: 16 }],
    };
    const requestId = 'fixture';
    const events: string[] = [];
    let progress = createGen3dProp(requestId, 0);
    check('initial photo preview', progress.stage, 'card');
    const fallback = await handleGen3dGenerate(studio.selectedPanel, {
      start: () => handleGen3dStart(requestId, photo, {
        seatsPath, policy: gpuPolicy, fetch, now: () => new Date('2026-12-14T00:00:00Z'),
        outPath: stage => join(folder, `${stage}.glb`),
        onEvent: event => { if (event.kind === 'source') events.push(event.source); },
      }, new AbortController().signal, (id, update) => {
        timeline.push(update.type);
        progress = reduceGen3dProp(progress, id, update, 0);
      }),
      flushProgress: async () => {},
      hasModel: () => Boolean(progress.bytes),
      fallbackAsset: async () => studio.assets[0]?.id,
      studio: () => studio,
    });
    const files = (await readdir(folder)).filter(name => name.endsWith('.glb')).sort();
    if (mode !== 'missing') check('automatically picked the RunPod seat for both stages', events, mode === 'budget-exhausted' ? ['seat'] : ['seat', 'seat']);
    const keepsModel = mode === 'success' || mode === 'preview-failed' || mode === 'quality-failed';
    if (keepsModel) {
      const preview = mode !== 'preview-failed';
      const quality = mode !== 'quality-failed';
      const finalStage = quality ? 'quality' : 'preview';
      check('two ordered stages with progress before the next submission', timeline, [
        'submit:preview', preview ? 'preview-ready' : 'preview-failed',
        'submit:quality', quality ? 'quality-ready' : 'quality-failed',
      ]);
      check('same photo submitted for preview then quality', submits,
        ['preview', 'quality'].map(model => ({ image_b64: photo.toString('base64'), model })));
      check('seat debits and GLB files', [debits, files],
        mode === 'success' ? [2, ['preview.glb', 'quality.glb']] : [1, [`${finalStage}.glb`]]);
      check('model retained instead of falling back', fallback, null);
      check('final stage and status', [progress.stage, gen3dStatus(progress, 0).key],
        [finalStage, quality ? 'status.gen3dQuality' : 'status.gen3dKeepPreview']);
      const glb = await readPropGlb(new File(progress.bytes ? [new Uint8Array(progress.bytes)] : [], 'fixture.glb'));
      check('valid GLB admission', glb.ok, true);
      if (!glb.ok) return;
      const payload = Buffer.from(glb.bytes);
      check('GLB bytes match the final stage', payload.equals(fixtureGlb(finalStage)), true);
      const { accessors: [measured] } = JSON.parse(payload.toString('utf8', 20, 20 + payload.readUInt32LE(12))) as { accessors: [typeof bounds] }; // Source: glTF 2.0 GLB JSON chunk
      const dimensions = gen3dMeasurements(measured, propPolicy.defaultHeightM);
      check('confirmed metres', dimensions, { heightM: 1, widthM: 1, depthM: 0.5 });
      const placed = handleGen3dConfirm(initialPropState(), studio.dims, {
        id: requestId, name: 'fixture.glb', faces: 1, bounds: measured,
      }, dimensions.heightM);
      check('confirmed booth prop', placed.state.props.map(prop => [prop.id, prop.heightM]), [[requestId, 1]]);
      const plan = propRenderPlan(placed.state, studio.dims)[0];
      check('placed on the floor at scale', [plan?.scale, plan?.y], [2, 0.5]);
      return;
    }
    check('no GLB', [files, progress.bytes ?? null, debits], [[], null, 0]);
    check('photo attached to selected wall', fallback?.state.panels[panelId]?.assetId, 'photo');
    check('localized next action', fallback && t('en', fallback.key), mode === 'missing'
      ? 'Photo on the wall. Add a class code or your own key in Settings › Engines & keys.'
      : mode === 'budget-exhausted'
        ? 'Class credit exhausted. Photo on the wall. Add a class code or your own key in Settings › Engines & keys.'
        : '3D generation failed. Photo on the wall. Add a class code or your own key in Settings › Engines & keys.');
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

const existingScenarios: readonly SimWorldScenario[] = [
  { id: 'ATELIER-ENGINE-RUNPOD', title: 'RunPod through a class seat', modes: ['success'] },
  { id: 'ATELIER-ENGINE-RUNPOD-EDGES', title: 'Photo on the wall when 3D is unavailable', modes: ['missing', 'budget-exhausted', 'provider-failed', 'preview-failed', 'quality-failed'] },
].map(({ id, title, modes }) => ({
  id, title,
  async run(ctx) {
    const failures: string[] = [];
    for (const mode of modes as Mode[]) {
      await exercise(mode, ctx.universeRoot, ctx.seed, (name, actual, expected) => {
        ctx.recorder.event('desktop.check', { mode, name, actual, expected });
        if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${mode}/${name}: ${JSON.stringify(actual)}`);
      });
    }
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}));

const holdMicros = 233_400; // Source: classroom relay fixture at the mission's quoted hold
const coldMs = 410_000; // Source: mission cold-start fixture in milliseconds
const defaultTimeoutMs = 660_000; // Source: mission's 600 s job plus 60 s margin
const responseMaxSeconds = 650; // Source: synthetic job response with a raised deadline

export async function exerciseSeatCeiling(root: string, seed: number, check: Check) {
  const folder = await mkdtemp(join(root, 'atelier-seat-ceiling-'));
  try {
    const seatsPath = join(folder, 'seats.json');
    const job = 'image-to-3d';
    const epoch = Date.parse('2026-12-14T00:00:00Z');
    await writeFile(seatsPath, JSON.stringify({ pending: [], seats: [{
      relay, token, seat: 'seat_1', grant: 'grant_1', from: 'Fixture', jobs: [job],
      until: '2027-01-01T00:00:00Z', redeemedAt: new Date(epoch).toISOString(),
    }] }));
    const cases = [
      { cap: 300_000, holds: false, submissions: ['preview', 'quality'], result: 'budget' },
      { cap: 300_000, holds: true, submissions: ['preview'], result: 'budget' },
      { cap: 600_000, holds: false, submissions: ['preview', 'quality'], result: 'quality', maxSeconds: responseMaxSeconds },
    ]; // Source: mission holds and classroom seat limits in micro-USD
    for (const scenario of cases) {
      const deadlines: { duration: number; at: number; controller: AbortController }[] = [];
      const submissions: string[] = [];
      const stages: string[] = [];
      let elapsed = 0;
      let leftMicros = scenario.cap;
      let model = '';
      const photo = Buffer.from(`seat-ceiling-photo-${seed}`);
      const engine = runpodEngine({
        policy: gpuPolicy, seatsPath, now: () => new Date(epoch + elapsed),
        outPath: stage => join(folder, stage + '.glb'),
        timeoutSignal(duration) {
          const controller = new AbortController();
          deadlines.push({ duration, at: elapsed + duration, controller });
          return controller.signal;
        },
        fetch: Object.assign(async (url: string | URL | Request, init?: RequestInit) => {
          const request = new Request(url, init);
          const { origin, pathname } = new URL(request.url);
          if (origin !== relay || request.headers.get('authorization') !== `Bearer ${token}`) throw new Error('Unexpected relay');
          if (pathname === filePath) return new Response(new Uint8Array(fixtureGlb(model)));
          if (pathname !== runPath) throw new Error('Unexpected route');
          const body = await request.json() as { job: string; input: { model: string; image_b64: string } };
          check('correct job and original photo', [body.job, body.input.image_b64], [job, photo.toString('base64')]);
          model = body.input.model;
          submissions.push(model);
          if (leftMicros < holdMicros) return Response.json({ error: { code: 'seat-cap-reached' } }, { status: 402 });
          if (model === 'preview') {
            elapsed += coldMs;
            for (const deadline of deadlines) if (elapsed >= deadline.at) deadline.controller.abort();
            if (request.signal.aborted) throw request.signal.reason;
          }
          leftMicros -= holdMicros;
          return Response.json({ ok: true, cost: '$0.2334', output: { modelUrl: relay + filePath },
            max_seconds: scenario.maxSeconds,
            badge: { leftMicros, ...(scenario.holds ? { holds: { [job]: holdMicros } } : {}) } });
        }, { preconnect: () => {} }),
      });
      const result = await engine.generate(photo, { refHeightM: propPolicy.defaultHeightM }, {
        signal: new AbortController().signal, onStage: asset => stages.push(asset.stage),
      });
      check('seat submissions', submissions, scenario.submissions);
      check('budget or final stage', result.ok ? result.stage : result.reason, scenario.result);
      check('completed models', stages, scenario.result === 'budget' ? ['preview'] : ['preview', 'quality']);
      check('cold preview elapsed', elapsed, coldMs);
      check('preview deadline uses default policy', deadlines[0]?.duration, defaultTimeoutMs);
      if (scenario.result === 'quality') {
        check('quality deadline uses relay job response and margin', deadlines[1]?.duration, 710_000); // Source: 650 s response plus 60 s margin
      }
    }
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

export const seatCeilingScenario: SimWorldScenario = {
  id: 'ATELIER-GEN3D-SEAT-CEILING',
  title: 'RunPod seat admission and cold start',
  async run(ctx) {
    const failures: string[] = [];
    await exerciseSeatCeiling(ctx.universeRoot, ctx.seed, (name, actual, expected) => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: ${JSON.stringify(actual)}`);
    });
    // Exercise the existing renderer's wall-photo path when the relay refuses admission before any model.
    await exercise('budget-exhausted', ctx.universeRoot, ctx.seed, (name, actual, expected) => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: ${JSON.stringify(actual)}`);
    });
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
};

export const simWorldScenarios = [...existingScenarios, seatCeilingScenario];
