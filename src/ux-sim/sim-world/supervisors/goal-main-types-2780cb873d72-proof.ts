// GOAL-MAIN-TYPES-2780CB873D72-PROOF — Verify MAIN-TYPES-2780CB873D72 files have zero type errors and preserve PlanPaths.worktree behavior
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { readerTurn } from '../../../kit/grid/ask-reader.js';
import { judgeQueueItems } from '../../../loop-agent/v3/scale-dispatch-work.js';
import { cutWorktree, releaseSteps, type PlanOptions, type PlanPaths } from '../../../release-loop/release-graph-exec.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const TARGET_FILES = [
  'src/kit/grid/ask-reader.test.ts',
  'src/loop-agent/v3/scale-dispatch-work.ts',
  'src/release-loop/cut-commit.test.ts',
  'src/release-loop/release-graph-exec.ts',
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-MAIN-TYPES-2780CB873D72-PROOF',
    title: 'Verify MAIN-TYPES-2780CB873D72 files have zero type errors and preserve cutWorktree/PlanPaths behavior',
    async run(ctx) {
      const repoRoot = resolve(import.meta.dir, '../../../..');
      const configPath = resolve(repoRoot, 'tsconfig.json');
      const config = ts.readConfigFile(configPath, ts.sys.readFile);
      if (config.error) {
        return simWorldFailure('cannot read tsconfig.json', ts.flattenDiagnosticMessageText(config.error.messageText, ' '));
      }
      const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, repoRoot);
      if (parsed.errors.length > 0) {
        return simWorldFailure('invalid tsconfig.json', parsed.errors.map(d => ts.flattenDiagnosticMessageText(d.messageText, ' ')).join('\n'));
      }

      const files = TARGET_FILES.map(f => resolve(repoRoot, f));
      const program = ts.createProgram(files, { ...parsed.options, noEmit: true });
      const allErrors: string[] = [];
      for (const file of files) {
        const sf = program.getSourceFile(file);
        if (!sf) {
          return simWorldFailure('target file missing from program', file);
        }
        const diagnostics = [
          ...program.getSyntacticDiagnostics(sf),
          ...program.getSemanticDiagnostics(sf),
        ];
        for (const d of diagnostics) {
          allErrors.push(`${file}: TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`);
        }
      }
      if (allErrors.length > 0) {
        return simWorldFailure('MAIN-TYPES-2780CB873D72 target files have type errors', allErrors.join('\n'));
      }

      // Verify no forbidden type suppressions in the repaired PlanPaths / planOptions lines.
      const execText = readFileSync(resolve(repoRoot, 'src/release-loop/release-graph-exec.ts'), 'utf8');
      const planPathsLine = execText.split('\n').find(l => l.includes('export interface PlanPaths')) ?? '';
      if (!planPathsLine.includes('worktree?: string') || /\bany\b|@ts-ignore|as unknown as/.test(planPathsLine)) {
        return simWorldFailure('PlanPaths must declare worktree?: string without type suppressions', planPathsLine);
      }

      // Real code path: PlanOptions & PlanPaths with explicit worktree flows into cutWorktree and releaseSteps.
      const explicitWt = join(ctx.universeRoot, 'custom-cut-wt');
      const planOpts: PlanOptions & PlanPaths = {
        repo: ctx.universeRoot,
        instanceRoot: join(ctx.universeRoot, 'instance'),
        worktree: explicitWt,
        cli: 'synthetic',
      };
      const resolvedExplicit = cutWorktree('0.4.99', planOpts);
      if (resolvedExplicit !== explicitWt) {
        return simWorldFailure('cutWorktree did not honor explicit worktree', `got ${resolvedExplicit}, expected ${explicitWt}`);
      }
      const defaultWt = join(ctx.universeRoot, '.claude', 'wt', 'release-0.4.99');
      const resolvedDefault = cutWorktree('0.4.99', { repo: ctx.universeRoot });
      if (resolvedDefault !== defaultWt) {
        return simWorldFailure('cutWorktree did not fall back to default path', `got ${resolvedDefault}, expected ${defaultWt}`);
      }

      const steps = releaseSteps(
        '0.4.99',
        { rehearsalAt: '2026-12-24T13:00:00.000Z', cutAt: '2026-12-24T19:00:00.000Z', publishAt: '2026-12-24T21:00:00.000Z' },
        { notesFile: join(ctx.universeRoot, 'notes.md'), prepDir: join(ctx.universeRoot, 'prep') },
        planOpts,
      );
      const cutStep = steps.find(s => s.id === 'cut');
      if (!cutStep?.cmd?.includes(explicitWt)) {
        return simWorldFailure('releaseSteps cut step did not use PlanPaths.worktree', String(cutStep?.cmd));
      }

      const items = judgeQueueItems(
        { queue: [{ cell: 'CELL-1', reason: 'missing', evidenceCommandPresent: true, since: '2026-12-24T08:00:00.000Z' }] },
        1_000_000,
        60_000,
      );
      if (items.length !== 1 || items[0]?.id !== 'CELL-1:e4-run' || items[0]?.kind !== 'e4-run') {
        return simWorldFailure('judgeQueueItems did not map queue row to ScaleWorkItem', JSON.stringify(items));
      }

      ctx.recorder.event('main-types-2780cb873d72-proof', {
        diagnostics: allErrors.length,
        resolvedExplicit,
        resolvedDefault,
        queueItemCount: items.length,
      });

      {
        const file = resolve(import.meta.dir, '../../../release-loop/release-graph-exec.ts');
        const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
        const declaration = source.statements.find(s => ts.isInterfaceDeclaration(s) && s.name.text === 'PlanPaths');
        if (!declaration) return { ok: false, reason: 'PlanPaths missing', diff: 'PlanPaths missing' };
        const name = 'plan-paths-proof.ts';
        const text = `${declaration.getText(source)}\nconst paths: PlanPaths = { worktree: 'cut' };`;
        const options: ts.CompilerOptions = { strict: true, noEmit: true, noLib: true };
        const host = ts.createCompilerHost(options);
        const original = host.getSourceFile.bind(host);
        host.getSourceFile = (path, language, ...rest) => path === name ? ts.createSourceFile(path, text, language, true) : original(path, language, ...rest);
        const program = ts.createProgram([name], options, host);
        const fixture = program.getSourceFile(name);
        if (!fixture) return { ok: false, reason: 'fixture missing', diff: 'fixture missing' };
        const errors = program.getSemanticDiagnostics(fixture).map(d => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`);
        if (errors.length) return { ok: false, reason: 'worktree type', diff: errors.join('; ') };
        const worktree = join(ctx.universeRoot, 'cut');
        const observed = cutWorktree('0.4.28', { worktree });
        if (observed !== worktree) return { ok: false, reason: 'worktree path', diff: `expected ${worktree}, observed ${observed}` };
        ctx.recorder.event('release.worktree', { observed });

        // Check the actual test file with the project's compiler options, not a copied callback or a text match.
        const repo = resolve(import.meta.dir, '../../../..');
        const config = ts.readConfigFile(join(repo, 'tsconfig.json'), ts.sys.readFile);
        if (config.error) return { ok: false, reason: 'tsconfig read', diff: ts.flattenDiagnosticMessageText(config.error.messageText, ' ') };
        const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, repo);
        if (parsed.errors.length) return { ok: false, reason: 'tsconfig invalid', diff: parsed.errors.map(d => ts.flattenDiagnosticMessageText(d.messageText, ' ')).join('; ') };
        const readerFile = join(repo, 'src/kit/grid/ask-reader.test.ts');
        const queueFile = join(repo, 'src/loop-agent/v3/scale-dispatch-work.ts');
        const cutFile = join(repo, 'src/release-loop/cut-commit.test.ts');
        const readerProgram = ts.createProgram([readerFile, queueFile, cutFile], { ...parsed.options, noEmit: true });
        const cutSource = readerProgram.getSourceFile(cutFile);
        if (!cutSource) return { ok: false, reason: 'cut test missing', diff: cutFile };
        const cutErrors = readerProgram.getSemanticDiagnostics(cutSource).filter(d => d.code === 2353);
        if (cutErrors.length) return { ok: false, reason: 'cut worktree type', diff: cutErrors.map(d => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`).join('; ') };
        const readerSource = readerProgram.getSourceFile(readerFile);
        if (!readerSource) return { ok: false, reason: 'reader test missing', diff: readerFile };
        const readerErrors = readerProgram.getSemanticDiagnostics(readerSource).filter(d => d.code === 7006);
        if (readerErrors.length) return { ok: false, reason: 'reader implicit parameter', diff: readerErrors.map(d => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`).join('; ') };
        const queueSource = readerProgram.getSourceFile(queueFile);
        if (!queueSource) return { ok: false, reason: 'queue source missing', diff: queueFile };
        const queueErrors = readerProgram.getSemanticDiagnostics(queueSource).filter(d => d.code === 2345);
        if (queueErrors.length) return { ok: false, reason: 'queue callback type', diff: queueErrors.map(d => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`).join('; ') };
        const items = judgeQueueItems({ queue: [
          { cell: 'A', reason: 'missing', evidenceCommandPresent: true, head: 'abc', scenePath: 'scene' },
          { cell: 'A', reason: 'missing', evidenceCommandPresent: true },
          { cell: 'B', reason: 'missing' },
          { cell: 'C', reason: 'sign', pr: 42, head: 'def' },
        ] }, 1000, 500);
        if (JSON.stringify(items) !== JSON.stringify([
          { id: 'A:e4-run', kind: 'e4-run', cell: 'A', head: 'abc', scenePath: 'scene', enqueuedAtMs: 1000, estDurationMs: 500, estCostUsd: 0 },
          { id: 'C:judge-candidate:42:def', kind: 'judge-candidate', cell: 'C', head: 'def', pr: 42, enqueuedAtMs: 1000, estDurationMs: 500, estCostUsd: 0 },
        ])) return { ok: false, reason: 'queue conversion', diff: JSON.stringify(items) };

        const provider = {};
        let calls = 0;
        const secret = 'sk-proj-' + 'a'.repeat(32);
        const reply = await readerTurn({ stream: async (messages: Array<{ role: 'system' | 'user'; content: string }>, opts: Record<string, unknown>) => {
          calls++;
          if (messages.length !== 1 || messages[0]?.role !== 'user' || messages[0]?.content.includes(secret)
            || opts.provider !== provider || opts.model !== 'model' || opts.maxTokensExplicit !== true || opts.tools !== undefined) throw new Error('reader stream arguments mismatch');
          return 'answer';
        } }, provider, 'model', `review ${secret}`);
        if (calls !== 1 || reply !== 'answer') return { ok: false, reason: 'reader turn', diff: `expected one call and answer, observed ${calls} and ${reply}` };
        ctx.recorder.event('reader.type-and-turn', { ts7006: readerErrors.length, calls, reply });
      }
      return { ok: true };
    },
  },
];
