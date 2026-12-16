// ATELIER-VIDEO-GEN-PRODUCT — the creator's project «상품 15초 세로 광고» rendered in the test universe through the real
// storyboard path (director → run → engines runner → store). Fake providers only: the own-key engine rejects one shot,
// the subscription engine answers it. Expected values are literals from the policy (4 s engine length × $0.04/s).
import { existsSync, mkdirSync, readdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { memoryKeyStore } from '../../../kit/provider-pick/key-store.js';
import { loadProviderPickPolicy } from '../../../kit/provider-pick/model.js';
import { shots, totals } from '../../../kit/atelier-storyboard/shotlist.js';
import { initial, phase, templateDirector } from '../../../../apps/desktop/src/atelier-storyboard/storyboard-model.js';
import { connection, costCard, insideGit, refresh } from '../../../../apps/desktop/src/atelier-storyboard/storyboard-engines.js';
import { run } from '../../../../apps/desktop/src/atelier-storyboard/storyboard-run.js';
import { boardStore } from '../../../../apps/desktop/src/atelier-storyboard/storyboard-window.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ATELIER-VIDEO-GEN-PRODUCT',
    title: 'Product 15-second vertical ad renders with provider fallback, cost card and provenance',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'creator-workspace');
      mkdirSync(root, { recursive: true });
      const failures: string[] = [];
      function check(name: string, actual: unknown, expected: unknown) {
        ctx.recorder.event('desktop.check', { name, actual, expected });
        if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(name + ' ' + JSON.stringify(actual));
      }
      try {
        const png = Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1sAAAAASUVORK5CYII=',
          'base64',
        );
        const image = new Blob([png], { type: 'image/png' });
        const secret = 'fixture-key-' + ctx.seed;
        const keys = memoryKeyStore({ [loadProviderPickPolicy().capabilities.video.providers[0].keyRef!]: secret });
        const rejected = 1 + (ctx.seed % 3); // which shot (0-based) the own-key provider turns down
        const calls: string[] = [];
        const engines = connection(keys, {
          spawnCli: async () => ({
            code: 0,
            stdout: JSON.stringify({ email: 'fixture@example.invalid', subscription_plan_type: 'fixture', credits: 7 }),
          }),
          engine: (source, dir) => ({
            kind: source === 'own-key' ? 'apiKey' : 'subscription',
            durations: [4, 5, 10, 15],
            async imageToVideo() {
              calls.push(source);
              const shot = calls.filter((c) => c === 'own-key').length - 1;
              if (source === 'own-key' && shot === rejected) return { ok: false, reason: 'provider-rejected' };
              const name = 'clip-' + calls.length + '.mp4';
              writeFileSync(join(dir, name), 'fake-' + source);
              return { ok: true, output: join(dir, name) };
            },
          }),
        });
        const store = boardStore(root);
        const s = initial('ko');
        Object.assign(s.brief, { goal: '상품 15초 세로 광고', seconds: 15, aspect: '9:16', photo: 'product.png' });
        const board = (s.board = await templateDirector(s.brief, new AbortController().signal));
        s.thumbnail = 'data:image/png;base64,' + png.toString('base64');
        refresh(s, await engines.detect('ko', join(root, 'seats')), true);
        store.create(board, png);
        const list = shots(board);
        check('project', [s.brief.aspect, s.brief.seconds, board.scenes.length, list.length], ['9:16', 15, 3, 6]);
        check('card before render', [totals(list).usd.toFixed(2), totals(list).unknown], ['0.96', 0]);

        let confirms = 0;
        await run(s, image, engines.runner(store.dir(), s.brief), new AbortController().signal, () => store.save(board), async () => {
          confirms++;
          return true;
        });
        check('rendered', [phase(s), list.every((x) => x.takes.length === 1), s.error ?? null], ['done', true, null]);
        check('no card under the confirm line', confirms, 0);
        check('provider order', calls, [
          ...Array(rejected + 1).fill('own-key'),
          'subscription',
          ...Array(5 - rejected).fill('own-key'),
        ]);
        check(
          'cut sources',
          list.map((x) => x.takes[0].source),
          list.map((_, i) => (i === rejected ? 'subscription' : 'own-key')),
        );

        const dir = store.dir();
        const card = costCard(dir);
        check('ledger rows', card.rows.length, 7);
        check(
          'ledger outcomes',
          card.rows.map((r) => r.source + ':' + r.outcome),
          [
            ...Array.from({ length: rejected }, () => 'own-key:ok'),
            'own-key:failed',
            'subscription:ok',
            ...Array.from({ length: 5 - rejected }, () => 'own-key:ok'),
          ],
        );
        check('cost card', [card.usd.toFixed(2), card.unknown, card.fallbacks], ['0.80', 0, 1]);
        check('take cost follows the source', list.map((x) => x.takes[0].cost_usd), list.map((_, i) => (i === rejected ? 0 : 0.16)));

        const sidecars = readdirSync(dir).filter((n) => n.endsWith('.provenance.json'));
        check('provenance per clip', [sidecars.length, readdirSync(dir).filter((n) => n.endsWith('.mp4')).length], [6, 6]);
        const fallback = JSON.parse(readFileSync(join(dir, list[rejected].takes[0].file + '.provenance.json'), 'utf8'));
        check(
          'fallback provenance',
          [fallback.artifact === list[rejected].takes[0].file, fallback.provider, fallback.source, fallback.fallback_from, fallback.ai_generated],
          [true, 'higgsfield', 'subscription', ['own-key'], true],
        );
        check(
          'no secret on disk',
          [dir].flatMap((d) => readdirSync(d)).filter((n) => n.endsWith('.json') || n.endsWith('.jsonl')).every(
            (n) => !readFileSync(join(dir, n), 'utf8').includes(secret),
          ),
          true,
        );
        check('storage outside git', insideGit(dir), false);

        const out = join(root, 'export');
        mkdirSync(out);
        store.exportBoard(board, out);
        check(
          'timeline',
          [
            readdirSync(out).filter((n) => n.endsWith('.mp4')).length,
            readdirSync(out).filter((n) => n.endsWith('.provenance.json')).length,
            readFileSync(join(out, 'storyboard.edl'), 'utf8').match(/^\d{3} /gm)?.length,
          ],
          [6, 6, 6],
        );
        rmSync(join(dir, list[0].takes[0].file + '.provenance.json'));
        const bare = join(root, 'bare');
        mkdirSync(bare);
        let refused = '';
        try {
          store.exportBoard(board, bare);
        } catch (e) {
          refused = (e as Error).message;
        }
        check('no provenance → no timeline', [refused, readdirSync(bare)], ['provenance', []]);

        const trapped = join(root, 'repo');
        mkdirSync(join(trapped, '.git'), { recursive: true });
        mkdirSync(join(trapped, 'out'));
        const before = calls.length;
        const refusal = await engines.runner(join(trapped, 'out'), s.brief)(list[0], image, new AbortController().signal, '');
        check('git path refused', [refusal, calls.length - before, existsSync(join(trapped, 'out', 'cost-ledger.jsonl'))], [{ reason: 'git-path' }, 0, false]);
        ctx.recorder.event('simkit.metric', { tasks: 6, completed: 6, calls: calls.length, costUsd: Number(card.usd.toFixed(2)) });
        return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];
