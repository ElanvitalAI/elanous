import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parse, stringify } from 'yaml';
import { loadLiaisonMap } from '../../../kit/liaison/index.js';
import { simWorldScenarios as finding } from './HOT-FILE-SPLIT-LIAISON-MAP-DF51AC-R2.js';
import { simWorldScenarios as previous } from './HOT-FILE-SPLIT-LIAISON-MAP-DF51AC.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CORE-FINDINGS-OTHER-5-REST-U1',
  title: 'Liaison split finding remains true through the shipped loader',
  async run(ctx) {
    // The earlier event split remains independently exercised before the R2 finding.
    const prior = await previous[0]!.run(ctx);
    if (prior.ok !== true) return simWorldFailure(JSON.stringify(prior), 'prior event split regressed');
    const result = await finding[0]!.run(ctx);
    if (result.ok !== true) return simWorldFailure(JSON.stringify(result), 'liaison split finding regressed');

    // Both scenes use isolated copies; make a distinct synthetic edit through the same shipped loader.
    const path = join(ctx.universeRoot, 'liaison-map.yaml');
    const manifest = parse(readFileSync(path, 'utf8'));
    // R2 intentionally left a duplicate stage to test refusal. Restore the copied manifest.
    manifest.stage_imports.pop();
    writeFileSync(path, stringify(manifest));
    // Capture the complete delivered map before the U1 edit so that the existing
    // policy, including incident routing, is pinned rather than sampled.
    const before = loadLiaisonMap(path);
    if (!before) return simWorldFailure('restored liaison map did not load');
    const leaf = join(ctx.universeRoot, manifest.board_import);
    const rows = parse(readFileSync(leaf, 'utf8')) as Array<{key: string; label: string}>;
    const row = rows.find(item => item.key === 'lands');
    if (!row) return simWorldFailure('synthetic board row missing');
    row.label = 'U1 synthetic board';
    writeFileSync(leaf, stringify(rows));
    const after = loadLiaisonMap(path);
    const board = after?.board?.find(item => item.key === 'lands');
    if (board?.label !== 'U1 synthetic board' || board.owner !== 'TRAIN-MANAGER') {
      return simWorldFailure(JSON.stringify(board), 'synthetic board edit not delivered');
    }
    const expectedBoard = before.board?.find(item => item.key === 'lands');
    if (!expectedBoard) return simWorldFailure('original board row missing');
    const expected = { ...before, board: before.board?.map(item => item.key === 'lands' ? { ...item, label: 'U1 synthetic board' } : item) };
    if (!isDeepStrictEqual(after, expected)) {
      return simWorldFailure('policy changed beyond the synthetic board label', 'prior behavior regressed');
    }
    ctx.recorder.event('u1-liaison-checked', { prior: 'pass', finding: 'pass', synthetic: board.label });
    return { ok: true };
  },
}];
