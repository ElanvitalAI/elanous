import { parseHTML } from 'linkedom';
import { mountStoryboard } from '../../../../apps/desktop/src/atelier-storyboard/storyboard-view.js';
import { t } from '../../../../apps/desktop/src/booth-studio/booth-strings.js';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadHiggsfieldPolicy } from '../../../kit/higgsfield/auth.js';
import { memoryKeyStore } from '../../../kit/provider-pick/key-store.js';
import { loadProviderPickPolicy } from '../../../kit/provider-pick/model.js';
import { moveShot, shots, totals, parseShotlist } from '../../../kit/atelier-storyboard/shotlist.js';
import {
  initial,
  templateDirector,
  canGenerate,
  phase,
} from '../../../../apps/desktop/src/atelier-storyboard/storyboard-model.js';
import { connection, refresh } from '../../../../apps/desktop/src/atelier-storyboard/storyboard-engines.js';
import { run } from '../../../../apps/desktop/src/atelier-storyboard/storyboard-run.js';
import { boardStore, restoreStoryboard, snapshot } from '../../../../apps/desktop/src/atelier-storyboard/storyboard-window.js';
import grant from '../../../../graphs/policies/compute-grant.yaml';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ATELIER-STORYBOARD-SHELL',
    title: 'Product brief to shots, EDL and a restored board',
    async run(ctx) {
      const root = mkdtempSync(join(tmpdir(), 'storyboard-'));
      const failures: string[] = [];
      function check(name: string, actual: unknown, expected: unknown) {
        ctx.recorder.event('desktop.check', { name, actual, expected });
        if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(name + ' ' + JSON.stringify(actual));
      }
      try {
        const store = boardStore(root);
        const png = Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1sAAAAASUVORK5CYII=',
          'base64',
        );
        const image = new Blob([png], { type: 'image/png' });
        const mp4 = Buffer.from('00000018667479706d703432000000006d70343269736f6d', 'hex');
        const video = loadProviderPickPolicy().capabilities.video;
        const provider = video.providers[0];
        const key = 'fixture-' + ctx.seed;
        const keys = memoryKeyStore({ [provider.keyRef!]: key });
        const policy = { ...loadHiggsfieldPolicy(), apiBase: 'https://api.test.invalid', pollIntervalMs: 1 };
        const media = 'https://media.test.invalid';
        const requests: { duration: number; prompt: string }[] = [];
        let stop = new AbortController();
        const engines = connection(keys, {
          policy,
          spawnCli: async () => null,
          fetch: async (url, init) => {
            if (
              url.origin === media &&
              init.method === 'PUT' &&
              init.body instanceof Blob &&
              init.body.size === png.length
            )
              return new Response(null);
            if (url.href === media + '/clip') return new Response(mp4);
            if (url.origin !== policy.apiBase || new Headers(init.headers).get('authorization') !== 'Key ' + key)
              return new Response(null, { status: 401 });
            if (url.pathname === policy.uploadPath)
              return Response.json({ upload_url: media + '/upload', public_url: media + '/photo' });
            if (url.pathname === policy.video.path && init.method === 'POST') {
              const body = JSON.parse(String(init.body));
              if (body.image_url !== media + '/photo') return new Response(null, { status: 400 });
              requests.push(body);
              if (requests.length === 2) stop.abort();
              return Response.json({
                status: 'queued',
                request_id: 'clip',
                status_url: policy.apiBase + policy.statusPrefix + 'clip' + policy.statusSuffix,
              });
            }
            if (url.pathname.startsWith(policy.statusPrefix))
              return Response.json({ status: 'completed', video: { url: media + '/clip' } });
            return new Response(null, { status: 404 });
          },
        });
        const s = initial('ko');
        Object.assign(s.brief, { goal: '신상품 15초 세로 광고', seconds: 15, aspect: '9:16', photo: 'product.png' });
        s.thumbnail = 'data:image/png;base64,' + png.toString('base64');
        const board = (s.board = await templateDirector(s.brief, stop.signal));
        const detect = () => engines.detect('ko', join(root, 'seats'));
        refresh(s, await detect(), true);
        store.create(board, png);
        const list = shots(board);
        check(
          'board',
          [board.scenes.length, list.length, list.reduce((n, x) => n + x.dur_s, 0), s.badge, canGenerate(s)],
          [3, 6, 15, 'template', true],
        );
        const lengths = list.map((x) => policy.video.durations.find((n) => n >= x.dur_s)!);
        const price = grant.jobs[provider.seatJobs[0]].usd_per_second;
        check('total', totals(list), { usd: lengths.reduce((a, b) => a + b * price, 0), unknown: 0 });
        moveShot(board, list[0].id, board.scenes[1].id);
        check(
          'moved',
          board.scenes.map((x) => x.shots.length),
          [1, 3, 2],
        );
        const retries = new Set<number>();
        const execute = (retry?: { id: string; note: string }) =>
          run(
            s,
            image,
            engines.runner(store.dir(), s.brief),
            stop.signal,
            () => {
              store.save(board);
              if (s.running?.retry) retries.add(s.running.retry);
            },
            async () => true,
            retry,
          );
        await execute();
        check(
          'stopped',
          [list.filter((x) => x.takes.length).length, Object.values(s.statuses).filter((v) => v === 'stopped').length],
          [2, 4],
        );
        stop = new AbortController();
        await execute();
        check('resumed', requests.length, 6);
        check(
          'order',
          requests.map((r, i) => r.prompt.includes(shots(board)[i].prompt!)),
          Array(6).fill(true),
        );
        const retry = { id: list[0].id, note: '로고 흐림' };
        await execute(retry);
        await execute(retry);
        await execute(retry);
        check(
          'retry cap',
          [
            [...retries],
            s.error,
            requests.length,
            requests.slice(6).every((r) => r.prompt.includes(retry.note)),
            phase(s),
          ],
          [[1, 2], 'cap', 8, true, 'done'],
        );
        check(
          'private',
          shots(snapshot(s).board!).every((x) => x.takes.every((t) => !t.file)),
          true,
        );
        const folder = join(root, 'export');
        mkdirSync(folder);
        store.exportBoard(board, folder);
        check(
          'export',
          [
            readdirSync(folder).filter((n) => n.endsWith('.mp4')).length,
            readFileSync(join(folder, 'storyboard.edl'), 'utf8').match(/^\d{3} /gm)?.length,
            parseShotlist(readFileSync(join(folder, 'shotlist.yaml'), 'utf8')).ok,
          ],
          [6, 6, true],
        );
        const reopened = boardStore(root);
        check(
          'restore',
          JSON.stringify(reopened.restore()) === JSON.stringify(board) && reopened.image().equals(png),
          true,
        );
        await keys.delete(provider.keyRef!);
        refresh(s, await detect());
        check(
          'disconnected',
          [canGenerate(s), s.engines.rows.length, s.engines.guidance, s.engines.pending],
          [false, 0, video.guidance.ko, ['seat', 'code']],
        );
        const restored = initial('en');
        restoreStoryboard(restored, reopened);
        const { document } = parseHTML('<html><body><div></div></body></html>');
        const node = document.querySelector('div')!;
        const view = mountStoryboard(node, () => {});
        const subscription = connection(keys, {
          spawnCli: async () => ({
            code: 0, stdout: JSON.stringify({ email: 'fixture@example.invalid', subscription_plan_type: 'fixture', credits: 7 }),
          }),
        });
        const detected = subscription.detect(restored.brief.locale, join(root, 'seats'), (engines) => {
          view.render({ ...restored, engines });
          check('checking', node.querySelector('[role=status]')?.textContent, t('ko', 'storyboard.checking'));
        });
        refresh(restored, await detected);
        check('subscription-only', restored.engines.rows.map((row) => row.source), ['subscription']);
        const row = restored.engines.rows[0];
        if (row) restored.engines.rows.unshift({ ...row, provider: 'meshy' });
        view.render(restored);
        check('saved-ko-active-provider', [
          document.documentElement.lang, ...Array.from(node.querySelectorAll('aside > button.active'), (b) => b.textContent),
        ], ['ko', t('ko', 'engine.' + provider.id) + ' · ' + t('ko', 'storyboard.subscription')]);
        return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];
