// GOAL-MAIN-TYPES-863382599387-PROOF — Main has no TS2352 error in src/kit/fleet-conductor/graph-nodes.test.ts
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import type { GitRun } from '../../../git-fs/smart-run.js';
import { closeFailure, failures, recordFailure } from '../../../kit/failure-inbox/index.js';
import { closeQueueFiles } from '../../../kit/fleet-conductor/close-queue.js';
import { loadFleetConductorPolicy, nodeHarvest, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as closeScenes } from './failure-close-waits-for-conductor.js';

const TARGET_FILE = 'src/kit/fleet-conductor/graph-nodes.test.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-MAIN-TYPES-863382599387-PROOF',
    title: 'Main has no TS2352 error in graph-nodes.test.ts',
    async run(ctx) {
      const repoRoot = resolve(import.meta.dir, '../../../..');
      const targetPath = join(repoRoot, TARGET_FILE);
      const source = readFileSync(targetPath, 'utf8');

      // 1. No workaround suppressions or casts on the GitRun test doubles.
      if (/@ts-ignore/.test(source)) {
        return simWorldFailure(`Forbidden workaround @ts-ignore found in ${TARGET_FILE}`);
      }
      const gitDoubleLines = source
        .split(/\r?\n/)
        .filter(line => /\bconst\s+git\b/.test(line));
      if (gitDoubleLines.length === 0) {
        return simWorldFailure(`No GitRun test double declarations found in ${TARGET_FILE}`);
      }
      for (const line of gitDoubleLines) {
        if (/\bas\s+unknown\s+as\b/.test(line) || /:\s*any\b/.test(line) || /\bas\s+any\b/.test(line)) {
          return simWorldFailure(`Forbidden workaround cast in GitRun test double: ${line.trim()}`);
        }
      }

      // 2. Typecheck graph-nodes.test.ts against smart-run and failure-inbox; zero TS2352 errors.
      const dependencies = new Set([
        resolve(repoRoot, 'src/git-fs/smart-run.ts'),
        resolve(repoRoot, 'src/kit/failure-inbox/index.ts'),
        resolve(repoRoot, 'src/kit/failure-inbox/close-evidence.ts'),
      ]);
      const tsOptions: ts.CompilerOptions = {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        strict: true,
        skipLibCheck: true,
        types: [],
      };
      const host = ts.createCompilerHost(tsOptions);
      host.resolveModuleNames = (names, containing) =>
        names.map(name => {
          const resolved = ts.resolveModuleName(name, containing, tsOptions, host).resolvedModule;
          if (resolved && dependencies.has(resolve(resolved.resolvedFileName))) return resolved;
          return undefined;
        });
      const program = ts.createProgram([targetPath], tsOptions, host);
      const sourceFile = program.getSourceFile(targetPath);
      if (!sourceFile) {
        return simWorldFailure(`Source file missing from TypeScript program: ${TARGET_FILE}`);
      }
      const ts2352 = program
        .getSemanticDiagnostics(sourceFile)
        .filter(d => d.code === 2352)
        .map(d => {
          const pos = d.start !== undefined ? sourceFile.getLineAndCharacterOfPosition(d.start) : null;
          const loc = pos ? `${TARGET_FILE}(${pos.line + 1},${pos.character + 1})` : TARGET_FILE;
          return `${loc}: error TS2352: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`;
        });
      if (ts2352.length > 0) {
        return simWorldFailure(`Type errors remain in ${TARGET_FILE}: ${ts2352.join(' | ')}`);
      }
      ctx.recorder.event('main-types.863382599387.typecheck-clean', {
        file: TARGET_FILE,
        ts2352Count: ts2352.length,
      });

      // 3. Drive the real closeFailure -> nodeHarvest path in ctx.universeRoot with a GitRun-conforming test double.
      const now = Date.now();
      const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', ctx.universeRoot);
      mkdirSync(dir, { recursive: true });
      const id = recordFailure('test failed', { kind: 'test', ref: 'test/example.test.ts > case one' }, ctx.universeRoot, now);
      const receipt = join(ctx.universeRoot, 'receipt.json');
      writeFileSync(
        receipt,
        JSON.stringify({
          file: 'test/example.test.ts',
          host: 'host-a',
          main: '1111111111111111111111111111111111111111',
          cases: { 'case one': 'pass' },
        }),
      );
      const lock = join(dir, 'conductor.lock');
      writeFileSync(lock, JSON.stringify({ run: 'held', at: new Date(now).toISOString() }));
      const git: GitRun = () => ({ status: 0, stdout: '', stderr: '' });
      const pending = await closeFailure(id, `test green ${receipt}`, ctx.universeRoot, now, { git });
      if (pending.closed !== undefined || pending.pendingProof !== `test green ${receipt}`) {
        return simWorldFailure(`Expected queued close while conductor locked, got ${JSON.stringify(pending)}`);
      }
      if (closeQueueFiles(dir) !== 1) {
        return simWorldFailure(`Expected 1 queued close file, got ${closeQueueFiles(dir)}`);
      }
      rmSync(lock);
      nodeHarvest({
        dir,
        now: new Date(now + 1000),
        policy: loadFleetConductorPolicy(),
        runId: 'next',
        ports: { hosts: () => [], mainSubjects: () => [] } as unknown as ConductorPorts,
      });
      const closedRow = failures(ctx.universeRoot).find(row => row.id === id);
      if (closedRow?.status !== 'closed' || closeQueueFiles(dir) !== 0) {
        return simWorldFailure(`Expected failure ${id} closed after nodeHarvest, got status=${String(closedRow?.status)}`);
      }
      ctx.recorder.event('main-types.863382599387.runtime-pass', { id, status: closedRow.status });
      return await mainChecks(ctx);
    },
  },
];

