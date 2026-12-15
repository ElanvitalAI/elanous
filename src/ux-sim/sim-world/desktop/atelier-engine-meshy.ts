import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import pack from '../../../../graphs/policies/booth-studio-gen3d.yaml';
import strings from '../../../../graphs/policies/booth-studio-strings.yaml';
import { engineAvailability } from '../../../kit/atelier-gen3d/registry.js';
import gpuPolicy from '../../../../graphs/policies/runpod-mcp-gpu.yaml';
import { generateWithEngine } from '../../../../apps/desktop/src/booth-studio/gen3d-main.js';
import { initialStudioState, studioReducer } from '../../../../apps/desktop/src/booth-studio/booth-model.js';
import { createGen3dProp, gen3dEngineOptions, gen3dFallback, gen3dMeasurements, gen3dStatus, reduceGen3dProp } from '../../../../apps/desktop/src/booth-studio/gen3d-progress.js';
import { initialPropState, propPolicy, propReducer, propRenderPlan, readPropGlb } from '../../../../apps/desktop/src/booth-studio/gen3d-props.js';
import { fixtureGlb } from './atelier-engine-runpod.js';
import type { SimWorldScenario } from '../types.js';

const relay = 'https://relay.example.test';
const token = 'egs_meshy_synthetic_seat';
const key = 'synthetic_personal_meshy_key';
const filePath = pack.meshy.relay_files_prefix + 'run_meshy1';
const floor = { widthM: 3, depthM: 3 };
type Mode = 'success' | 'seat-cap-reached' | 'run-failed' | 'expired' | 'own-key' | 'key-with-seat' | 'runpod' | 'missing';
type Check = (name: string, actual: unknown, expected: unknown) => void;

