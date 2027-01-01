// ELS-TEST-HOLDER-CLEANUP — prove at the real entry points that an els test ending by pass, fail, or timeout
// leaves zero holder-main / server processes from its state dir, while unrelated holders and the real els stay alive.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import { prodInstanceRoot } from '../../../instance/resolve.js';
import { holderMetaPath, spawnHolderDetached } from '../../../els/holder.js';
import { ELS_TEST_OWNER_ENV, endWithTestOwner } from '../../../els/test-holder-cleanup.js';
import { liveStateRootHolders, reapStateRootHolders } from '../../../els/test-support/els-process-guard.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const FIXTURE = './src/els/test-support/holder-leak.fixture.ts';
const REPO = resolve(import.meta.dir, '../../../..');
const SOCKET_SAFE_TMP = tmpdir().length > 40 ? '/tmp' : tmpdir();
const MODES = ['pass', 'fail', 'hang'] as const;

const alive = (pid: number): boolean => {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const until = async (done: () => boolean, ms: number): Promise<boolean> => {
  for (const stop = Date.now() + ms; Date.now() < stop && !done();) await Bun.sleep(50);
  return done();
};

const killTreePid = async (pid: number): Promise<void> => {
  if (!alive(pid)) return;
  try { process.kill(pid, 'SIGTERM'); } catch { /* already gone */ }
  if (await until(() => !alive(pid), 5_000)) return;
  try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
  await until(() => !alive(pid), 1_000);
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ELS-TEST-HOLDER-CLEANUP',
    title: 'Prove ELS-TEST-HOLDER-CLEANUP with synthetic events at the real entry point',
    async run(ctx) {
      const dirs: string[] = [];
      const temp = (prefix: string): string => {
        const dir = mkdtempSync(join(SOCKET_SAFE_TMP, prefix));
        dirs.push(dir);
        return dir;
      };

      const otherState = temp('els-sim-other-');
      const realElsState = temp('els-sim-real-');
      let othersHolder = 0;
      let realElsPid = 0;
      const modeStates: string[] = [];

      try {
        ctx.recorder.step('setup-unrelated-and-real-els');

        // 1. Unrelated holder in another state dir (no test owner PID).
        othersHolder = spawnHolderDetached({
          stateRoot: otherState,
          paneId: 'p-other',
          cwd: otherState,
          title: 'other',
          command: ['/bin/cat'],
          env: { [ELS_TEST_OWNER_ENV]: '' },
        }).pid;
        if (!(await until(() => existsSync(holderMetaPath(otherState, 'p-other')), 20_000)) || !alive(othersHolder)) {
          return simWorldFailure(`unrelated holder failed to start under ${otherState}`);
        }

        // 2. Real ELS server started at the real CLI entry point without ELS_TEST_OWNER_PID.
        let realText = '';
        void simCli(['side', 'serve'], {
          mode: 'spawn',
          allowPaths: [['side']],
          stateRoot: realElsState,
          cwd: realElsState,
          env: { NODE_ENV: 'development', HERDR_ENV: '', [ELS_TEST_OWNER_ENV]: '' },
          timeoutMs: 600_000,
          onStdout: (chunk: string) => { realText += chunk; },
        });
        await until(() => realText.includes('listening on'), 20_000);
        realElsPid = Number(/\(pid (\d+)\)/.exec(realText)?.[1] ?? 0);
        if (!alive(realElsPid)) {
          return simWorldFailure(`real els server failed to start; stdout=${realText.trim()}`);
        }

        // 3. Operating universe guard: endWithTestOwner must refuse prodInstanceRoot() even if ELS_TEST_OWNER_PID is set,
        // and must refuse any state dir when ELS_TEST_OWNER_PID is unset.
        const savedOwner = process.env[ELS_TEST_OWNER_ENV];
        let prodWatched: boolean;
        let unsetWatched: boolean;
        try {
          process.env[ELS_TEST_OWNER_ENV] = String(process.pid);
          prodWatched = endWithTestOwner(prodInstanceRoot(), () => {});
          delete process.env[ELS_TEST_OWNER_ENV];
          unsetWatched = endWithTestOwner(otherState, () => {});
        } finally {
          if (savedOwner === undefined) delete process.env[ELS_TEST_OWNER_ENV];
          else process.env[ELS_TEST_OWNER_ENV] = savedOwner;
        }
        if (prodWatched !== false || unsetWatched !== false) {
          return simWorldFailure(`expected endWithTestOwner(prod)=false and unset=false; observed prod=${prodWatched} unset=${unsetWatched}`);
        }

        ctx.recorder.event('baselines-alive', {
          engine: ctx.engine,
          othersHolder,
          realElsPid,
          prodWatched,
          unsetWatched,
        });

        // 4. Run all three test-completion modes (pass, fail, hang/timeout) through the real bun test entry point.
        const results = await Promise.all(MODES.map(async (mode) => {
          const state = temp(`els-sim-${mode}-`);
          modeStates.push(state);
          const env: Record<string, string | undefined> = {
            ...process.env,
            HOLDER_LEAK_STATE: state,
            HOLDER_LEAK_MODE: mode,
          };
          const run = Bun.spawn([process.execPath, 'test', FIXTURE], {
            cwd: REPO,
            env,
            stdio: ['ignore', 'ignore', 'pipe'],
          });
          const stderrPromise = new Response(run.stderr).text();
          const leftFile = join(state, 'left.json');
          await until(() => existsSync(leftFile) || run.exitCode !== null, 90_000);
          if (!existsSync(leftFile)) {
            const err = await stderrPromise;
            return { mode, error: `no left.json produced (exit=${run.exitCode}): ${err}` };
          }
          const left = JSON.parse(readFileSync(leftFile, 'utf8')) as Record<'holder' | 'program' | 'server', number>;
          if (mode === 'hang') {
            if (!alive(left.holder) || !alive(left.program) || !alive(left.server)) {
              run.kill('SIGKILL');
              await run.exited;
              return { mode, error: `expected all 3 processes alive before timeout kill; observed ${JSON.stringify(left)}` };
            }
            run.kill('SIGKILL');
          }
          const exitCode = await run.exited;
          const stderr = await stderrPromise;
          if (mode === 'pass' && exitCode !== 0) {
            return { mode, error: `expected exitCode 0 for pass; observed ${exitCode} (${stderr})` };
          }
          if (mode !== 'pass' && exitCode === 0) {
            return { mode, error: `expected non-zero exitCode for ${mode}; observed 0` };
          }

          const cleaned = await until(
            () => !Object.values(left).some(alive) && liveStateRootHolders(state).length === 0,
            15_000,
          );
          const remainingHolders = liveStateRootHolders(state).length;
          const anyAlive = Object.values(left).some(alive);
          ctx.recorder.step(`mode-${mode}`);
          ctx.recorder.event(`mode-${mode}-result`, {
            exitCode,
            cleaned,
            remainingHolders,
            holderAlive: alive(left.holder),
            programAlive: alive(left.program),
            serverAlive: alive(left.server),
          });
          if (!cleaned || remainingHolders !== 0 || anyAlive) {
            return {
              mode,
              error: `${mode}: expected 0 holder-main/server/program alive after test end; observed remainingHolders=${remainingHolders} holderAlive=${alive(left.holder)} programAlive=${alive(left.program)} serverAlive=${alive(left.server)}`,
            };
          }
          return { mode, error: null };
        }));

        const failed = results.find((r) => r.error !== null);
        if (failed?.error) return simWorldFailure(failed.error);

        // 5. Verify unrelated holder and real ELS are still alive after all 3 test runs ended.
        const othersAliveAfter = alive(othersHolder);
        const realElsAliveAfter = alive(realElsPid);
        ctx.recorder.event('post-cleanup-check', {
          othersAliveAfter,
          realElsAliveAfter,
        });
        if (!othersAliveAfter) {
          return simWorldFailure(`expected unrelated holder ${othersHolder} to stay alive; observed dead`);
        }
        if (!realElsAliveAfter) {
          return simWorldFailure(`expected real els server ${realElsPid} to stay alive; observed dead`);
        }

        return { ok: true };
      } finally {
        for (const state of modeStates) await reapStateRootHolders(state);
        await reapStateRootHolders(otherState);
        await killTreePid(othersHolder);
        await killTreePid(realElsPid);
        for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
      }
    },
  },
];