// Pin the recorded test-fixture type error and exercise the real close queue scene.
const mainChecks: NonNullable<SimWorldScenario['run']> = async (ctx) => {
    const source = readFileSync('src/kit/fleet-conductor/graph-nodes.test.ts', 'utf8');
    const parsed = ts.createSourceFile('graph-nodes.test.ts', source, ts.ScriptTarget.Latest, true);
    const fixtures: string[] = [];
    const visit = (node: ts.Node) => {
      if (ts.isVariableDeclaration(node) && node.name.getText(parsed) === 'git' && node.initializer) {
        fixtures.push(node.initializer.getText(parsed));
      }
      ts.forEachChild(node, visit);
    };
    visit(parsed);
    if (fixtures.length !== 3) return simWorldFailure('expected three git fixtures', `found ${fixtures.length}`);
    const path = join(ctx.universeRoot, 'git-fixture-check.ts');
    // Import the actual runner type; preserve each original initializer including any assertion.
    const modulePath = join(process.cwd(), 'src/git-fs/smart-run.js');
    const text = `import type { GitRun } from ${JSON.stringify(modulePath)};\ndeclare function closeFailure(a: never, b: never, c: never, d: never, e?: {git?: GitRun}): void;\n` + fixtures.map((value, i) => `const git${i}: GitRun = ${value};`).join('\n');
    try {
      writeFileSync(path, text);
      const program = ts.createProgram([path], { noEmit: true, strict: true, skipLibCheck: true, module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext, target: ts.ScriptTarget.ESNext });
      const errors = ts.getPreEmitDiagnostics(program).filter(d => d.file?.fileName === path);
      ctx.recorder.event('fixture-typecheck', { fixtures: fixtures.length, errors: errors.map(d => d.code) });
      if (errors.length) return simWorldFailure('git fixture type errors', errors.map(d => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`).join('\n'));
      const scene = closeScenes.find(s => s.id === 'FAILURE-CLOSE-WAITS-FOR-CONDUCTOR');
      if (!scene?.run) return simWorldFailure('close queue scene missing', 'missing real scenario');
      return await scene.run(ctx);
    } finally { rmSync(path, { force: true }); }
};
