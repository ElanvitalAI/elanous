// TEST-CHILD-ENDS-WITH-ITS-PARENT — Test-launched eln processes exit when their parent test disappears
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isPidAlive } from '../../../process/pid-liveness.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitForFile(path: string, timeoutMs = 10_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(path)) {
      const text = readFileSync(path, 'utf8').trim();
      if (text.length > 0) return text;
    }
    await sleep(50);
  }
  throw new Error(`timed out waiting for ${path}`);
}

async function waitForExit(pid: number, timeoutMs = 10_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isPidAlive(pid)) return true;
    await sleep(100);
  }
  return !isPidAlive(pid);
}

function killPid(pid: number | undefined): void {
  if (!pid || !Number.isInteger(pid) || pid <= 0) return;
  try { process.kill(-pid, 'SIGKILL'); } catch { /* not a group leader */ }
  try { process.kill(pid, 'SIGKILL'); } catch { /* already dead */ }
}

function cleanChildEnv(extra: Record<string, string | undefined>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of [
    'NODE_ENV', 'BUN_TEST', 'ELANOUS_TEST_RUNNER', 'ELANOUS_SIMKIT_RUN_ID',
    'ELANOUS_TEST_HOME', 'ELANOUS_SIM_UNIVERSE', 'ELANOUS_REMOTE_UNIVERSE',
    'ELANOUS_UX_SIM_RUN_ID', 'ELANOUS_STATE_DIR', 'ELANOUS_STATE_DIR_SOURCE',
    'ELANOUS_CONFIG_DIR', 'ELANOUS_CAPSULE_PROD_DISPATCH',
    'ELANOUS_NEXUS_BG_PARENT', 'ELANOUS_DETACHED', 'ELANOUS_KEEP_ALIVE_ON_PARENT_EXIT',
  ]) {
    delete env[key];
  }
  env.ELN_BIN = join(REPO_ROOT, 'bin', 'elanous.mjs');
  for (const [k, v] of Object.entries(extra)) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }
  return env;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'TEST-CHILD-ENDS-WITH-ITS-PARENT',
    title: 'Test-launched eln processes exit when their parent test disappears',
    async run(ctx) {
      const pidsToCleanup: number[] = [];
      try {
        const base = ctx.universeRoot;
        const fakeBin = join(base, 'bin');
        mkdirSync(fakeBin, { recursive: true });
        const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
        // Fake git blocks during `land graph tick` to reproduce a long-running/stuck graph tick.
        const fakeGit = join(fakeBin, 'git');
        writeFileSync(
          fakeGit,
          `#!/bin/sh\nif [ "$1" = "rev-parse" ] || [ "$1" = "status" ] || [ "$1" = "symbolic-ref" ]; then\n  exec sleep 60\nfi\nexec '${realGit}' "$@"\n`,
        );
        chmodSync(fakeGit, 0o755);

        const repoDir = join(base, 'repo');
        mkdirSync(repoDir, { recursive: true });
        execFileSync(realGit, ['init', '-q', '-b', 'main'], { cwd: repoDir });

        const pathWithFakeGit = `${fakeBin}:${process.env.PATH ?? ''}`;

        // 1. C1 + U1 + E1: Test parent starts `land graph tick` in its own test folder.
        const testDir1 = join(base, 'test-state-1');
        mkdirSync(testDir1, { recursive: true });
        const childPidFile1 = join(base, 'child1.pid');
        const childLog1 = join(base, 'child1.log');

        const parentScript1 = `
          const { spawn } = require('node:child_process');
          const { openSync, writeFileSync } = require('node:fs');
          const logFd = openSync(${JSON.stringify(childLog1)}, 'a');
          const child = spawn(process.execPath, [process.env.ELN_BIN, '--test-state-dir', ${JSON.stringify(testDir1)}, 'land', 'graph', 'tick'], {
            cwd: ${JSON.stringify(repoDir)},
            stdio: ['ignore', logFd, logFd],
            env: process.env,
          });
          writeFileSync(${JSON.stringify(childPidFile1)}, String(child.pid));
          setInterval(() => {}, 10000);
        `;
        const parent1 = spawn(process.execPath, ['-e', parentScript1], {
          cwd: repoDir,
          stdio: 'ignore',
          env: cleanChildEnv({
            PATH: pathWithFakeGit,
            NODE_ENV: 'test',
            ELANOUS_TEST_PARENT_POLL_MS: '150',
          }),
        });
        if (parent1.pid) pidsToCleanup.push(parent1.pid);

        const childPid1 = Number(await waitForFile(childPidFile1));
        pidsToCleanup.push(childPid1);
        ctx.recorder.event('spawned-test-graph-tick', { parentPid: parent1.pid, childPid: childPid1 });

        // E1: While parent is alive past multiple poll intervals, child stays alive.
        await sleep(500);
        assert.equal(isPidAlive(childPid1), true, 'E1: child eln must keep running while parent test is alive');

        // U1 / C1: Kill parent test process; child must exit within 1 minute and log why.
        parent1.kill('SIGKILL');
        const exited1 = await waitForExit(childPid1, 10_000);
        assert.equal(exited1, true, 'C1/U1: child eln must exit within 1 minute after parent test disappears');

        const logText1 = readFileSync(childLog1, 'utf8');
        assert.ok(
          logText1.includes('[test-parent-watch] exiting: parent test process'),
          `C1/U1: expected exit reason in log, got: ${logText1}`,
        );
        ctx.recorder.event('test-child-exited-on-parent-death', { childPid: childPid1, logMatched: true });

        // 2. E2a: Human/ops command (no test signals) keeps running when its parent exits.
        const opsDir = join(base, 'ops-config');
        mkdirSync(opsDir, { recursive: true });
        const childPidFile2 = join(base, 'child2.pid');
        const parentScript2 = `
          const { spawn } = require('node:child_process');
          const { writeFileSync } = require('node:fs');
          const child = spawn(process.execPath, [process.env.ELN_BIN, '--config-dir', ${JSON.stringify(opsDir)}, 'land', 'graph', 'tick'], {
            cwd: ${JSON.stringify(repoDir)},
            stdio: 'ignore',
            env: process.env,
          });
          writeFileSync(${JSON.stringify(childPidFile2)}, String(child.pid));
          setTimeout(() => process.exit(0), 100);
        `;
        const parent2 = spawn(process.execPath, ['-e', parentScript2], {
          cwd: repoDir,
          stdio: 'ignore',
          env: cleanChildEnv({
            PATH: pathWithFakeGit,
            ELANOUS_TEST_PARENT_POLL_MS: '150',
          }),
        });
        if (parent2.pid) pidsToCleanup.push(parent2.pid);

        const childPid2 = Number(await waitForFile(childPidFile2));
        pidsToCleanup.push(childPid2);
        await sleep(600);
        assert.equal(isPidAlive(childPid2), true, 'E2a: human/ops eln must keep running after parent exits');
        ctx.recorder.event('ops-child-survived-parent-exit', { childPid: childPid2 });

        // 3. E2b: Intentionally detached test command (detached: true / setsid) keeps running when parent exits.
        const testDir3 = join(base, 'test-state-3');
        mkdirSync(testDir3, { recursive: true });
        const childPidFile3 = join(base, 'child3.pid');
        const parentScript3 = `
          const { spawn } = require('node:child_process');
          const { writeFileSync } = require('node:fs');
          const child = spawn(process.execPath, [process.env.ELN_BIN, '--test-state-dir', ${JSON.stringify(testDir3)}, 'land', 'graph', 'tick'], {
            cwd: ${JSON.stringify(repoDir)},
            detached: true,
            stdio: 'ignore',
            env: process.env,
          });
          child.unref();
          writeFileSync(${JSON.stringify(childPidFile3)}, String(child.pid));
          setTimeout(() => process.exit(0), 100);
        `;
        const parent3 = spawn(process.execPath, ['-e', parentScript3], {
          cwd: repoDir,
          stdio: 'ignore',
          env: cleanChildEnv({
            PATH: pathWithFakeGit,
            NODE_ENV: 'test',
            ELANOUS_TEST_PARENT_POLL_MS: '150',
          }),
        });
        if (parent3.pid) pidsToCleanup.push(parent3.pid);

        const childPid3 = Number(await waitForFile(childPidFile3));
        pidsToCleanup.push(childPid3);
        await sleep(600);
        assert.equal(isPidAlive(childPid3), true, 'E2b: intentionally detached eln must keep running after parent exits');
        ctx.recorder.event('detached-child-survived-parent-exit', { childPid: childPid3 });

        ctx.recorder.event('simkit.metric', { tasks: 4, completed: 4, hints: 0, calls: 3, costUsd: 0, timeMs: 1700 });
        return { ok: true };
      } catch (err) {
        return simWorldFailure(err instanceof Error ? err.message : String(err), 'TEST-CHILD-ENDS-WITH-ITS-PARENT failed');
      } finally {
        for (const pid of pidsToCleanup) killPid(pid);
      }
    },
  },
];
