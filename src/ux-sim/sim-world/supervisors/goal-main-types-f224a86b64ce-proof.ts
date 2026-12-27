import { resolve } from 'node:path';
import ts from 'typescript';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as fleetScenes } from '../fleet/agent-patterns-used-everywhere.js';

const root = resolve(import.meta.dir, '../../../..');
const target = resolve(root, 'src/ux-sim/sim-world/fleet/AGENT-PATTERNS-USED-EVERYWHERE.sim.test.ts');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-F224A86B64CE-PROOF',
  title: 'Agent pattern test has typed recorder callbacks',
  async run(ctx) {
    const config = ts.readConfigFile(resolve(root, 'tsconfig.json'), ts.sys.readFile);
    if (config.error) return simWorldFailure('Cannot read tsconfig', 'config-read');
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
    if (parsed.errors.length) return simWorldFailure('Cannot parse tsconfig', 'config-parse');
    const program = ts.createProgram([target], { ...parsed.options, noEmit: true, incremental: false, composite: false });
    const source = program.getSourceFile(target);
    if (!source) return simWorldFailure('Cannot read target test', 'target-read');
    const errors = [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)]
      .map(d => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`);
    ctx.recorder.event('target-diagnostics', { errors });
    if (errors.length !== 0) return simWorldFailure(errors.join('; '), 'target-type-errors');
    const events: string[] = [];
    const outcome = await fleetScenes[0]!.run({ ...ctx, universeRoot: ctx.universeRoot, recorder: {
      ...ctx.recorder, event(name, data) { events.push(name); ctx.recorder.event(name, data); },
    } });
    if (!outcome.ok) return simWorldFailure('Fleet scenario failed', 'fleet-failed');
    if (events.filter(name => name === 'member-cancellation').length !== 1) return simWorldFailure('Expected exactly one cancellation event', 'missing-cancellation');
    return { ok: true };
  },
}];
