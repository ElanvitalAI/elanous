// Runtime regression coverage; the type-only repairs also require a compiler check on a larger host.
import { readerTurn } from '../../../kit/grid/ask-reader.js';
import { judgeQueueItems } from '../../../loop-agent/v3/scale-dispatch-work.js';

const runtimeScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-04569CEC2F2D-PROOF',
  title: 'Reader, dispatch and cut runtime regression only',
  async run(ctx) {
    const answer = await readerTurn({ stream: async () => 'simulated answer' }, {}, 'sim', 'question');
    const items = judgeQueueItems({ queue: [
      { cell: 'A', reason: 'missing', head: 'abcd', evidenceCommandPresent: true },
      { cell: 'A', reason: 'missing', head: 'abcd', evidenceCommandPresent: true },
      { cell: 'B', reason: 'sign', head: '1234', pr: 42 },
      { cell: 'C', reason: 'missing', evidenceCommandPresent: false },
    ] }, 1000, 500);
    const paths: PlanOptions & PlanPaths = { repo: ctx.universeRoot, worktree: join(ctx.universeRoot, 'cut') };
    const checks = {
      reader: answer === 'simulated answer',
      queue: JSON.stringify(items.map(i => [i.id, i.kind, i.pr ?? null])) === JSON.stringify([['A:e4-run', 'e4-run', null], ['B:judge-candidate:42:1234', 'judge-candidate', 42]]),
      cut: cutWorktree('0.4.99', paths) === join(ctx.universeRoot, 'cut'),
    };
    ctx.recorder.event('main-types-runtime', checks);
    return Object.values(checks).every(Boolean) ? { ok: true } : { ok: false, reason: 'main-types-runtime', diff: JSON.stringify(checks) };
  },
}];
// Focused compiler regression for the three main-types errors; no whole-repository typecheck.
import ts from 'typescript';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cutWorktree, type PlanOptions, type PlanPaths } from '../../../release-loop/release-graph-exec.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function createFocusedProgram(rootFiles: string[], allowedModules: ReadonlyMap<string, string>): ts.Program {
  const options: ts.CompilerOptions = {
    noEmit: true,
    strict: true,
    noImplicitAny: true,
    skipLibCheck: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
  };
  const host = ts.createCompilerHost(options, true);
  host.resolveModuleNameLiterals = (moduleLiterals, containingFile) =>
    moduleLiterals.map((literal) => {
      const name = literal.text;
      if (name.startsWith('.')) {
        const candidate = resolve(dirname(containingFile), name.replace(/\.js$/, '.ts'));
        const resolvedFileName = allowedModules.get(candidate);
        if (resolvedFileName) {
          return {
            resolvedModule: {
              resolvedFileName,
              extension: ts.Extension.Ts,
              isExternalLibraryImport: false,
            },
          };
        }
      }
      return { resolvedModule: undefined };
    });
  return ts.createProgram(rootFiles, options, host);
}

const focusedScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-04569CEC2F2D-PROOF',
  title: 'Ask-reader, scale-dispatch-work, and cut-commit have none of the reported type errors',
  async run(ctx) {
    const askReaderFile = resolve(import.meta.dir, '../../../kit/grid/ask-reader.test.ts');
    const carryFile = resolve(import.meta.dir, '../../../kit/grid/carry.ts');
    const gridAskFile = resolve(import.meta.dir, '../../../kit/grid/ask-reader.ts');
    const acpHandFile = resolve(import.meta.dir, '../../../acp/acp-hand-runner.ts');
    const roleLlmFile = resolve(import.meta.dir, '../../../loop-agent/role-llm.ts');
    const scaleDispatchFile = resolve(import.meta.dir, '../../../loop-agent/v3/scale-dispatch-work.ts');
    const loopScaleOutFile = resolve(import.meta.dir, '../../../kit/loop-scale-out/index.ts');
    const cutCommitFile = resolve(import.meta.dir, '../../../release-loop/cut-commit.test.ts');
    const releaseExecFile = resolve(import.meta.dir, '../../../release-loop/release-graph-exec.ts');

    const allowed = new Map<string, string>([
      [carryFile, carryFile],
      [gridAskFile, gridAskFile],
      [acpHandFile, acpHandFile],
      [roleLlmFile, roleLlmFile],
      [loopScaleOutFile, loopScaleOutFile],
      [releaseExecFile, releaseExecFile],
    ]);

    const program = createFocusedProgram([askReaderFile, scaleDispatchFile, cutCommitFile], allowed);
    const askSource = program.getSourceFile(askReaderFile);
    const scaleSource = program.getSourceFile(scaleDispatchFile);
    const cutSource = program.getSourceFile(cutCommitFile);
    const releaseSource = program.getSourceFile(releaseExecFile);
    if (!askSource || !scaleSource || !cutSource || !releaseSource) {
      return simWorldFailure('Could not read target source files', [askReaderFile, scaleDispatchFile, cutCommitFile, releaseExecFile].join(', '));
    }

    // Check 1: src/kit/grid/ask-reader.test.ts — no TS7006 implicit-any on opts
    const askDiagnostics = ts.getPreEmitDiagnostics(program, askSource)
      .filter(d => d.code === 7006)
      .map(d => ts.flattenDiagnosticMessageText(d.messageText, ' '));
    ctx.recorder.event('ask-reader-type-diagnostics', { messages: askDiagnostics });
    if (askDiagnostics.length !== 0) {
      return simWorldFailure('ask-reader.test.ts has implicit any parameter', askDiagnostics.join('\n'));
    }

    // Check 2: src/loop-agent/v3/scale-dispatch-work.ts — no TS2345 on flatMap callback
    const scaleDiagnostics = ts.getPreEmitDiagnostics(program, scaleSource)
      .filter(d => d.code === 2345)
      .map(d => ts.flattenDiagnosticMessageText(d.messageText, ' '));
    ctx.recorder.event('scale-dispatch-type-diagnostics', { messages: scaleDiagnostics });
    if (scaleDiagnostics.length !== 0) {
      return simWorldFailure('scale-dispatch-work.ts has incompatible flatMap callback return type', scaleDiagnostics.join('\n'));
    }

    // Check 3: src/release-loop/cut-commit.test.ts — no TS2353 on worktree in PlanOptions & PlanPaths
    const cutDiagnostics = ts.getPreEmitDiagnostics(program, cutSource)
      .filter(d => d.code === 2353)
      .map(d => ts.flattenDiagnosticMessageText(d.messageText, ' '));
    ctx.recorder.event('cut-commit-type-diagnostics', { messages: cutDiagnostics });
    if (cutDiagnostics.length !== 0) {
      return simWorldFailure('cut-commit.test.ts has unsupported property in PlanOptions & PlanPaths', cutDiagnostics.join('\n'));
    }

    return { ok: true };
  },
}];
// Focused compiler & contract regression for MAIN-TYPES-04569CEC2F2D:
// ask-reader.test.ts (TS7006), scale-dispatch-work.ts (TS2345), cut-commit.test.ts (TS2353),
// root-cause repair on PlanPaths without forbidden escapes, weakened types, or compiler-setting changes.

