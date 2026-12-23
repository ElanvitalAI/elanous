import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { comparePlayWeaves } from '../../../graph-v2/play/play.js';
import type { SimWorldScenario } from '../types.js';

export const runWeavePlayAb: SimWorldScenario['run'] = async (ctx) => {
  const yaml = readFileSync(join(import.meta.dir, '../../../graph-v2/play/fixtures/weave-play-demo.yaml'), 'utf8')
    .replace('ok: approve-post, fail: done', 'ok: done, fail: done');
  const trigger = { url: 'https://example.test/post/1', text: 'example' };
  const good = { name: 'good', llm: 'stub' as const, trigger };
  const bad = { name: 'bad', llm: 'stub' as const, trigger, stubs: { fetch: { ok: false, outcome: 'fail' } } };
  const opts = { root: ctx.universeRoot, seeds: [7], edgeCount: 1 };
  const a = { yaml, set: bad }, b = { yaml, set: good };
  const better = await comparePlayWeaves({ ...opts, a, b });
  const repeat = await comparePlayWeaves({ ...opts, a, b });
  const regressed = await comparePlayWeaves({ ...opts, a: b, b: a });
  const tie = await comparePlayWeaves({ ...opts, a: b, b });
  const actual = [better.schema, better.verdict, regressed.verdict, tie.verdict, JSON.stringify(better) === JSON.stringify(repeat)];
  const expected = ['simkit-ab@1', 'b-better', 'b-regressed', 'tie', true];
  ctx.recorder.event('weave-play-ab', { actual });
  if (JSON.stringify(actual) !== JSON.stringify(expected)) return { ok: false, diff: JSON.stringify(actual), reason: 'A/B results differ from independent expectations' };
  return { ok: true };
};
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'WEAVE-PLAY-AB', title: 'Weave Play A/B', run: runWeavePlayAb }];
