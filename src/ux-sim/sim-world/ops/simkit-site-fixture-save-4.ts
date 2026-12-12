import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { saveSiteFixture } from '../../site-fixtures/site-fixture.js';
import { resolveSimKitPackRef } from '../../simkit/pack-ref.js';
import { parseSeeds, runSimKit } from '../../simkit/run.js';
import type { SimWorldScenario } from '../types.js';

const scenes = [
  'SIMKIT-SITE-FIXTURE-SAVE',
  'SIMKIT-SITE-FIXTURE-OVERSIZE',
  'SIMKIT-SITE-FIXTURE-REMOTE-LEFT',
  'SIMKIT-SITE-FIXTURE-EVENT',
];
const seeds = [1, 2, 3, 4, 5];

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SIMKIT-SITE-FIXTURE-SAVE-4',
    title: 'Discover and run the site fixture pack for five seeds',
    async run({ universeRoot, recorder }) {
      // The enclosing scene supplies network isolation. The fixture pack needs no listening ports.
      const { graphStatus, receipt } = await runSimKit({
        ref: 'browser-world/simkit-site-fixture-save',
        seeds: parseSeeds('1..5'),
        isolate: 'inline',
        parent: join(universeRoot, 'fixture-pack'),
        isolationDeps: { lockParent: universeRoot, portFree: async () => true },
      });
      const expectedRuns = seeds.flatMap(seed => scenes.map(scene => [seed, scene, 'pass', 'pass', 'pass']));
      const runs = receipt.runs.map(({ seed, scene, status, verdicts }) =>
        [seed, scene, status, verdicts.legacy, verdicts.graph]);
      recorder.event('fixture-pack-run', { graphStatus, verdict: receipt.verdict, runs, why: receipt.why });
      if (graphStatus !== 'done' || receipt.verdict !== 'green' || JSON.stringify(runs) !== JSON.stringify(expectedRuns)) {
        return { ok: false, diff: 'Expected four discovered fixture scenes to pass on both engines for every seed from 1 through 5' };
      }

      const source = join(universeRoot, 'source');
      const output = join(universeRoot, 'saved-fixture');
      mkdirSync(source);
      const empty = saveSiteFixture(source, output);
      if (empty.status !== 'rejected' || empty.reason !== 'index.html required and manifest.json reserved' || existsSync(output)) {
        return { ok: false, diff: 'Empty project must be refused before writing a fixture' };
      }

      const remote = 'https://example.invalid/image.png';
      writeFileSync(join(source, 'index.html'), `<img src="${remote}">`);
      const external = saveSiteFixture(source, output);
      if (external.status !== 'rejected' || external.reason !== 'references cannot be made network-zero'
          || JSON.stringify(external.references) !== JSON.stringify([remote]) || existsSync(output)) {
        return { ok: false, diff: 'Remote asset must be reported and refused before writing a fixture' };
      }

      const missing = 'MISSING-SITE-FIXTURE-SCENE';
      try {
        resolveSimKitPackRef(`browser-world/${missing}`);
        return { ok: false, diff: 'Unknown fixture scene must be refused' };
      } catch (error) {
        if (!(error instanceof Error) || error.message !== 'simkit: browser-world has no pack shard or scene named MISSING-SITE-FIXTURE-SCENE') {
          return { ok: false, diff: `Unexpected missing-scene result: ${String(error)}` };
        }
      }
      recorder.event('fixture-rejections', { empty: empty.reason, remote: external.reason, missing, fixtureWritten: existsSync(output) });
      return { ok: true };
    },
  },
];
