import { strict as assert } from 'node:assert';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as screenScenarios } from '../desktop/en-screens-setup-rest-remaining';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-011A8F0DCE75-PROOF',
  title: 'Settings screen typecheck and TS2769 recovery',
  async run(ctx) {
    const appRoot = resolve(import.meta.dir, '../../../../apps/pwa');
    const relativeTarget = 'apps/pwa/src/test-devices/en-screens-setup-rest-remaining.ts';
    const target = resolve(appRoot, 'src/test-devices/en-screens-setup-rest-remaining.ts');
    const targetCopy = join(ctx.universeRoot, 'target.ts');
    const sourceText = ctx.readProduct(relativeTarget);
    writeFileSync(targetCopy, sourceText);

    const config = ts.readConfigFile(resolve(appRoot, 'tsconfig.json'), ts.sys.readFile);
    if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\n'));
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, appRoot);
    assert.equal(parsed.errors.length, 0, 'PWA configuration must be readable');
    const options = { ...parsed.options, incremental: false };

    function checkTarget(): readonly string[] {
      const host = ts.createCompilerHost(options);
      const getSourceFile = host.getSourceFile.bind(host);
      host.getSourceFile = (file, languageVersion, onError, shouldCreateNewSourceFile) =>
        resolve(file) === target
          ? ts.createSourceFile(file, readFileSync(targetCopy, 'utf8'), languageVersion)
          : getSourceFile(file, languageVersion, onError, shouldCreateNewSourceFile);
      const program = ts.createProgram([target], options, host);
      const source = program.getSourceFile(target);
      assert.ok(source, 'target source must be present');
      return ts.getPreEmitDiagnostics(program, source)
        .filter(diagnostic => diagnostic.category === ts.DiagnosticCategory.Error)
        .map(diagnostic => `${diagnostic.code}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ')}`);
    }

    unlinkSync(targetCopy);
    assert.throws(() => checkTarget(), /ENOENT/, 'a failed target read must not pass');
    writeFileSync(targetCopy, sourceText);

    const errors = checkTarget();
    assert.deepEqual(errors, [], 'Main target has no TypeScript diagnostics');
    assert.doesNotMatch(sourceText, /\bas any\b|as unknown as|@ts-ignore/u, 'target has no forbidden type escape');
    assert.match(sourceText, /client: client as never, children: createElement\(ConnectTokenCard\)/u, 'NexusProvider receives children in its props');

    const screen = await screenScenarios[0]!.run(ctx);
    assert.equal(screen.ok, true, 'real English settings screen passes with the offline client');

    const fixed = '{ client: client as never, children: createElement(ConnectTokenCard) }';
    const broken = '{ client: client as never }, createElement(ConnectTokenCard)';
    assert.equal(sourceText.split(fixed).length, 2, 'the repair occurs exactly once');
    writeFileSync(targetCopy, sourceText.replace(fixed, broken));
    const red = checkTarget();
    assert.equal(red.some(message => message.startsWith('2769: No overload matches this call.')), true, 'removing the repair reproduces TS2769');
    ctx.recorder.event('typecheck.removed-fix', { diagnostics: red });

    writeFileSync(targetCopy, sourceText);
    assert.deepEqual(checkTarget(), [], 'restoring the repair removes the TypeScript errors');
    ctx.recorder.event('typecheck.target', { errors: errors.length, unread: 'rejected', forbiddenEscapes: 0 });
    return { ok: true };
  },
}];
