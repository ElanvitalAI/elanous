import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { scanSource } from '../../../../scripts/ratchets/test-interference-patterns.js';
import { simWorldScenarios as repairScenarios } from './goal-case-repair-53bfc069-24103-1-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-66954-PROOF',
  title: 'Repair explanation survives without a cold test-body import',
  async run(ctx) {
    const file = 'src/worker/child-harness-graph.sim.test.ts';
    const source = readFileSync(resolve(import.meta.dir, '../../../..', file), 'utf8');
    const violations = scanSource(source, file).filter(v => v.form === 'body-dynamic-import');
    ctx.recorder.event('interference', { violations: violations.length });
    if (violations.length !== 0) return simWorldFailure('worker test still imports a repository module inside a test body', 'test interference');
    return repairScenarios[0]!.run(ctx);
  },
}];
