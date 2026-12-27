// A focused regression scene: real card and rail readers, with a synthetic universe.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';
import { lastRailEnd } from '../../../kit/stage-ledger/rail-last-end.js';
import { askedNow } from '../../../loops/rail-landing.js';
import { cardMap, stopAll } from '../../../rtcu/multi-os/card-map.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-AB6A14AA559E-PROOF',
  title: 'Recovery loop type regression proof',
  async run(ctx) {
    const rail = resolve(import.meta.dir, '../../../loops/rail-landing.ts');
    const cardTest = resolve(import.meta.dir, '../../../rtcu/multi-os/card-map.test.ts');
    const source = ts.createSourceFile(rail, readFileSync(rail, 'utf8'), ts.ScriptTarget.ES2022, true);
    let unsupported = false;
    const visit = (node: ts.Node): void => {
      if (ts.isPropertyAccessExpression(node) && node.name.text === 'findLast') unsupported = true;
      ts.forEachChild(node, visit);
    };
    visit(source);
    if (unsupported) return simWorldFailure('rail-landing uses unsupported findLast', 'ES2022 regression');
    const configPath = resolve(import.meta.dir, '../../../../tsconfig.json');
    const config = ts.readConfigFile(configPath, ts.sys.readFile);
    if (config.error) return simWorldFailure('cannot read typecheck config', ts.flattenDiagnosticMessageText(config.error.messageText, ' '));
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, resolve(import.meta.dir, '../../../..'));
    if (parsed.errors.length) return simWorldFailure('invalid typecheck config', parsed.errors.map(d => ts.flattenDiagnosticMessageText(d.messageText, ' ')).join('\n'));
    const program = ts.createProgram([rail, cardTest], { ...parsed.options, noEmit: true });
    const railSource = program.getSourceFile(rail), cardSource = program.getSourceFile(cardTest);
    if (!railSource || !cardSource) return simWorldFailure('recovery typecheck input missing');
    const diagnostics = [railSource, cardSource].flatMap(file => [...program.getSyntacticDiagnostics(file), ...program.getSemanticDiagnostics(file)]);
    if (diagnostics.length) return simWorldFailure('recovery files have type errors', diagnostics.map(d => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`).join('\n'));
    if (lastRailEnd(ctx.universeRoot) !== null) return simWorldFailure('missing rail ledger was accepted', 'expected null');
    if (askedNow(ctx.universeRoot, '', Date.parse('2026-12-23T00:00:00Z')) !== null) return simWorldFailure('missing request was accepted', 'expected null');
    const card = cardMap('run-1', [{ place: 'guest', name: 'Guest 1', did: 'Waited', status: 'no-answer' }]);
    if (card.status !== 'needs-human' || card.result !== 'Guest 1: Waited — no answer') return simWorldFailure('silent guest misreported', card.result);
    const stops = await stopAll('run-1', [async () => {}, async () => { throw new Error('failed'); }]);
    if (stops.stopped !== 1 || stops.unsure !== 1) return simWorldFailure('stop failure misreported', JSON.stringify(stops));
    ctx.recorder.event('recovery-type-check', { railUnsupported: false, cardDiagnostics: 0 });
    return { ok: true };
  },
}];
