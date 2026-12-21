// Reproduce the missing-expectation refusal through the real pack runner, then run the
// same synthetic RX events with the shipped expectation and the changed-pack guard.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import { expectedSceneKeys, packScenesWithoutExpect } from '../pack-expect-check.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const worlds = resolve(import.meta.dir, '../../worlds');
const key = 'mail/RX-SUB-NO-DOOR-STRUCT-CARD';
const pack = join(worlds, 'packs/mail/rx-sub-no-door-struct-card.yaml');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-UP-SCENE-RED-0-4-21',
  title: 'A doorless RX scene is listed and protected from repeated judge refusals',
  async run(ctx) {
    const bare = join(ctx.universeRoot, 'missing-expect.json');
    mkdirSync(ctx.universeRoot, { recursive: true });
    writeFileSync(bare, JSON.stringify({ schema: 1, entries: {} }));
    const run = (expectFile: string, name: string) => runSimWorldPackInProcess({
      world: 'mail', seed: ctx.seed, engine: 'both', only: 'RX-SUB-NO-DOOR-STRUCT-CARD',
      runDir: join(ctx.universeRoot, name), packRoot: worlds, expectFile, expectBaseFile: null,
    });
    const before = await run(bare, 'before');
    const after = await run(join(worlds, 'sim-world-expect.json'), 'after');
    const expected = expectedSceneKeys(join(worlds, 'expect'));
    const shipped = packScenesWithoutExpect([pack], expected);
    const missing = packScenesWithoutExpect([pack], new Set([...expected].filter(k => k !== key)));
    const matches = (rows: typeof before.rows, verdict: string) => rows.length === 2 && rows.every(r => r.actual === 'pass' && r.verdict === verdict);
    if (!matches(before.rows, 'unlisted') || !matches(after.rows, 'pass') || shipped.length || missing.length !== 1 || !missing[0]!.startsWith(`${key} `))
      return simWorldFailure(JSON.stringify({ before: before.rows, after: after.rows, shipped, missing }), 'The RX scene must pass with its expectation and be rejected without it');
    ctx.recorder.event('judge-scene-expectation', { before: 'unlisted', after: 'pass', missing: missing[0] });
    return { ok: true };
  },
}];
