import { strict as assert } from 'node:assert';
import ts from 'typescript';
import { dispatchGraphContract } from '../../../graph-runner/capabilities.js';
import { personalSpaceBuildFixture } from '../member-journey/personal-space-build-fixture.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-A13B314F2301-PROOF',
  title: 'Source build approval options stay required',
  async run(ctx) {
    const fixture = personalSpaceBuildFixture(ctx.universeRoot, 'Build a todo list');
    const result = await dispatchGraphContract('source-build.reserve@1', {
      graphId: ctx.scenarioId, runId: 'proof-run', nodeId: ctx.scenarioId,
      verifiedOwnerId: 'owner-a', input: { stage: 'reserve' }, graphInput: {}, outputs: {},
    }, fixture.capabilityProviders);
    assert.equal(result.ok, false);
    assert.equal(result.error, 'contract-exhausted');

    const fileName = 'src/graph-runner/capability-providers/source-build.test.ts';
    const config = ts.readConfigFile('tsconfig.json', ts.sys.readFile);
    if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\n'));
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, '.');
    if (parsed.errors.length) throw new Error(ts.flattenDiagnosticMessageText(parsed.errors[0]!.messageText, '\n'));
    const program = ts.createProgram([fileName], { ...parsed.options, noEmit: true });
    const source = program.getSourceFile(fileName);
    if (!source) throw new Error('source-build test file could not be read');
    const errors = program.getSemanticDiagnostics(source).filter(diagnostic => diagnostic.code === 18048);
    assert.equal(errors.length, 0, `source-build.test.ts TS18048: ${errors.map(diagnostic => ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ')).join('; ')}`);
    ctx.recorder.event('source-build-typecheck', { ts18048: errors.length, rejected: result.error });
    return { ok: true };
  },
}];
