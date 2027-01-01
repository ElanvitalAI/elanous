import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const pwa = join(root, 'apps/pwa');
const screen = join(pwa, 'src/components/design/docs/TextDoc.tsx');
const regression = 'apps/pwa/src/components/design/docs/TextDoc.test.tsx';
const refusal = "  'invalid-state-metadata': 'The lines at the top of this file cannot be read, so it was not saved. Your text is still here.',\n";

function checkTypes(withoutRepair: boolean): readonly ts.Diagnostic[] {
  const config = ts.readConfigFile(join(pwa, 'tsconfig.json'), ts.sys.readFile);
  if (config.error) return [config.error];
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, pwa, { incremental: false });
  if (parsed.errors.length) return parsed.errors;
  if (!parsed.fileNames.some(file => resolve(file) === screen)) throw new Error('TextDoc is excluded from the web build');
  const host = ts.createCompilerHost(parsed.options);
  const read = host.readFile.bind(host);
  host.readFile = file => {
    const text = read(file);
    return withoutRepair && resolve(file) === screen && text ? text.replace(refusal, '') : text;
  };
  const program = ts.createProgram(parsed.fileNames, parsed.options, host);
  const file = program.getSourceFile(screen);
  if (!file) throw new Error('TextDoc was not loaded by TypeScript');
  return program.getSemanticDiagnostics(file);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-BROKEN-WEB-BUILD-F5DB222C4BB9-PROOF',
  title: 'The document screen builds and retains the state-metadata refusal',
  async run(ctx) {
    const source = readFileSync(screen, 'utf8');
    const page = readFileSync(join(pwa, 'src/app/design/docs/page.tsx'), 'utf8');
    const tabs = readFileSync(join(pwa, 'src/components/design/docs/DocTabs.tsx'), 'utf8');
    const viewers = readFileSync(join(pwa, 'src/components/design/docs/viewers.ts'), 'utf8');
    if (!source.includes(refusal) || !page.includes('DocTabs') || !tabs.includes('viewerFor') || !viewers.includes("import('./TextDoc')")) {
      return simWorldFailure('document screen or repair missing', 'The real document page must reach the repaired text viewer.');
    }
    const result = spawnSync(process.execPath, ['test', regression, '--test-name-pattern=^a text that was not saved because of its state lines says why$'], { cwd: root, encoding: 'utf8' });
    if (result.status !== 0 || !result.stderr.includes('1 pass')) {
      return simWorldFailure('document regression test failed', result.stderr || result.stdout || `exit ${result.status}`);
    }
    const actual = checkTypes(false);
    if (actual.length) return simWorldFailure('web typecheck failed', ts.flattenDiagnosticMessageText(actual[0].messageText, '\n'));
    const reverted = checkTypes(true);
    const failure = reverted.some(d => d.file && resolve(d.file.fileName) === screen && ts.flattenDiagnosticMessageText(d.messageText, '\n').includes('invalid-state-metadata'));
    if (!failure) return simWorldFailure('removed repair did not reproduce the type error', 'The original refusal must fail type checking when its mapping is removed.');
    ctx.recorder.event('document-web-build-proof', { regression: 'pass', types: 'pass', removedRepair: 'fails' });
    return { ok: true };
  },
}];