async function exercise(mode: Mode, root: string, seed: number, check: Check) {
  const folder = await mkdtemp(join(root, 'meshy-'));
  try {
    const seatsPath = join(folder, 'seats.json');
    const photo = Buffer.from(`synthetic-photo-${seed}`);
    const job = mode === 'runpod' ? 'image-to-3d' : pack.meshy.seat_job;
    if (mode !== 'own-key' && mode !== 'missing') await writeFile(seatsPath, JSON.stringify({ seats: [{
      relay, token, seat: 'seat_1', grant: 'grant_1', from: 'Fixture',
      jobs: [job], until: '2027-01-01T00:00:00Z',
    }] }));
    let debits = 0;
    let downloads = 0;
    let submitted = 0;
    const opts = {
      seatsPath, policy: gpuPolicy, now: () => new Date('2026-12-14T00:00:00Z'),
      readSecret: async () => (mode === 'own-key' || mode === 'key-with-seat') ? key : null,
      outPath: (stage: string) => join(folder, stage + '.glb'),
      fetch: Object.assign(async (url: string | URL | Request, init?: RequestInit) => {
        const req = new Request(url, init);
        const { origin, pathname } = new URL(req.url);
        if (origin !== relay || req.headers.get('authorization') !== `Bearer ${token}`) throw new Error('Unexpected relay request');
        if (pathname === filePath && req.method === 'GET') {
          downloads++;
          return mode === 'expired' ? new Response(null, { status: 410 }) : new Response(new Uint8Array(fixtureGlb()));
        }
        if (pathname !== '/v1/grant/run' || req.method !== 'POST') throw new Error('Unexpected relay path');
        submitted++;
        const body = await req.json();
        check('granted job', body.job, job);
        check('one photo', body.input[mode === 'runpod' ? 'image_b64' : 'image'], photo.toString('base64'));
        if (mode === 'seat-cap-reached' || mode === 'run-failed') {
          return Response.json({ error: { code: mode, message: key } }, { status: mode === 'seat-cap-reached' ? 402 : 502 });
        }
        debits++;
        return Response.json({ ok: true, cost: '$0.04', output: {
          taskId: 'mesh-task', modelUrl: relay + filePath, thumbnailUrl: null, format: 'glb',
        } });
      }, { preconnect() {} }),
    };

    const availability = await engineAvailability(opts);
    const choice = gen3dEngineOptions(availability).find(option => option.id === 'meshy');
    const meshSeat = mode !== 'runpod' && mode !== 'own-key' && mode !== 'missing';
    check('Meshy picker availability', choice?.available, meshSeat);
    check('Meshy picker connect label', choice?.connectKey ? strings.locales.en[choice.connectKey] : null,
      meshSeat ? null : 'Connect {engine}');
    const selected = mode === 'success' || mode === 'own-key' ? choice?.id : undefined;
    let progress = createGen3dProp('fixture', 0);
    check('photo card before conversion', progress.stage, 'card');
    const stages: string[] = [];
    const result = await generateWithEngine(photo, opts, new AbortController().signal, update => {
      stages.push(update.type);
      progress = reduceGen3dProp(progress, 'fixture', update, 0);
      if (meshSeat && update.type === 'preview-failed') {
        check('progress line starts with the Meshy policy ETA', gen3dStatus(progress, 0),
          { key: 'status.gen3dQualityWait', seconds: pack.meshy.eta_s });
      }
    }, selected);
    const files = (await readdir(folder)).filter(name => name.endsWith('.glb'));
    check('key absent from state and seat file', JSON.stringify({ availability, result }).includes(key)
      || (await readFile(seatsPath, 'utf8').catch(() => '')).includes(key), false);

    if (mode === 'success' || mode === 'key-with-seat' || mode === 'runpod') {
      const expectedStages = mode === 'runpod' ? ['preview', 'quality'] : ['quality'];
      check('each engine publishes and charges for its configured stages', [stages, submitted, debits, downloads],
        [mode === 'runpod' ? ['preview-ready', 'quality-ready'] : ['preview-failed', 'quality-ready'],
          expectedStages.length, expectedStages.length, expectedStages.length]);
      check('written GLBs', files.sort(), expectedStages.map(stage => stage + '.glb').sort());
      check('desktop generation finished', result.status, 'finished');
      check('quality state', progress.stage, 'quality');
      const bytes = progress.bytes;
      if (!bytes) return;
      const loaded = await readPropGlb(new File([new Uint8Array(bytes)], 'fixture.glb'));
      check('GLB admitted', loaded.ok, true);
      if (!loaded.ok) return;
      const payload = Buffer.from(loaded.bytes);
      // Source: glTF 2.0 JSON chunk layout. The fixture contains one POSITION accessor.
      const { accessors: [bounds] } = JSON.parse(payload.toString('utf8', 20, 20 + payload.readUInt32LE(12)));
      const dimensions = gen3dMeasurements(bounds, propPolicy.defaultHeightM);
      check('user confirms dimensions in metres', dimensions, { heightM: 1, widthM: 1, depthM: 0.5 });
      const placed = propReducer(initialPropState(), {
        type: 'add', id: 'fixture', name: 'fixture.glb', faces: 1, bounds, heightM: dimensions.heightM,
      }, floor);
      const placement = propRenderPlan(placed.state, floor)[0];
      check('placed at confirmed scale on the floor', [placement?.scale, placement?.y], [2, 0.5]);
      return;
    }

    const reason = mode === 'seat-cap-reached' ? 'budget' : mode === 'own-key' ? 'setup' : mode === 'missing' ? 'connect' : 'provider';
    check('failure reason', 'reason' in result ? result.reason : null, reason);
    check('no stages, bytes or GLB on failure', [stages.filter(stage => stage.endsWith('-ready')), progress.bytes ?? null, files], [[], null, []]);
    check('no charge retry', [submitted, downloads, debits], mode === 'expired' ? [1, 1, 1] : (mode === 'own-key' || mode === 'missing') ? [0, 0, 0] : [1, 0, 0]);
    let studio = initialStudioState();
    const panelId = Object.keys(studio.panels)[0]!;
    studio = studioReducer(studio, { type: 'select-panel', panelId });
    studio = studioReducer(studio, { type: 'add-asset', asset: { id: 'photo', name: 'fixture.png', widthPx: 32, heightPx: 16 } });
    const fallback = gen3dFallback('reason' in result ? result.reason : undefined, studio.selectedPanel, 'photo',
      'line' in result ? result.line : undefined);
    if (fallback.assignment) studio = studioReducer(studio, fallback.assignment);
    check('photo assigned to the selected wall', studio.panels[panelId]?.assetId, 'photo');
    const line = fallback.key;
    check('localized guidance', line, {
      'seat-cap-reached': 'status.gen3dBudget', 'run-failed': 'status.gen3dFallback',
      missing: 'status.gen3dPhotoConnect', expired: 'status.gen3dMeshyExpired', 'own-key': 'status.gen3dMeshySetup',
    }[mode]);
    check('guidance in both languages', Object.values(strings.locales).every(locale => typeof locale === 'object' && locale !== null && Object.hasOwn(locale, line)), true);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

const scenes: Array<{ id: string; title: string; modes: Mode[] }> = [
  { id: 'ATELIER-ENGINE-MESHY', title: 'Meshy through a class seat and measured placement', modes: ['success', 'runpod'] },
  { id: 'ATELIER-ENGINE-MESHY-EDGES', title: 'Photo fallback for Meshy failures', modes: ['seat-cap-reached', 'run-failed', 'expired', 'own-key', 'key-with-seat', 'missing'] },
];

export const simWorldScenarios: readonly SimWorldScenario[] = scenes.map(({ id, title, modes }) => ({
  id, title,
  async run(ctx) {
    const failures: string[] = [];
    for (const mode of modes) {
      await exercise(mode, ctx.universeRoot, ctx.seed, (name, actual, expected) => {
        ctx.recorder.event('desktop.check', { mode, name, actual, expected });
        if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${mode}/${name}: ${JSON.stringify(actual)}`);
      });
    }
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}));
