// Exercise the desktop check's real comparison entry point with a synthetic compiler.
// The original goal's ten source paths are not available in this checkout; these
// synthetic paths test the checker, not the current type state of those files.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { checkDesktopTypes, DESKTOP_BASELINE, desktopDiagnostics, missingDependencies } from '../../../../scripts/desktop-typecheck.js';
import { reportOutcome } from '../../../../scripts/tsc-baseline-comparison.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const targets = [
  'credit-redeem/preload.ts', 'member-preload.ts', 'browser-form-fill-page.test.ts',
  'browser-form-fill-corpus.test.ts', 'browser-form-fill.test.ts', 'browser-pane-form-fill.test.ts',
  'browser-page-context-menu.test.ts', 'browser-page-waits.test.ts', 'computer-use-engine.test.ts',
  'health-doctor.test.ts',
].map(file => `apps/desktop/src/${file}`);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-TYPES-CLEAN-1226-REST-C1-COMPARISON',
  title: 'Desktop type comparison rejects new diagnostics',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'desktop-check');
    mkdirSync(join(root, 'apps/desktop'), { recursive: true });
    writeFileSync(join(root, 'apps/desktop/package.json'), JSON.stringify({ dependencies: { fake: '1' } }));
    mkdirSync(join(root, 'node_modules/fake'), { recursive: true });
    writeFileSync(join(root, 'node_modules/fake/package.json'), '{}');
    writeFileSync(join(root, DESKTOP_BASELINE), JSON.stringify([{ file: 'apps/desktop/src/old.ts', code: 'TS2304', message: "Cannot find name 'old'." }]));
    const old = "apps/desktop/src/old.ts(20,1): error TS2304: Cannot find name 'old'.\n";
    const judge = (output: string, status: number | null = 2) => reportOutcome(checkDesktopTypes(root, () => ({ status, output }))).exitCode;
    const clean = judge(old);
    const repeat = judge(old);
    const added = Array.from({ length: 10 }, (_, i) => judge(`${old}apps/desktop/src/synthetic-${i}.ts(1,1): error TS2304: Cannot find name 'new'.\n`));
    const unavailable = judge(old, null);
    ctx.recorder.event('desktop-type-comparison', { clean, repeat, added, unavailable });
    if (clean !== 0 || repeat !== 0 || added.some((code) => code !== 1) || unavailable !== 2)
      return simWorldFailure('desktop type comparison disagrees with expected results');
    return { ok: true };
  },
}, {
  id: 'DESKTOP-TYPES-CLEAN-1226-REST-C1',
  title: 'Desktop typecheck covers the ten designated files',
  async run(ctx) {
    const root = resolve(import.meta.dir, '../../../..');
    const configPath = join(root, 'apps/desktop/tsconfig.check.json');
    const config = ts.readConfigFile(configPath, ts.sys.readFile);
    if (config.error) return simWorldFailure('desktop config unreadable', ts.flattenDiagnosticMessageText(config.error.messageText, ' '));
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, join(root, 'apps/desktop'), undefined, configPath);
    if (parsed.errors.length) return simWorldFailure('desktop config invalid', parsed.errors.map(d => ts.flattenDiagnosticMessageText(d.messageText, ' ')).join('; '));
    if (parsed.options.noEmit !== true) return simWorldFailure('desktop config must not emit', 'expected noEmit=true');
    const file = join(ctx.universeRoot, 'desktop-type-fixture.ts');
    const check = (text: string) => {
      writeFileSync(file, text);
      const program = ts.createProgram([file], { ...parsed.options, rootDir: ctx.universeRoot, types: [], skipLibCheck: true });
      const source = program.getSourceFile(file);
      if (!source) throw new Error('synthetic source unreadable');
      return [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)].map(d => d.code);
    };
    const valid = check('const count: number = 1;\n');
    const invalid = check('const count: number = "one";\n');
    ctx.recorder.event('desktop-config.synthetic', { valid, invalid });
    if (valid.length !== 0) return simWorldFailure('valid fixture must typecheck', JSON.stringify(valid));
    if (invalid.length !== 1 || invalid[0] !== 2322) return simWorldFailure('invalid fixture must report TS2322', JSON.stringify(invalid));
    const missingFiles = targets.filter(target => !parsed.fileNames.some(file => resolve(file) === resolve(root, target)));
    if (missingFiles.length) return simWorldFailure('desktop config excludes designated files', missingFiles.join(', '));
    const missing = missingDependencies(root);
    if (missing.length) return simWorldFailure('desktop dependencies unavailable', missing.join(', '));
    const diagnostics = desktopDiagnostics(root);
    if (typeof diagnostics === 'string') return simWorldFailure('desktop compiler unavailable', diagnostics);
    const designated = diagnostics.filter(d => targets.includes(d.file));
    ctx.recorder.event('desktop-typecheck.designated', { files: targets, diagnostics: designated });
    if (designated.length) return simWorldFailure('designated files have type errors', JSON.stringify(designated));
    return { ok: true };
  },
}];
