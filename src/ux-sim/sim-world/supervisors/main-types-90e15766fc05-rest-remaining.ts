// MAIN-TYPES-90E15766FC05-REST-REMAINING: verify the specified files with real dependency checks (no stubs) and pin the delivered proof.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldScenarios as originalProof } from './goal-main-types-90e15766fc05-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const targetFiles = [
  'src/release-loop/rehearsal-six-lines.test.ts',
  'src/worker/capsule-salvage-push.ts',
];

const directDeps = [
  ...targetFiles,
  'src/release-loop/rehearsal-six-lines.ts',
  'src/worker/body-lease.ts',
  'src/worker/capsule-policy-block.ts',
  'src/worker/child-harness-continue.ts',
];

// Separate existing main diagnostics outside the target files; unknown errors fail closed.
const unrelated = [
  'src/display/coordinator.ts(2504,40): error TS2871:',
  'src/loop-agent/v3/scale-dispatch-work.ts(13,23): error TS2345:',
];

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'MAIN-TYPES-90E15766FC05-REST-REMAINING',
    title: 'Verify MAIN-TYPES-90E15766FC05 files with real dependency checks',
    async run(ctx) {
      const prior = originalProof[0];
      if (!prior) return simWorldFailure('Original MAIN-TYPES-90E15766FC05 proof is missing');
      const priorResult = await prior.run(ctx);
      if (!priorResult.ok) return priorResult;

      const root = resolve(import.meta.dir, '../../../..');
      mkdirSync(ctx.universeRoot, { recursive: true });
      const modules = join(ctx.universeRoot, 'node_modules');
      if (!existsSync(modules)) symlinkSync(join(root, 'node_modules'), modules, 'dir');
      const config = join(ctx.universeRoot, 'tsconfig.json');
      writeFileSync(config, JSON.stringify({
        extends: join(root, 'tsconfig.json'),
        compilerOptions: { noEmit: true },
        files: targetFiles.map(file => join(root, file)),
        include: [],
      }));

      const check = spawnSync(join(root, 'node_modules/.bin/tsgo'), ['--project', config, '--pretty', 'false'], {
        cwd: root,
        encoding: 'utf8',
        timeout: 120_000,
        maxBuffer: 4 * 1024 * 1024,
      });
      if (check.error || check.signal || check.status === null) {
        return simWorldFailure(`type checker did not complete: ${check.error?.message ?? check.signal ?? 'unknown'}`);
      }

      const output = check.stdout + check.stderr;
      const diagnostics = output.split('\n').filter(line => /error TS\d+:/.test(line));
      const target = diagnostics.filter(line => directDeps.some(file => line.includes(file)));
      const unexpected = diagnostics.filter(line => !unrelated.some(prefix => line.startsWith(prefix)));
      const complete = (check.status === 0 && output.trim() === '') || (check.status === 1 && diagnostics.length > 0);

      ctx.recorder.event('type-diagnostics', { status: check.status, diagnostics, target, unexpected });
      if (!complete || target.length !== 0 || unexpected.length !== 0) {
        return simWorldFailure(
          `type-check status ${check.status}; target=${target.join(' | ')}; unexpected=${unexpected.join(' | ')}; output=${output}`,
        );
      }
      return { ok: true };
    },
  },
];
