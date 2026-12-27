import { readFileSync, writeFileSync } from 'node:fs';
import { publishGraphVersion } from '../../../graph-runner/graph-publish.js';
import { join } from 'node:path';
import { handleWeavePlay, isWeavePlayRoute } from '../../../nexus/api/weave-play-api.js';
import { WEAVE_PLAY_ROUTES } from '../../../nexus/api/weave-play-wire.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-PLAY-AB-CORE-REST-PRODUCT-CALLER', title: 'Play A/B through the product door',
  async run(ctx) {
    const yaml = readFileSync(join(import.meta.dir, '../../../graph-v2/play/fixtures/weave-play-demo.yaml'), 'utf8')
      .replace('ok: approve-post, fail: done', 'ok: done, fail: done');
    const badYaml = yaml.replace('ok: done, fail: done', 'ok: failed, fail: done');
    const good = { name: 'good', llm: 'stub', trigger: { url: 'https://example.test/post/1', text: 'example' } };
    const bad = { ...good, name: 'bad', stubs: { fetch: { ok: false, outcome: 'fail' } } };
    const path = WEAVE_PLAY_ROUTES.compare('weave-play-demo');
    const run = async (a: object, b: object) => {
      const req = new Request('http://localhost' + path, { method: 'POST', body: JSON.stringify({ a, b, seeds: [7], edgeCount: 1 }) });
      const res = await handleWeavePlay('POST', path, req, { root: ctx.universeRoot });
      return { status: res.status, body: await res.json() as { result?: { verdict?: string } } };
    };
    const set = await run({ yaml, set: bad }, { yaml, set: good });
    const file = join(ctx.universeRoot, 'board.yaml');
    writeFileSync(file, badYaml);
    const old = publishGraphVersion({ graphFile: file, version: '1.0.0', root: ctx.universeRoot });
    writeFileSync(file, yaml);
    const current = publishGraphVersion({ graphFile: file, version: '2.0.0', root: ctx.universeRoot });
    if (!old.ok || !current.ok) return { ok: false, reason: 'board publish failed', diff: JSON.stringify([old, current]) };
    const board = await run({ version: '1.0.0', set: good }, { version: 'active', set: good });
    const alternative = await run({ yaml: badYaml, set: good }, { yaml, set: good });
    const actual = [isWeavePlayRoute(path), set.status, set.body.result?.verdict, board.status, board.body.result?.verdict, alternative.status, alternative.body.result?.verdict];
    ctx.recorder.event('product-comparisons', { actual });
    if (JSON.stringify(actual) !== JSON.stringify([true, 200, 'b-better', 200, 'b-better', 200, 'b-better'])) return { ok: false, reason: 'product comparison mismatch', diff: JSON.stringify(actual) };
    return { ok: true };
  },
}];
