import { strict as assert } from 'node:assert';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as screenScenarios } from '../desktop/en-screens-setup-rest-remaining';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-7B40360DDD57-PROOF',
  title: 'Settings scene provider types compile',
  async run(ctx) {
    const root = resolve(import.meta.dir, '../../../../apps/pwa');
    const relativeTarget = 'apps/pwa/src/test-devices/en-screens-setup-rest-remaining.ts';
    const target = resolve(root, 'src/test-devices/en-screens-setup-rest-remaining.ts');
    const deviceFile = join(ctx.universeRoot, 'target.ts');
    const sourceText = ctx.readProduct(relativeTarget);
    writeFileSync(deviceFile, sourceText);
    const config = ts.readConfigFile(resolve(root, 'tsconfig.json'), ts.sys.readFile);
    if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\n'));
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
    assert.equal(parsed.errors.length, 0, 'PWA configuration must be readable');
    const options = { ...parsed.options, incremental: false };
    function checkTarget(): readonly string[] {
      const host = ts.createCompilerHost(options);
      const getSourceFile = host.getSourceFile.bind(host);
      host.getSourceFile = (file, languageVersion, onError, shouldCreateNewSourceFile) =>
        resolve(file) === target
          ? ts.createSourceFile(file, readFileSync(deviceFile, 'utf8'), languageVersion)
          : getSourceFile(file, languageVersion, onError, shouldCreateNewSourceFile);
      const program = ts.createProgram([target], options, host);
      const source = program.getSourceFile(target);
      assert.ok(source, 'target source must be present');
      return ts.getPreEmitDiagnostics(program, source)
        .filter(d => d.category === ts.DiagnosticCategory.Error)
        .map(d => `${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`);
    }
    unlinkSync(deviceFile);
    assert.throws(() => checkTarget(), /ENOENT/, 'a failed target read must not pass');
    writeFileSync(deviceFile, sourceText);
    const errors = checkTarget();
    assert.deepEqual(errors, [], 'target source has no TypeScript errors');
    const screen = await screenScenarios[0]!.run(ctx);
    assert.equal(screen.ok, true, 'real settings screen passes with the offline client');

    const fixed = '{ client: client as never, children: createElement(ConnectTokenCard) }';
    const broken = '{ client: client as never }, createElement(ConnectTokenCard)';
    assert.equal(sourceText.split(fixed).length, 2, 'the repair occurs exactly once');
    writeFileSync(deviceFile, sourceText.replace(fixed, broken));
    const red = checkTarget();
    assert.equal(red.some(message => message.startsWith('2769: No overload matches this call.')), true, 'removing the repair reproduces TS2769');
    ctx.recorder.event('typecheck.removed-fix', { diagnostics: red });
    writeFileSync(deviceFile, sourceText);
    assert.deepEqual(checkTarget(), [], 'restoring the repair removes the TypeScript errors');
    ctx.recorder.event('typecheck.target', { errors: errors.length, unread: 'rejected' });
    return { ok: true };
  },
}];
