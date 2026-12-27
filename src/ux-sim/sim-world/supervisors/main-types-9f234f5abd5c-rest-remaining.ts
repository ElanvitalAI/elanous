import { simWorldScenarios as priorProof } from './goal-main-types-9f234f5abd5c-proof.js';
// MAIN-TYPES-9F234F5ABD5C-REST-REMAINING — Verify MAIN-TYPES-9F234F5ABD5C typecheck proof and delivered scene stay green
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');

const TARGET_FILES = [
  'src/ux-sim/sim-world/fleet/union-proves-three-real-jobs.sim.test.ts',
  'src/ux-sim/sim-world/graph/WEAVE-FROM-OLD-FORM.ts',
  'src/ux-sim/sim-world/supervisors/goal-main-types-9f234f5abd5c-proof.ts',
] as const;

const FORBIDDEN_ESCAPES = [
  /\bas\s+any\b/u,
  /:\s*any\b/u,
  /\bas\s+unknown\s+as\b/u,
  /@ts-ignore/u,
  /@ts-expect-error/u,
  /\bas\s+never\b/u,
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'MAIN-TYPES-9F234F5ABD5C-REST-REMAINING',
    title: 'Verify MAIN-TYPES-9F234F5ABD5C typecheck proof and delivered scene stay green',
    async run(ctx) {
      const startedAt = performance.now();

      // C1 (compiler settings): Verify repository tsconfig.json is valid and strict=true is preserved.
      const tsconfigText = ctx.readProduct('tsconfig.json');
      const config = ts.parseConfigFileTextToJson(join(REPO_ROOT, 'tsconfig.json'), tsconfigText);
      if (config.error) {
        return simWorldFailure(
          `tsconfig unreadable: ${ts.flattenDiagnosticMessageText(config.error.messageText, ' ')}`,
          'tsconfig-unreadable',
        );
      }
      const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, REPO_ROOT);
      if (parsed.errors.length > 0) {
        return simWorldFailure(
          `tsconfig invalid: ${parsed.errors.map((e) => ts.flattenDiagnosticMessageText(e.messageText, ' ')).join('; ')}`,
          'tsconfig-invalid',
        );
      }
      if (parsed.options.strict !== true) {
        return simWorldFailure(
          `expected tsconfig strict=true, observed ${String(parsed.options.strict)}`,
          'compiler-settings-weakened',
        );
      }

      // C1 (product types): Verify SimWorldScenarioContext and spawnElanousSync were not weakened.
      const typesText = readFileSync(join(REPO_ROOT, 'src/ux-sim/sim-world/types.ts'), 'utf8');
      for (const requiredSig of [
        'readonly recorder: SimWorldRecorder;',
        'readProduct(path: string): string;',
        'device<T>(id: string): T;',
      ]) {
        if (!typesText.includes(requiredSig)) {
          return simWorldFailure(
            `expected SimWorldScenarioContext to keep ${requiredSig}, observed missing or weakened signature`,
            'product-type-weakened',
          );
        }
      }
      const spawnText = ctx.readProduct('src/instance/spawn-elanous.ts');
      if (!spawnText.includes('SpawnSyncReturns<string | Buffer>')) {
        return simWorldFailure(
          'expected spawnElanousSync to keep SpawnSyncReturns<string | Buffer>, observed weakened return type',
          'product-type-weakened',
        );
      }

      // E1: Verify the already-delivered GOAL-MAIN-TYPES-9F234F5ABD5C-PROOF expect row stays green on main.
      const deliveredExpectText = readFileSync(
        join(REPO_ROOT, 'src/ux-sim/worlds/expect/supervisors/goal-main-types-9f234f5abd5c-proof.json'),
        'utf8',
      );
      const deliveredExpect = JSON.parse(deliveredExpectText) as {
        entries?: Record<string, { expect?: string }>;
      };
      const deliveredEntry = deliveredExpect.entries?.['supervisors/GOAL-MAIN-TYPES-9F234F5ABD5C-PROOF'];
      if (deliveredEntry?.expect !== 'green') {
        return simWorldFailure(
          `expected supervisors/GOAL-MAIN-TYPES-9F234F5ABD5C-PROOF expect=green, observed ${String(deliveredEntry?.expect)}`,
          'delivered-piece-regressed',
        );
      }

      // U1: Synthetic input in ctx.universeRoot exercising the real TypeScript program & product types.
      const scratchDir = join(ctx.universeRoot, 'typecheck-probe');
      mkdirSync(scratchDir, { recursive: true });
      const validProbePath = join(scratchDir, 'valid-probe.ts');
      const typesAbsPath = resolve(REPO_ROOT, 'src/ux-sim/sim-world/types.ts');
      writeFileSync(
        validProbePath,
        [
          `import type { SimWorldScenario } from ${JSON.stringify(typesAbsPath)};`,
          'export const probe: SimWorldScenario = {',
          "  id: 'SYNTHETIC-PROBE',",
          "  title: 'Synthetic probe',",
          '  async run(c) {',
          "    c.recorder.event('probe.ok', { ok: true });",
          '    return { ok: true };',
          '  },',
          '};',
          '',
        ].join('\n'),
        'utf8',
      );

      // C1 + U1: Run real TypeScript syntactic + semantic diagnostics on tracked files + synthetic probe.
      const absFiles = [...TARGET_FILES.map((rel) => resolve(REPO_ROOT, rel)), validProbePath];
      const labels = [...TARGET_FILES, 'universe/valid-probe.ts'];
      const program = ts.createProgram(absFiles, { ...parsed.options, noEmit: true });
      const errors: string[] = [];
      for (let i = 0; i < absFiles.length; i++) {
        const file = absFiles[i]!;
        const label = labels[i]!;
        const source = program.getSourceFile(file);
        if (!source) {
          errors.push(`${label}: missing from TypeScript program`);
          continue;
        }
        const diagnostics = [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)];
        for (const d of diagnostics) {
          errors.push(`${label}: TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`);
        }
      }

      const elapsedMs = Math.round(performance.now() - startedAt);
      if (errors.length > 0) {
        ctx.recorder.event('main-types.remaining-typecheck-failed', { count: errors.length, first: errors[0] });
        ctx.recorder.event('simkit.metric', { tasks: 4, completed: 0, hints: 0, calls: 1, timeMs: elapsedMs });
        return simWorldFailure(errors.join('\n'), 'typecheck-diagnostics-present');
      }

      // C1 (no forbidden escapes): Verify tracked target files use no any / as unknown as / @ts-ignore / as never.
      for (const rel of [
        'src/ux-sim/sim-world/fleet/union-proves-three-real-jobs.sim.test.ts',
        'src/ux-sim/sim-world/graph/WEAVE-FROM-OLD-FORM.ts',
      ] as const) {
        let text: string;
        try {
          text = readFileSync(join(REPO_ROOT, rel), 'utf8');
        } catch {
          return simWorldFailure(`${rel}: could not read target file`, 'target-unreadable');
        }
        for (const pattern of FORBIDDEN_ESCAPES) {
          if (pattern.test(text)) {
            return simWorldFailure(`${rel}: forbidden type escape ${pattern.source}`, 'forbidden-type-escape');
          }
        }
      }

      const proof = priorProof.find((scene) => scene.id === 'GOAL-MAIN-TYPES-9F234F5ABD5C-PROOF');
      if (!proof) return simWorldFailure('The previous type proof is missing', 'previous-proof-missing');

      // C1 and E1: execute the original diagnostics, including its pinned signatures.
      const actual = await proof.run(ctx);
      if (!actual.ok) return simWorldFailure(`Previous proof failed: ${actual.diff}`, 'previous-proof-failed');

      // U1: send a deliberately weakened synthetic configuration through the same entry.
      const weakened = await proof.run({
        ...ctx,
        readProduct(path) {
          if (path === 'tsconfig.json') return '{"compilerOptions":{"strict":false},"files":["src/instance/spawn-elanous.ts"]}';
          return ctx.readProduct(path);
        },
      });
      if (weakened.ok || weakened.reason !== 'compiler-settings-weakened') {
        return simWorldFailure(`Expected compiler-settings-weakened, got ${JSON.stringify(weakened)}`, 'synthetic-input-not-refused');
      }
      ctx.recorder.event('main-types.remaining', { originalProof: 'passed', syntheticConfig: 'refused' });
      ctx.recorder.event('main-types.remaining-verified', { files: 3, syntheticProbe: true, strict: true });
      ctx.recorder.event('simkit.metric', {
        tasks: 4,
        completed: 4,
        hints: 0,
        calls: 1,
        timeMs: elapsedMs,
      });
      return { ok: true };
    },
  },
];
