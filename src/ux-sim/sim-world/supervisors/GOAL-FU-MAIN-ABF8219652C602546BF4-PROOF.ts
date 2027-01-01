import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { simWorldScenarios as desktopScenes } from '../desktop/rtcu-reversible-computer-next.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const target = join(root, 'src/ux-sim/sim-world/desktop/rtcu-reversible-computer-next.sim.test.ts');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-ABF8219652C602546BF4-PROOF',
  title: 'The reversible computer test has a complete context and its real scene succeeds',
  async run(ctx) {
    const config = ts.readConfigFile(join(root, 'tsconfig.json'), ts.sys.readFile);
    if (config.error) return simWorldFailure('Cannot read TypeScript config');
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
    if (parsed.errors.length) return simWorldFailure('Cannot parse TypeScript config');
    const options = { ...parsed.options, noEmit: true, incremental: false, composite: false };
    const program = ts.createProgram([target], options);
    const source = program.getSourceFile(target);
    if (!source) return simWorldFailure('Target test is missing');
    const diagnostics = [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)];
    if (diagnostics.length) return simWorldFailure(diagnostics.map(d => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`).join('\n'));
    ctx.recorder.event('check.typecheck', { diagnostics: diagnostics.length });

    const original = readFileSync(target, 'utf8');
    const altered = original.replace(/^\s*readProduct: productReader\([^\n]+\), recorder,/m, '\n        recorder,');
    if (altered === original) return simWorldFailure('Could not remove the test context readProduct for the mutation');
    const host = ts.createCompilerHost(options);
    const getSourceFile = host.getSourceFile.bind(host);
    host.getSourceFile = (name, languageVersion, onError, fresh) => resolve(name) === target
      ? ts.createSourceFile(name, altered, languageVersion, true)
      : program.getSourceFile(name) ?? getSourceFile(name, languageVersion, onError, fresh);
    const mutated = ts.createProgram([target], options, host, program);
    const mutatedSource = mutated.getSourceFile(target);
    if (!mutatedSource) return simWorldFailure('Mutated target test is missing');
    const errors = mutated.getSemanticDiagnostics(mutatedSource);
    const pinned = errors.find(d => ts.flattenDiagnosticMessageText(d.messageText, ' ').includes("Property 'readProduct' is missing"));
    if (!pinned || !JSON.stringify(pinned.messageText).includes('2741')) return simWorldFailure('Removing readProduct did not reproduce TS2741');
    ctx.recorder.event('check.mutation', { code: 2741, message: ts.flattenDiagnosticMessageText(pinned.messageText, ' ') });

    const events: string[] = [];
    const recorder = { ...ctx.recorder, event(name: string, data?: Readonly<Record<string, unknown>>) {
      events.push(name); ctx.recorder.event(name, data);
    } };
    const scene = desktopScenes.find(item => item.id === 'RTCU-REVERSIBLE-COMPUTER-NEXT');
    if (!scene) return simWorldFailure('Target scene is missing');
    const result = await scene.run({ ...ctx, recorder });
    if (!result.ok) return result;
    const expected = ['rtcu.reversible.ok-and-fail', 'rtcu.reversible.apply-gate', 'rtcu.reversible.vm-down-or-void', 'rtcu.reversible.stop-rules'];
    const actual = events.filter(name => name.startsWith('rtcu.reversible.'));
    if (JSON.stringify(actual) !== JSON.stringify(expected)) return simWorldFailure(`Unexpected events: ${JSON.stringify(actual)}`);
    ctx.recorder.event('check.runtime', { events: actual });
    return { ok: true };
  },
}];
