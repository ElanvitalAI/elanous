import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { boothStudioPolicy } from '../../../../apps/desktop/src/booth-studio/booth-model.js';
import { t } from '../../../../apps/desktop/src/booth-studio/booth-strings.js';
import { higgsfieldTourEngine } from '../../../../apps/desktop/src/booth-studio/booth-studio-window.js';
import { cameraPathPrompt, generateTour, tourExportList, tourPolicy } from '../../../../apps/desktop/src/booth-studio/tour-video.js';
import { HiggsfieldAuth, loadHiggsfieldPolicy } from '../../../kit/higgsfield/auth.js';
import type { SimWorldScenario } from '../types.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1sAAAAASUVORK5CYII=', 'base64');
const mp4 = Buffer.from('00000018667479706d703432000000006d70343269736f6d', 'hex');

export const simWorldScenarios: readonly SimWorldScenario[] = [false, true].map(edges => ({
  id: edges ? 'PAVILION-TOUR-VIDEO-EDGES' : 'PAVILION-TOUR-VIDEO',
  title: edges ? 'Tour video fallback and failure' : 'Render and save a tour video',
  async run(ctx) {
    const projectDir = await mkdtemp(join(tmpdir(), 'pavilion-tour-'));
    const key = `fixture-key-${ctx.seed}`;
    const policy = loadHiggsfieldPolicy();
    // The fixture models a provider that accepts 12s. The default API model accepts 10s and 15s.
    const model = edges ? policy : { ...policy, video: { ...policy.video, durations: [...tourPolicy.durations] } };
    const media = 'https://media.test.invalid';
    let submits = 0;
    let duration: number | undefined;
    let uploaded = false;
    const auth = new HiggsfieldAuth({
      policy: model,
      keyStore: { get: async () => key, set: async () => {} },
      fetch: async (url, init) => {
        const authorization = new Headers(init.headers).get('authorization');
        if (url.origin === media && !authorization) {
          if (url.pathname === '/upload' && init.body instanceof Blob && init.method === 'PUT') {
            uploaded = Buffer.from(await init.body.arrayBuffer()).equals(png);
            return new Response();
          }
          if (url.pathname === '/tour') return new Response(mp4);
        }
        if (url.origin === model.apiBase && authorization === `Key ${key}`) {
          if (url.pathname === model.uploadPath) {
            return Response.json({ upload_url: `${media}/upload`, public_url: `${media}/input.png` });
          }
          if (url.pathname === model.video.path && init.method === 'POST') {
            const input = JSON.parse(String(init.body));
            if (uploaded && input.image_url === `${media}/input.png` && input.prompt === cameraPathPrompt()) {
              submits++;
              duration = input.duration;
              return edges ? new Response(key, { status: 500 })
                : Response.json({ status: 'completed', video: { url: `${media}/tour` } });
            }
          }
        }
        return new Response(null, { status: 400 });
      },
    });
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(name);
    };
    try {
      const renders = boothStudioPolicy().export.views.map(view => ({
        view, name: `${view}.png`, data: new Blob([png], { type: tourPolicy.imageType }),
      }));
      const log: unknown[] = [];
      const engine = higgsfieldTourEngine(auth, projectDir, event => log.push(event));
      if (edges) {
        const fallback = await generateTour({ renders, requested: 12, resolve: async () => undefined });
        check('unavailable engine', fallback.status, 'fallback');
        check('fallback on screen', t('ko', `tour.${fallback.status}`), '영상 엔진이 없어 렌더 PNG 3장으로 대신합니다.');
        const files = tourExportList({ renders }).flatMap(group => group.files);
        for (const { name, data } of files) await writeFile(join(projectDir, name), new Uint8Array(await data.arrayBuffer()));
        check('PNG fallback files', (await readdir(projectDir)).sort(), ['corner.png', 'front.png', 'top.png']);
        const seatLimit = await generateTour({
          renders, requested: 12, resolve: async () => ({
            kind: 'seat', durations: model.video.durations,
            imageToVideo: async () => ({ ok: false, reason: 'seat-cap-reached' }),
          }),
        });
        check('seat refusal', seatLimit.status, 'seatLimit');
      }
      const result = await generateTour({ renders, requested: edges ? 99 : 12, resolve: async () => engine });
      check('provider submissions', submits, 1);
      check('provider duration', duration, edges ? 15 : 12);
      check('result status', result.status, edges ? 'failed' : 'ready');
      if (result.status === 'ready') {
        const bytes = await readFile(result.output);
        const video = { name: basename(result.output), data: new Blob([bytes], { type: tourPolicy.videoType }) };
        check('MP4 magic', bytes.toString('ascii', 4, 8), 'ftyp');
        check('exports list includes real video', tourExportList({ renders, video }).map(group => group.id), ['renders', 'video']);
        check('result directory', await readdir(projectDir), [video.name]);
        check('file has no key', bytes.includes(key), false);
      }
      if (edges) {
        check('render files retained without a video', (await readdir(projectDir)).sort(), ['corner.png', 'front.png', 'top.png']);
        check('render bytes retained', (await Promise.all(renders.map(render => readFile(join(projectDir, render.name)))))
          .every(bytes => bytes.equals(png)), true);
      }
      check('no key in result, logs or export names', JSON.stringify([result, log, await readdir(projectDir)]).includes(key), false);
      return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
    } finally {
      await rm(projectDir, { recursive: true, force: true });
    }
  },
}));
