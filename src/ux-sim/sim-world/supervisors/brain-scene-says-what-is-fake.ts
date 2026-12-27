// Exercise the kernel's actual receipt-writing entry point with synthetic outside scenes.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import { assessSimEvidence } from '../../../kit/requirement-judge/sim-evidence.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const module = 'src/ux-sim/sim-world/supervisors/brain-scene-says-what-is-fake.ts';
export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'BRAIN-SCENE-SAYS-WHAT-IS-FAKE',
    title: 'Brain scene receipts distinguish scripted parts',
    async run(ctx) {
      const packRoot = join(ctx.universeRoot, 'pack');
      const runDir = join(ctx.universeRoot, 'run');
      mkdirSync(packRoot, { recursive: true });
      const ids = ['RECEIPT-DECLARED', 'RECEIPT-MISSING', 'RECEIPT-REAL', 'RECEIPT-TIMEOUT'];
      writeFileSync(join(packRoot, 'sim-world-supervisors.yaml'), `schema: 1\nworld: supervisors\nscenarios:\n${ids.map(id => `  - { id: ${id}, module: ${module} }`).join('\n')}\n`);
      const expectFile = join(packRoot, 'expect.json');
      writeFileSync(expectFile, JSON.stringify({ schema: 1, entries: {
        'supervisors/RECEIPT-DECLARED': { expect: 'green', greenSince: 'fixture', reason: 'fixture' },
        'supervisors/RECEIPT-MISSING': { expect: 'green', greenSince: 'fixture', reason: 'fixture' },
        'supervisors/RECEIPT-REAL': { expect: 'green', greenSince: 'fixture', reason: 'fixture' },
        'supervisors/RECEIPT-TIMEOUT': { expect: 'green', greenSince: 'fixture', reason: 'fixture' },
      } }));
      const result = await runSimWorldPackInProcess({ world: 'supervisors', seed: 1, engine: 'legacy', only: null, runDir, packRoot, expectFile, expectBaseFile: null });
      const paths = ['RECEIPT-DECLARED', 'RECEIPT-MISSING'].map(id => JSON.parse(readFileSync(join(runDir, id, 'verdict.json'), 'utf8')).brainPath);
      const expected = [{ door: 'real', network: 'scripted', provider: 'scripted' }, { door: 'scripted', network: 'scripted', provider: 'scripted' }];
      ctx.recorder.event('brain-receipt.paths', { paths });
      if (result.rows.some(row => row.verdict !== 'pass') || JSON.stringify(paths) !== JSON.stringify(expected))
        return simWorldFailure(`brain paths: expected ${JSON.stringify(expected)}, got ${JSON.stringify(paths)}`);
      const head = 'a'.repeat(40);
      const assess = (id: string) => assessSimEvidence({ cellId: 'C', criterion: 'The brain answers on this body', e4Line: null,
        prs: [{ pr: 1, head }], requiredScenes: [`supervisors/${id}`] }, {
        index: new Map([[id, 'supervisors']]), sceneModule: () => null,
        summaries: [1, 2, 3, 4, 5].map(seed => ({ runId: `1-${head.slice(0, 12)}-s${seed}`, summary: {
          scenarios: result.rows.filter(row => row.scenario === id).flatMap(row => (['legacy', 'graph'] as const).map(engine => ({ ...row, seed, engine }))),
        } })),
      });
      const real = assess('RECEIPT-REAL');
      const scripted = assess('RECEIPT-DECLARED');
      const missing = assess('RECEIPT-MISSING');
      const timeout = assess('RECEIPT-TIMEOUT');
      ctx.recorder.event('brain-receipt.judge', { real, scripted, missing, timeout });
      if (real.need !== 'met' || !real.rows.some(row => row.id === 'SIM-REAL-BRAIN-TURN' && row.text.includes('turn-1')) ||
        scripted.need !== 'missing' || missing.need !== 'missing' || timeout.need !== 'missing' || !timeout.why.includes('provider deadline'))
        return simWorldFailure(`brain claim: ${JSON.stringify({ real, scripted, missing, timeout })}`);
      return { ok: true };
    },
  },
  { id: 'RECEIPT-DECLARED', title: 'Declared scripted provider', brainPath: { door: 'real', network: 'scripted', provider: 'scripted' }, async run() { return { ok: true, brainTurn: { status: 'completed', id: 'turn-1', provider: 'fixture' } }; } },
  { id: 'RECEIPT-MISSING', title: 'Missing declaration', async run() { return { ok: true, brainTurn: { status: 'completed', id: 'turn-1', provider: 'fixture' } }; } },
  { id: 'RECEIPT-REAL', title: 'Completed real turn', brainPath: { door: 'real', network: 'real', provider: 'real' }, async run() { return { ok: true, brainTurn: { status: 'completed', id: 'turn-1', provider: 'fixture' } }; } },
  { id: 'RECEIPT-TIMEOUT', title: 'Timed out turn', brainPath: { door: 'real', network: 'real', provider: 'real' }, async run() { return { ok: true, brainTurn: { status: 'timeout', reason: 'provider deadline' } }; } },
];
