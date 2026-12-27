import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { askedNow } from '../../../loops/rail-landing.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-34E14A445C3D-PROOF',
  title: 'Recovery loop rail-landing TS2550/TS7006 regression proof',
  async run(ctx) {
    const rail = resolve(import.meta.dir, '../../../loops/rail-landing.ts');
    const railTest = resolve(import.meta.dir, '../../../loops/rail-landing.test.ts');
    const railText = readFileSync(rail, 'utf8');
    const source = ts.createSourceFile(rail, railText, ts.ScriptTarget.ES2022, true);

    let hasFindLastIndex = false;
    const visit = (node: ts.Node): void => {
      if (ts.isPropertyAccessExpression(node) && node.name.text === 'findLastIndex') {
        hasFindLastIndex = true;
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    if (hasFindLastIndex) {
      return simWorldFailure('rail-landing uses unsupported findLastIndex', 'TS2550 regression');
    }

    const configPath = resolve(import.meta.dir, '../../../../tsconfig.json');
    const config = ts.readConfigFile(configPath, ts.sys.readFile);
    if (config.error) {
      return simWorldFailure('cannot read typecheck config', ts.flattenDiagnosticMessageText(config.error.messageText, ' '));
    }
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, resolve(import.meta.dir, '../../../..'));
    if (parsed.errors.length) {
      return simWorldFailure('invalid typecheck config', parsed.errors.map(d => ts.flattenDiagnosticMessageText(d.messageText, ' ')).join('\n'));
    }

    const program = ts.createProgram([rail, railTest], { ...parsed.options, noEmit: true });
    const railSource = program.getSourceFile(rail);
    const railTestSource = program.getSourceFile(railTest);
    if (!railSource || !railTestSource) {
      return simWorldFailure('rail-landing typecheck input missing');
    }
    const diagnostics = [railSource, railTestSource].flatMap(file => [
      ...program.getSyntacticDiagnostics(file),
      ...program.getSemanticDiagnostics(file),
    ]);
    if (diagnostics.length) {
      return simWorldFailure(
        'rail-landing has type errors',
        diagnostics.map(d => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`).join('\n'),
      );
    }

    const now = Date.parse('2026-12-24T12:05:00.000Z');
    if (askedNow(ctx.universeRoot, '', now) !== null) {
      return simWorldFailure('missing trigger ledger was accepted', 'expected null');
    }

    const loops = join(ctx.universeRoot, 'loops');
    const landRail = join(ctx.universeRoot, 'land-rail');
    mkdirSync(loops, { recursive: true });
    mkdirSync(landRail, { recursive: true });
    writeFileSync(join(landRail, 'installable-main.json'), JSON.stringify({
      passed: ['1111111111111111111111111111111111111111', '2222222222222222222222222222222222222222', '3333333333333333333333333333333333333333'],
    }));
    const events = [
      { id: 'ask-old', at: '2026-12-24T12:00:00.000Z', topic: 'rail.now', actor: 'OP', expected_sha: '3333333333333333333333333333333333333333' },
      { id: 'ask-replace', at: '2026-12-24T12:01:00.000Z', topic: 'rail.now', actor: 'OP', expected_sha: '1111111111111111111111111111111111111111', replace: true },
      { id: 'ask-newer', at: '2026-12-24T12:02:00.000Z', topic: 'rail.now', actor: 'OP', expected_sha: '2222222222222222222222222222222222222222' },
      { id: 'ask-older-after', at: '2026-12-24T12:02:11.000Z', topic: 'rail.now', actor: 'OP', expected_sha: '1111111111111111111111111111111111111111' },
    ];
    writeFileSync(join(loops, 'trigger-events.jsonl'), events.map(e => JSON.stringify(e)).join('\n') + '\n');

    const picked = askedNow(ctx.universeRoot, '', now);
    if (picked?.id !== 'ask-newer' || picked.sha !== '2222222222222222222222222222222222222222') {
      return simWorldFailure('askedNow did not select newest open expected_sha after replace', JSON.stringify(picked));
    }
    const repeated = askedNow(ctx.universeRoot, '', now);
    if (repeated?.id !== 'ask-newer' || repeated.sha !== '2222222222222222222222222222222222222222') {
      return simWorldFailure('repeated askedNow read diverged', JSON.stringify(repeated));
    }
    if (askedNow(ctx.universeRoot, '', Date.parse('2026-12-24T14:00:00.000Z')) !== null) {
      return simWorldFailure('expired askedNow request was accepted', 'expected null');
    }

    ctx.recorder.event('rail-landing-types-proof', { diagnostics: 0, selectedId: picked.id });
    return { ok: true };
  },
}];
