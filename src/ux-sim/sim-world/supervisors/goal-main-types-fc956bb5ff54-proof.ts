import { spawnSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { restrictedCell } from '../../../kit/requirement-judge/contract-review.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const TARGET_FILES = [
  'src/agent/app-build-plugin.test.ts',
  'src/agent-substrate/self-review-cli.ts',
  'src/cli/recipe-cli.ts',
  'src/kit/requirement-judge/contract-review.ts',
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-FC956BB5FF54-PROOF',
  title: 'Main has none of the FC956BB5FF54 type errors',
  async run(ctx) {
    // Runtime check: contract-review handles undefined contract.universe safely.
    const safeWhenUniverseUndefined = restrictedCell({
      id: 'MAIN-TYPES-FC956BB5FF54',
      title: 'Check undefined universe',
      contract: {
        contract: 'goal-contract@1',
        core: [{
          id: 'C1',
          claim: 'typecheck clean',
          security4: 'none',
          proof: { kind: 'sim', ref: 'supervisors/GOAL-MAIN-TYPES-FC956BB5FF54-PROOF', status: 'new' },
        }],
        edges: [{
          id: 'E1',
          case: 'edge',
          expect: 'pinned',
          proof: { kind: 'sim', ref: 'supervisors/GOAL-MAIN-TYPES-FC956BB5FF54-PROOF', status: 'new' },
        }],
      },
    });
    if (safeWhenUniverseUndefined !== false) {
      return simWorldFailure(`Expected restrictedCell with undefined universe to return false, got ${String(safeWhenUniverseUndefined)}`);
    }

    const repoRoot = process.cwd();
    const tsconfigPath = join(repoRoot, `.tmp-fc956bb5ff54-${process.pid}.json`);
    try {
      writeFileSync(tsconfigPath, JSON.stringify({
        extends: './tsconfig.json',
        include: [],
        files: TARGET_FILES,
      }));
      const tsc = spawnSync('bunx', ['tsc', '--noEmit', '-p', tsconfigPath], {
        cwd: repoRoot,
        encoding: 'utf8',
        timeout: 180_000,
        env: {
          ...process.env,
          NODE_OPTIONS: [process.env.NODE_OPTIONS, '--max-old-space-size=8192'].filter(Boolean).join(' '),
        },
      });
      const output = `${tsc.stdout ?? ''}${tsc.stderr ?? ''}`;
      const matched = output.split(/\r?\n/).filter(line =>
        TARGET_FILES.some(file => line.includes(file))
      );
      const ranCleanly = tsc.status === 0 || (tsc.status !== null && /error TS\d+/.test(output));
      if (!ranCleanly || matched.length > 0) {
        return simWorldFailure(`Type errors remain (status=${String(tsc.status)}): ${matched.join(' | ') || output.slice(0, 400)}`);
      }
      ctx.recorder.event('main-types.fc956bb5ff54.typecheck-clean', {
        files: TARGET_FILES,
        status: tsc.status,
      });
      return { ok: true };
    } finally {
      rmSync(tsconfigPath, { force: true });
    }
  },
}];
