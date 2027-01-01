// MAIN-TYPES-804451D31E3B-REST-REMAINING-1 — Tracked supervisor scene type repairs preserve prior behavior
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldScenarios as spotBatchProof } from './GOAL-SPOT-BATCH-READY-LIVE-DISPATCH-PROOF-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const TARGET_FILES = [
  'src/ux-sim/sim-world/supervisors/public-note-says-only-what-was-measured.ts',
  'src/ux-sim/sim-world/supervisors/loop-status-check-refuses-its-own-home.ts',
  'src/ux-sim/sim-world/supervisors/GOAL-SPOT-BATCH-READY-LIVE-DISPATCH-PROOF-PROOF.ts',
  'src/ux-sim/sim-world/supervisors/scene-looks-land-overlap-asks-once-rest-remaining.ts',
] as const;

const SUPPRESSION_PATTERN = /@ts-ignore|@ts-expect-error|@ts-nocheck|\bas\s+unknown\s+as\b|\bas\s+any\b|:\s*any\b/;

function createFocusedTsconfig(repoRoot: string, checkRoot: string): string {
  mkdirSync(checkRoot, { recursive: true });
  const nodeModules = join(checkRoot, 'node_modules');
  if (!existsSync(nodeModules)) {
    symlinkSync(join(repoRoot, 'node_modules'), nodeModules, 'dir');
  }
  const configPath = join(checkRoot, 'tsconfig.json');
  writeFileSync(
    configPath,
    JSON.stringify({
      extends: join(repoRoot, 'tsconfig.json'),
      compilerOptions: { noEmit: true },
      files: TARGET_FILES.map((file) => join(repoRoot, file)),
      include: [
        join(repoRoot, 'apps/desktop/src/**/*.d.ts'),
        join(repoRoot, 'apps/pwa/src/**/*.d.ts'),
      ],
    }),
  );
  return configPath;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'MAIN-TYPES-REST-SUPERVISOR-REPAIRS',
    title: 'Tracked supervisor scene type repairs preserve prior behavior',
    async run(ctx) {
      ctx.readProduct('apps/pwa/src/components/terminal/TerminalPanel.tsx');
      ctx.readProduct('apps/pwa/src/components/terminal/TerminalView.tsx');
      const repoRoot = resolve(import.meta.dir, '../../../..');
      const compiler = join(repoRoot, 'node_modules/.bin/tsgo');
      if (!existsSync(compiler)) {
        return simWorldFailure(`compiler missing: ${compiler}`, 'compiler missing');
      }

      for (const relPath of TARGET_FILES) {
        const absPath = join(repoRoot, relPath);
        if (!existsSync(absPath)) {
          return simWorldFailure(`missing supervisor scene file: ${relPath}`, 'missing target file');
        }
        const source = readFileSync(absPath, 'utf8');
        if (SUPPRESSION_PATTERN.test(source)) {
          return simWorldFailure(`type suppression or weakened type found in ${relPath}`, 'type suppression present');
        }
      }

      const project = createFocusedTsconfig(repoRoot, join(ctx.universeRoot, 'tsgo-check'));
      const result = spawnSync(compiler, ['--project', project, '--pretty', 'false'], {
        cwd: repoRoot,
        encoding: 'utf8',
        timeout: 120_000,
        maxBuffer: 16 * 1024 * 1024,
      });
      if (result.error || result.signal || result.status === null) {
        return simWorldFailure(
          `compiler did not complete: ${result.error?.message ?? result.signal ?? 'unknown'}`,
          'compiler incomplete',
        );
      }

      const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
      const diagnostics = output.split(/\r?\n/u).filter((line) => /error TS\d+:/.test(line));
      const perFileCounts = TARGET_FILES.map((file) => diagnostics.filter((line) => line.includes(file)).length);
      ctx.recorder.event('supervisors.typecheck', {
        status: result.status,
        files: TARGET_FILES.length,
        diagnostics: diagnostics.length,
        perFileCounts,
      });

      assert.equal(result.status, 0, `C1: tsgo exited with ${result.status}: ${diagnostics.join(' | ')}`);
      assert.equal(diagnostics.length, 0, `C1: expected 0 TypeScript diagnostics, got ${diagnostics.length}`);
      assert.deepEqual(perFileCounts, [0, 0, 0, 0], 'C1: each tracked supervisor scene has 0 diagnostics');

      const priorProofPath = join(repoRoot, 'src/ux-sim/sim-world/supervisors/goal-main-types-804451d31e3b-proof.ts');
      assert.ok(existsSync(priorProofPath), 'E1: goal-main-types-804451d31e3b-proof.ts must remain present');
      assert.match(readFileSync(priorProofPath, 'utf8'), /id:\s*'GOAL-MAIN-TYPES-804451D31E3B-PROOF'/);

      const spotBatch = spotBatchProof[0];
      assert.ok(spotBatch, 'U1: GOAL-SPOT-BATCH-READY-LIVE-DISPATCH-PROOF-PROOF must remain registered');
      const spotBatchResult = await spotBatch.run(ctx);
      if (!spotBatchResult.ok) return spotBatchResult;

      ctx.recorder.event('simkit.metric', {
        files: TARGET_FILES.length,
        diagnostics: 0,
        priorProofOk: 1,
        spotBatchProofOk: 1,
      });
      return { ok: true };
    },
  },
];