const TARGET_FILES = [
  'src/kit/grid/ask-reader.test.ts',
  'src/loop-agent/v3/scale-dispatch-work.ts',
  'src/release-loop/cut-commit.test.ts',
] as const;
const TARGETS = TARGET_FILES;
const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const PRODUCT_FILE = 'src/release-loop/release-graph-exec.ts';
const FORBIDDEN_ESCAPE = /\bas\s+unknown\s+as\b|@ts-ignore|@ts-expect-error|@ts-nocheck|\bany\b/u;
const WEAKER_TYPE = /\[[^\]]+\]\s*:|Record<\s*string\s*,\s*(?:unknown|any)\s*>/u;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-MAIN-TYPES-04569CEC2F2D-PROOF',

    title: 'Main has no type errors in ask-reader.test.ts, scale-dispatch-work.ts, or cut-commit.test.ts',
    async run(ctx) {
      const runtime = await runtimeScenarios[0]!.run(ctx);
      if (!runtime.ok) return runtime;
      const focused = await focusedScenarios[0]!.run(ctx);
      if (!focused.ok) return focused;

      const repoRoot = resolve(import.meta.dir, '../../../..');
      const tsconfigPath = resolve(repoRoot, 'tsconfig.json');
      const cfg = ts.readConfigFile(tsconfigPath, (p) => readFileSync(p, 'utf8')).config;
      const parsed = ts.parseJsonConfigFileContent(cfg, ts.sys, repoRoot);
      const absFiles = TARGET_FILES.map((rel) => resolve(repoRoot, rel));
      const program = ts.createProgram(absFiles, { ...parsed.options, noEmit: true });

      const failures: string[] = [];
      let cleanCount = 0;

      for (let i = 0; i < TARGET_FILES.length; i++) {
        const rel = TARGET_FILES[i]!;
        const sf = program.getSourceFile(absFiles[i]!);
        if (!sf) {
          failures.push(`${rel}: source file missing`);
          continue;
        }
        const diags = program.getSemanticDiagnostics(sf).map((d) => {
          const pos = d.file && d.start !== undefined ? d.file.getLineAndCharacterOfPosition(d.start) : null;
          return `L${pos ? pos.line + 1 : '?'}: TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`;
        });
        ctx.recorder.event('main-types-check', { file: rel, errorCount: diags.length, errors: diags });
        if (diags.length > 0) {
          failures.push(...diags.map((m) => `${rel}: ${m}`));
        } else {
          cleanCount += 1;
        }
      }

      ctx.recorder.event('simkit.metric', { tasks: TARGET_FILES.length, completed: cleanCount });
      if (failures.length > 0) {
        return simWorldFailure('Main-types errors remain in target files', failures.join('\\n'));
      }

      // 1. Compiler settings in tsconfig.json remain strict and unchanged.
      let tsconfigRaw: string;
      try {
        tsconfigRaw = readFileSync(join(REPO_ROOT, 'tsconfig.json'), 'utf8');
      } catch {
        return simWorldFailure('Could not read tsconfig.json', 'unreadable-tsconfig');
      }
      const tsconfig = JSON.parse(tsconfigRaw) as {
        compilerOptions?: { strict?: boolean; noImplicitAny?: boolean; strictNullChecks?: boolean };
      };
      if (
        tsconfig.compilerOptions?.strict !== true ||
        tsconfig.compilerOptions?.noImplicitAny === false ||
        tsconfig.compilerOptions?.strictNullChecks === false
      ) {
        return simWorldFailure('tsconfig.json compiler settings were weakened', 'weakened-compiler-settings');
      }
      const gitTsconfigDiff = spawnSync('git', ['diff', '--name-only', 'origin/main', '--', 'tsconfig.json'], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
      });
      if (gitTsconfigDiff.status === 0 && gitTsconfigDiff.stdout.trim().length > 0) {
        return simWorldFailure('tsconfig.json was modified relative to origin/main', 'changed-compiler-setting');
      }
      ctx.recorder.event('main-types.compiler-settings', { strict: true, tsconfigModified: false });

      // 2. Run tsgo with the repo tsconfig over the target files and product file.
      mkdirSync(ctx.universeRoot, { recursive: true });
      const project = join(ctx.universeRoot, 'tsconfig.goal-main-types-04569cec2f2d.json');
      const config = {
        extends: join(REPO_ROOT, 'tsconfig.json'),
        compilerOptions: {
          typeRoots: [join(REPO_ROOT, 'node_modules/@types'), join(REPO_ROOT, 'node_modules')],
        },
        include: [],
        files: [...TARGETS, PRODUCT_FILE].map((file) => join(REPO_ROOT, file)),
      };
      writeFileSync(project, JSON.stringify(config));

      const tsgo = join(REPO_ROOT, 'node_modules', '.bin', 'tsgo');
      if (!existsSync(tsgo)) {
        return simWorldFailure(`the repository compiler is missing: ${tsgo}`, 'compiler-missing');
      }

      const result = spawnSync(tsgo, ['--project', project, '--noEmit', '--pretty', 'false'], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        timeout: 120000,
        maxBuffer: 16 * 1024 * 1024,
      });
      if (result.error || result.signal || result.status === null) {
        return simWorldFailure(
          `compiler did not complete: ${result.error?.message ?? result.signal ?? 'unknown'}`,
          'compiler-did-not-complete',
        );
      }

      const output = String(result.stdout ?? '') + String(result.stderr ?? '');
      const lines = output.split(/\r?\n/u).filter((line) => line.includes('error TS'));
      const checked = [...TARGETS, PRODUCT_FILE];
      const ours = lines.filter((line) => checked.some((file) => line.startsWith(`${file}(`)));
      const theirs = lines.filter((line) => !checked.some((file) => line.startsWith(`${file}(`)));

      ctx.recorder.event('main-types.typecheck', {
        status: result.status,
        ours: ours.length,
        theirs: theirs.length,
        output: ours.slice(0, 5).join(' | ').slice(0, 2000),
      });

      if (ours.length !== 0) {
        return simWorldFailure(
          `repository compiler reported diagnostics for target files: ${ours.slice(0, 3).join(' | ')}`,
          'compiler-reported-diagnostics-in-targets',
        );
      }

      // 3. Root-cause repair, no forbidden type escapes, no weaker product type, no hidden absence.
      let execText: string;
      try {
        execText = readFileSync(join(REPO_ROOT, PRODUCT_FILE), 'utf8');
      } catch {
        return simWorldFailure(`Could not read ${PRODUCT_FILE}`, 'unreadable-product-file');
      }
      const planPathsMatch = execText.match(/export\s+interface\s+PlanPaths\s*\{([^}]*)\}/u);
      const planOptionsMatch = execText.match(/export\s+interface\s+PlanOptions\s*\{([^}]*)\}/u);
      if (!planPathsMatch || !planOptionsMatch) {
        return simWorldFailure('PlanPaths or PlanOptions interface missing', 'missing-plan-interfaces');
      }
      const planPathsBody = planPathsMatch[1] ?? '';
      const planOptionsBody = planOptionsMatch[1] ?? '';
      if (
        !/\brepo\?:\s*string\b/u.test(planPathsBody) ||
        !/\binstanceRoot\?:\s*string\b/u.test(planPathsBody) ||
        !/\bworktree\?:\s*string\b/u.test(planPathsBody)
      ) {
        ctx.recorder.event('main-types.plan-paths', { ok: false });
        return simWorldFailure('PlanPaths is missing repo?, instanceRoot?, or worktree?: string', 'missing-worktree-on-plan-paths');
      }
      if (
        FORBIDDEN_ESCAPE.test(planPathsBody) ||
        FORBIDDEN_ESCAPE.test(planOptionsBody) ||
        WEAKER_TYPE.test(planPathsBody) ||
        WEAKER_TYPE.test(planOptionsBody)
      ) {
        return simWorldFailure('PlanPaths or PlanOptions uses forbidden escape or weakened index type', 'weakened-product-type');
      }
      const diffRes = spawnSync(
        'git',
        ['diff', '--unified=0', 'origin/main', '--', PRODUCT_FILE, ...TARGETS],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      );
      if (diffRes.status === 0) {
        const addedLines = diffRes.stdout
          .split(/\r?\n/u)
          .filter((l) => l.startsWith('+') && !l.startsWith('+++'))
          .map((l) => l.slice(1));
        for (const line of addedLines) {
          if (FORBIDDEN_ESCAPE.test(line)) {
            return simWorldFailure(`Changed line contains forbidden cast, any, or ts-ignore: ${line.trim()}`, 'forbidden-type-escape');
          }
        }
      }
      ctx.recorder.event('main-types.plan-paths', { ok: true });

      // 4. Behaviour check: cutWorktree honours PlanPaths.worktree and preserves default path when omitted.
      const customWt = cutWorktree('0.4.99', { repo: '/tmp/repo', worktree: '/tmp/custom-wt' });
      const defaultWt = cutWorktree('0.4.99', { repo: '/tmp/repo' });
      if (customWt !== '/tmp/custom-wt' || defaultWt !== '/tmp/repo/.claude/wt/release-0.4.99') {
        return simWorldFailure(`cutWorktree behaviour mismatch: custom=${customWt} default=${defaultWt}`, 'unexpected-cut-worktree-behaviour');
      }
      ctx.recorder.event('main-types.behaviour', { customWt, defaultWt });

      // 5. Commit wording & single-PR scope check (when git history is present).
      const commitLog = spawnSync('git', ['log', '-1', '--grep=MAIN-TYPES-04569CEC2F2D', '--format=%B'], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
      });
      if (commitLog.status === 0 && commitLog.stdout.trim().length > 0) {
        const body = commitLog.stdout;
        if (!/behaviou?r/iu.test(body)) {
          return simWorldFailure('Commit body does not state behaviour change/non-change', 'missing-behaviour-in-commit-body');
        }
        const aheadCount = spawnSync('git', ['rev-list', '--count', 'origin/main..HEAD'], {
          cwd: REPO_ROOT,
          encoding: 'utf8',
        });
        const ahead = Number(aheadCount.stdout.trim());
        if (aheadCount.status === 0 && Number.isFinite(ahead) && ahead > 1) {
          return simWorldFailure(`Expected at most 1 commit ahead of origin/main for one PR, got ${ahead}`, 'multiple-commits-for-one-pr');
        }
      }

      return { ok: true };
    },
  },
];
