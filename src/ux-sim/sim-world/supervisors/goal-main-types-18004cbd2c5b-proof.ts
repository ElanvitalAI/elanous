import { simWorldScenarios as scenes } from './corefix-52038.js';
import { assertUnrelatedUnresolved, simWorldScenarios as recoveryScenes } from '../land/GOAL-POST-LAND-CORE-49884-PROOF.js';
import { failures, recordFailure } from '../../../kit/failure-inbox/index.js';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { preProcessFile } from 'typescript';
import { simWorldScenarios as baselineScenes } from '../land/GOAL-POST-LAND-CORE-50650-PROOF.js';
import { simWorldScenarios as landTypecheckScenes } from './goal-main-types-f98747276b62-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-18004CBD2C5B-PROOF',
  title: 'The supervisor scenario returns the promised asynchronous outcome',
  engines: ['graph'],
  async run(ctx) {
    const result = scenes[0]!.run(ctx);
    if (!(result instanceof Promise)) return simWorldFailure('COREFIX-52038 must return a Promise');
    const outcome = await result;
    if (!outcome.ok) return simWorldFailure(`COREFIX-52038 failed: ${outcome.diff}`);
    const recovery = await recoveryScenes[0]!.run(ctx);
    if (!recovery.ok) return simWorldFailure(`49884 recovery failed: ${recovery.diff}`);
    const root = join(ctx.universeRoot, 'closed-fixture');
    recordFailure('unrelated failure', { kind: 'test', ref: 'unrelated', by: 'sim' }, root, 1800000000100);
    const row = failures(root)[0];
    if (!row) return simWorldFailure('fixture failure was not recorded');
    assertUnrelatedUnresolved([row]);
    let rejected = false;
    try { assertUnrelatedUnresolved([{ ...row, status: 'closed' }]); } catch { rejected = true; }
    if (!rejected) return simWorldFailure('49884 must reject a closed unrelated failure');
    const baselineSource = readFileSync(new URL('../land/GOAL-POST-LAND-CORE-50650-PROOF.ts', import.meta.url), 'utf8');
    const imports = preProcessFile(baselineSource, true, true).importedFiles.map(file => file.fileName);
    if (!imports.includes('../ops/gcp-project-baseline.js') || imports.includes('../ops/gcp-project-baseline.ts')) {
      return simWorldFailure('50650 must import the baseline through its emitted JavaScript path');
    }
    const baseline = await baselineScenes[0]!.run(ctx);
    if (!baseline.ok) return simWorldFailure(`50650 baseline failed: ${baseline.diff}`);
    const landTypecheck = landTypecheckScenes[0];
    if (!landTypecheck) return simWorldFailure('land typecheck scene missing');
    const typed = await landTypecheck.run(ctx);
    if (!typed.ok) return simWorldFailure('land proofs must typecheck', typed.diff);
    return { ok: true };
  },
}];
