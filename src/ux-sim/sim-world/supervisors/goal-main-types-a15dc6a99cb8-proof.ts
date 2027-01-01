import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import ts from 'typescript';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-A15DC6A99CB8-PROOF',
  title: 'Question card choices typecheck and retain recommendations',
  async run(ctx) {
    const root = resolve(import.meta.dir, '../../../..');
    const configPath = resolve(root, 'apps/pwa/tsconfig.json');
    const config = ts.readConfigFile(configPath, ts.sys.readFile);
    if (config.error) return simWorldFailure(ts.flattenDiagnosticMessageText(config.error.messageText, ' '), 'config-read');
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, resolve(root, 'apps/pwa'));
    if (parsed.errors.length) return simWorldFailure(ts.formatDiagnostics(parsed.errors, { getCanonicalFileName: f => f, getCurrentDirectory: () => root, getNewLine: () => '\n' }), 'config-parse');
    const file = resolve(root, 'apps/pwa/src/components/chat/blocks/AppQuestionCard.tsx');
    const program = ts.createProgram([file], { ...parsed.options, incremental: false });
    if (!program.getSourceFile(file)) return simWorldFailure('Question card source missing', 'missing-source');
    const errors = ts.getPreEmitDiagnostics(program).filter(d => d.category === ts.DiagnosticCategory.Error && (!d.file || resolve(d.file.fileName) === file));
    if (errors.length) return simWorldFailure(ts.formatDiagnostics(errors, { getCanonicalFileName: f => f, getCurrentDirectory: () => root, getNewLine: () => '\n' }), 'question-card-typecheck');
    const nativeConfig = resolve(ctx.universeRoot, 'question-card-tsconfig.json');
    await writeFile(nativeConfig, JSON.stringify({ extends: configPath, compilerOptions: { incremental: false, typeRoots: [resolve(root, 'apps/pwa/node_modules/@types'), resolve(root, 'node_modules/@types'), resolve(root, 'node_modules')], types: ['bun-types'] }, files: [file, resolve(root, 'apps/pwa/src/policy-pack-modules.ts')], include: [] }));
    const native = Bun.spawn([resolve(root, 'node_modules/.bin/tsgo'), '-p', nativeConfig, '--pretty', 'false'], { cwd: root, stdout: 'pipe', stderr: 'pipe' });
    const [nativeOut, nativeErr, nativeCode] = await Promise.all([new Response(native.stdout).text(), new Response(native.stderr).text(), native.exited]);
    if (nativeCode !== 0) return simWorldFailure(`${nativeOut}\n${nativeErr}`, 'question-card-native-typecheck');
    const child = Bun.spawn([process.execPath, 'test', 'apps/pwa/src/components/chat/blocks/AppQuestionCard.test.tsx'], { cwd: root, stdout: 'pipe', stderr: 'pipe', env: { ...process.env, TMPDIR: ctx.universeRoot } });
    const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    if (code !== 0 || !stderr.includes('(pass) active conditional recommendations remain marked after accepting') || !stderr.includes('(pass) four presses and send retain the selected ids as a read-only card')) return simWorldFailure(`${stdout}\n${stderr}`, 'question-card-behaviour');
    ctx.recorder.event('question-card.checked', { typeErrors: errors.length, testExit: code });
    return { ok: true };
  },
}];
