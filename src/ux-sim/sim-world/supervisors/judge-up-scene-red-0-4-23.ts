// Exercise the RX pack runner with and without the shipped expectation. The RX
// scene injects its events through liveSubRxTick; no result is seeded here.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import { expectedSceneKeys, packScenesWithoutExpect } from '../pack-expect-check.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const worlds = resolve(import.meta.dir, '../../worlds');
const key = 'mail/RX-SUB-NO-DOOR-STRUCT-CARD';
const pack = join(worlds, 'packs/mail/rx-sub-no-door-struct-card.yaml');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-UP-SCENE-RED-0-4-23',
  title: 'RX scene expectation prevents repeated judge refusals',
  async run(ctx) {
    mkdirSync(ctx.universeRoot, { recursive: true });
    const bare = join(ctx.universeRoot, 'missing-expect.json');
    writeFileSync(bare, JSON.stringify({ schema: 1, entries: {} }));
    const run = (expectFile: string, name: string) => runSimWorldPackInProcess({
      world: 'mail', seed: ctx.seed, engine: 'both', only: 'RX-SUB-NO-DOOR-STRUCT-CARD',
      runDir: join(ctx.universeRoot, name), packRoot: worlds, expectFile, expectBaseFile: null,
    });
    const before = await run(bare, 'before');
    const after = await run(join(worlds, 'sim-world-expect.json'), 'after');
    const again = await run(join(worlds, 'sim-world-expect.json'), 'again');
    const keys = expectedSceneKeys(join(worlds, 'expect'));
    const shipped = packScenesWithoutExpect([pack], keys);
    const missing = packScenesWithoutExpect([pack], new Set([...keys].filter(k => k !== key)));
    const matches = (rows: typeof before.rows, verdict: string) => rows.length === 2 && rows.every(r => r.actual === 'pass' && r.verdict === verdict);
    if (!matches(before.rows, 'unlisted') || !matches(after.rows, 'pass') || !matches(again.rows, 'pass') || shipped.length !== 0 || missing.length !== 1 || !missing[0]!.startsWith(`${key} `)) {
      return simWorldFailure(JSON.stringify({ before: before.rows, after: after.rows, again: again.rows, shipped, missing }), 'RX must be unlisted without the expectation and pass repeatedly with it; the guard must catch omission');
    }
    ctx.recorder.event('judge-scene-expectation', { before: 'unlisted', after: 'pass', repeat: 'pass', missing: missing[0] });
    return { ok: true };
  },
}];
