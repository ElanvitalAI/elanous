import assert from 'node:assert/strict';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { liveSsh } from '../../../kit/host-readiness/live.js';
import { windowsRustDoctorRow } from '../../../platform/win-rust.js';
import { windows } from '../desktop/win-doctor-rust.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-46A45E23A75C-PROOF',
  title: 'Readiness streams and Rust inventory preserve real probe results',
  async run(ctx) {
    const root = resolve(import.meta.dir, '../../../..');
    const config = ts.readConfigFile(join(root, 'tsconfig.json'), ts.sys.readFile);
    if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\n'));
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
    if (parsed.errors.length) throw new Error(ts.formatDiagnostics(parsed.errors, {
      getCanonicalFileName: f => f, getCurrentDirectory: () => root, getNewLine: () => '\n',
    }));
    const files = ['src/kit/host-readiness/live.ts', 'src/platform/win-rust.ts'].map(file => join(root, file));
    const program = ts.createProgram(files, { ...parsed.options, noEmit: true });
    const diagnosticCounts: number[] = [];
    const diagnosticsByFile: string[][] = [];
    for (const file of files) {
      const source = program.getSourceFile(file);
      if (!source) throw new Error(`Cannot read ${file}`);
      const diagnostics = [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)];
      diagnosticCounts.push(diagnostics.length);
      diagnosticsByFile.push(diagnostics.map(d => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`));
      assert.deepEqual(diagnosticsByFile.at(-1), [], file);
    }
    const liveSource = program.getSourceFile(files[0]);
    if (!liveSource) throw new Error(`Cannot read ${files[0]}`);
    const findChild = (node: ts.Node): ts.VariableDeclaration | undefined => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === 'child') return node;
      return ts.forEachChild(node, findChild);
    };
    const findRunSsh = (node: ts.Node): ts.VariableDeclaration | undefined => {
      if (ts.isFunctionDeclaration(node) && node.name?.text === 'runSsh') return findChild(node);
      return ts.forEachChild(node, findRunSsh);
    };
    const child = findRunSsh(liveSource);
    if (!child) throw new Error('runSsh child declaration not found');
    const checker = program.getTypeChecker();
    const childType = checker.getTypeAtLocation(child.name);
    const nullableStreams: boolean[] = [];
    for (const stream of ['stdout', 'stderr']) {
      const property = childType.getProperty(stream);
      if (!property) throw new Error(`runSsh child.${stream} not found`);
      const streamType = checker.getTypeOfSymbolAtLocation(property, child.name);
      assert.equal((streamType.flags & ts.TypeFlags.Any) !== 0, false, `child.${stream} must not be any`);
      const members = streamType.isUnion() ? streamType.types : [streamType];
      nullableStreams.push(members.some(member => (member.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)) !== 0));
      assert.equal(members.some(member => (member.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)) !== 0), false, `child.${stream} must be non-null`);
    }
    ctx.recorder.event('targeted-typecheck', { files, diagnostics: 0 });
    const dir = join(ctx.universeRoot, 'bin');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'ssh'), '#!/bin/sh\ncase "$*" in *withinput*) IFS= read -r line; printf "%s\\n" "$line" ;; *failure*) printf "outside failed\\n" >&2; exit 7 ;; *slow*) exec /bin/sleep 5 ;; *) printf "out\\n"; printf "err\\n" >&2 ;; esac\n', { mode: 0o755 });
    const path = process.env.PATH;
    try {
      process.env.PATH = `${dir}:${path ?? ''}`;
      const [answer, repeated, withInput, failure] = await Promise.all([
        liveSsh('fixture', 'probe', 3000), liveSsh('fixture', 'probe', 3000),
        liveSsh('withinput', 'probe', 3000, 'hello\n'), liveSsh('failure', 'probe', 3000),
      ]);
      assert.deepEqual([answer.status, answer.stdout, answer.stderr], [0, 'out', 'err']);
      assert.deepEqual([repeated.status, repeated.stdout, repeated.stderr], [0, 'out', 'err']);
      assert.deepEqual([withInput.status, withInput.stdout, withInput.stderr], [0, 'hello', '']);
      assert.deepEqual([failure.status, failure.stdout, failure.stderr], [7, '', 'outside failed']);
      const probe = windows('conflict').rustHost.probe;
      const doctor = (mode: 'ok' | 'missing' | 'failed') => windowsRustDoctorRow({ ...probe, env: { ...probe.env, LANG: 'en' }, run(cmd, args, env) {
        if (args[0] === 'toolchain' && args[1] === 'list') return mode === 'missing' ? null : mode === 'failed' ? { code: 7, stdout: '' } : { code: 0, stdout: 'nightly-x86_64-pc-windows-msvc' };
        return probe.run(cmd, args, env);
      } });
      const timeout = await liveSsh('slow', 'probe', 100);
      renameSync(join(dir, 'ssh'), join(dir, 'ssh.saved'));
      process.env.PATH = dir;
      const missingExecutable = await liveSsh('fixture', 'probe', 1000);
      const inventory = doctor('ok');
      const absent = doctor('missing');
      const failed = doctor('failed');
      assert.deepEqual({ diagnosticsByFile, diagnosticCounts, nullableStreams, ssh: [answer.status, answer.stdout, answer.stderr], input: [withInput.status, withInput.stdout], rust: inventory.summary }, { diagnosticsByFile: [[], []], diagnosticCounts: [0, 0], nullableStreams: [false, false], ssh: [0, 'out', 'err'], input: [0, 'hello'], rust: 'Rust installed: nightly-x86_64-pc-windows-msvc · stable MSVC toolchain missing · elanous doctor --add rust' });
      assert.deepEqual({ ssh: [failure.status, failure.stderr], timeout: [timeout.status, timeout.stderr.includes('timeout')], spawn: [missingExecutable.status, missingExecutable.stderr.includes('ssh')], absent: [absent.status, absent.summary], failed: [failed.status, failed.summary] }, { ssh: [7, 'outside failed'], timeout: [null, true], spawn: [127, true], absent: ['info', 'Rust not measured'], failed: ['info', 'Rust not measured'] });
      ctx.recorder.event('streams-and-inventory', { status: answer.status, stdout: answer.stdout, stderr: answer.stderr, failedRead: absent.summary });
      return { ok: true };
    } finally { process.env.PATH = path; }
  },
}];
