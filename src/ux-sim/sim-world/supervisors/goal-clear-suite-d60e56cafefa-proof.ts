import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { devVersion } from '../../../release-loop/checklist.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const COORD_CASES = [
  '같은 자리 요약 둘이 동시에 돌아도 보고를 두 번 세지 않는다 (round 2 must-fix · 실행 간 잠금)',
  '두 시간 창의 보고를 칸별로 세고 status 원장 차이만 더하며 재실행에는 커서가 이긴다',
  '반복 --version 은 해당 판들을 함께 읽고 기본 판 대신 지정 판을 읽는다',
] as const;

const EXTRA_CASES = [
  {
    file: 'scripts/fleet/node-setup.test.ts',
    passLine: '(pass) minio light-worker executes its installed entrypoint only outside inspection windows',
  },
  {
    file: 'scripts/public-export-test-run.test.ts',
    passLine: '(pass) an export-only import error with a summary is unmeasurable, not a clean comparison',
  },
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-CLEAR-SUITE-D60E56CAFEFA-PROOF',
    title: 'CLEAR-SUITE-D60E56CAFEFA verification and repair',
    async run(ctx) {
      const tmpRoot = join(ctx.universeRoot, 'tmp');
      const stateRoot = join(ctx.universeRoot, 'state');
      const home = join(ctx.universeRoot, 'home');
      const coord = join(home, '.elanous', 'coord');
      const version = devVersion().replace(/-dev\.\d+$/, '');
      const release = join(home, '.elanous', 'release', version);
      mkdirSync(tmpRoot, { recursive: true });
      mkdirSync(stateRoot, { recursive: true });
      mkdirSync(coord, { recursive: true });
      mkdirSync(release, { recursive: true });

      const isolatedEnv: NodeJS.ProcessEnv = {
        ...process.env,
        TMPDIR: tmpRoot,
        ELANOUS_STATE_DIR: stateRoot,
        ELANOUS_STATE_DIR_SOURCE: 'test',
      };

      try {
        // C1 / U1: Run the repaired coord-digest suite inside an isolated test universe.
        const coordRun = Bun.spawnSync(['bun', 'test', 'scripts/coord-digest.test.ts'], {
          cwd: resolve('.'),
          env: isolatedEnv,
          stdout: 'pipe',
          stderr: 'pipe',
        });
        const coordOut = `${new TextDecoder().decode(coordRun.stdout)}\n${new TextDecoder().decode(coordRun.stderr)}`;
        if (coordRun.exitCode !== 0) {
          return simWorldFailure(
            `coord-digest.test.ts exited ${coordRun.exitCode}: ${coordOut.slice(0, 400)}`,
            'coord-digest.test.ts failed in isolated test universe',
          );
        }
        for (const name of COORD_CASES) {
          assert.ok(coordOut.includes(`(pass) coord digest > ${name}`), `missing pass line for: ${name}`);
        }

        // Verify the repaired node-setup and public-export-test-run cases in the same isolated universe.
        for (const entry of EXTRA_CASES) {
          const run = Bun.spawnSync(['bun', 'test', entry.file], {
            cwd: resolve('.'),
            env: isolatedEnv,
            stdout: 'pipe',
            stderr: 'pipe',
          });
          const out = `${new TextDecoder().decode(run.stdout)}\n${new TextDecoder().decode(run.stderr)}`;
          if (run.exitCode !== 0) {
            return simWorldFailure(
              `${entry.file} exited ${run.exitCode}: ${out.slice(0, 400)}`,
              `${entry.file} failed in isolated test universe`,
            );
          }
          assert.ok(out.includes(entry.passLine), `missing pass line in ${entry.file}: ${entry.passLine}`);
        }

        // E1: Drive the real coord-digest.ts entrypoint against synthetic fixtures in ctx.universeRoot.
        const now = Date.now();
        const at = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
        writeFileSync(join(release, 'checklist.json'), JSON.stringify({
          version,
          released: '',
          dev: version,
          items: [],
          history: [
            { at: at(20), by: 'OP', id: 'K6', field: 'status', from: 'yellow', to: 'green', released: '', dev: version },
          ],
        }));
        writeFileSync(join(coord, 'MK-reports.jsonl'), [
          { id: 1, created_at: at(15), login: 'tc-login', body: '**[TC]** 10:05 → OP · 보고 · K6' },
          { id: 2, created_at: at(10), login: 'ux-login', body: '**[UX]** 10:10 → OP · 보고 · K6' },
        ].map((entry) => JSON.stringify(entry)).join('\n') + '\n');

        const cliEnv: NodeJS.ProcessEnv = { ...process.env, HOME: home, TMPDIR: tmpRoot };
        delete cliEnv.ELANOUS_STATE_DIR;
        delete cliEnv.ELANOUS_STATE_DIR_SOURCE;
        delete cliEnv.ELANOUS_HQ_UNIVERSE;
        delete cliEnv.ELANOUS_CONFIG_DIR;

        const cliRun = Bun.spawnSync(['bun', resolve('scripts/coord-digest.ts'), '--track', 'MK', '--since', '2h', '--json'], {
          cwd: home,
          env: cliEnv,
          stdout: 'pipe',
          stderr: 'pipe',
        });
        assert.equal(cliRun.exitCode, 0, `coord-digest.ts failed: ${new TextDecoder().decode(cliRun.stderr)}`);
        const digest = JSON.parse(new TextDecoder().decode(cliRun.stdout)) as {
          totals: { reports: number; cells: number; statusChanges: number };
        };
        assert.deepEqual(digest.totals, { reports: 2, cells: 1, statusChanges: 1 });

        ctx.recorder.event('clear.suite.verified', {
          coordCases: COORD_CASES.length,
          extraFiles: EXTRA_CASES.map((entry) => entry.file),
          totals: digest.totals,
        });
        ctx.recorder.event('simkit.metric', {
          tasks: 6,
          completed: 6,
          hints: 0,
          calls: 4,
          costUsd: 0,
          timeMs: 1,
        });
        return { ok: true };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return simWorldFailure(message, message);
      }
    },
  },
];
