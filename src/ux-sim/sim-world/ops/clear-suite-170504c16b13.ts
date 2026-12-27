// CLEAR-SUITE-170504C16B13 — Verify remote gate run-timeout cleanup preserves infra marker and removes scratch
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodeRemoteRun, remoteScript } from '../../../self-implement/gate-remote.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CLEAR-SUITE-170504C16B13',
    title: 'Verify remote gate run-timeout cleanup preserves infra marker and removes scratch',
    async run(ctx) {
      const root = mkdtempSync(join(ctx.universeRoot, 'clear-suite-170504c16b13-'));
      const scratchRecordFile = join(root, 'scratch-path');
      const pgidFile = join(root, 'worker-pgid');
      try {
        const fakeHome = join(root, 'home');
        const binDir = join(fakeHome, '.bun', 'bin');
        const slotDir = join(root, 'slots');
        const markerFile = join(root, 'rm-first-fail');
        mkdirSync(binDir, { recursive: true });
        mkdirSync(slotDir, { recursive: true });

        writeFileSync(join(binDir, 'eln'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
        writeFileSync(join(binDir, 'bun'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
        writeFileSync(join(binDir, 'df'), [
          '#!/bin/sh',
          'printf "Filesystem 1024-blocks Used Available Capacity Mounted on\\n"',
          'printf "/dev/fake 16777216 0 16777216 0%% /var/tmp\\n"',
          '',
        ].join('\n'), { mode: 0o755 });
        writeFileSync(join(binDir, 'git'), [
          '#!/bin/sh',
          'if [ "$1" = "clone" ]; then',
          '  for last in "$@"; do :; done',
          '  mkdir -p "$last"',
          'fi',
          'exit 0',
          '',
        ].join('\n'), { mode: 0o755 });
        // Exercise discard's synchronous fallback while leaving the generated script intact.
        writeFileSync(join(binDir, 'mv'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
        writeFileSync(join(binDir, 'rm'), [
          '#!/bin/sh',
          'for a in "$@"; do',
          '  case "$a" in',
          '    */elanous-gate-remote-*/*) ;;',
          '    */elanous-gate-remote-*)',
          `      printf "%s\\n" "$a" > "${scratchRecordFile}"`,
          `      if [ ! -f "${markerFile}" ]; then`,
          `        : > "${markerFile}"`,
          '        echo "rm: cannot remove \'$a/t\': Directory not empty" >&2',
          '        exit 1',
          '      fi',
          '      ;;',
          '  esac',
          'done',
          'exec /bin/rm "$@"',
          '',
        ].join('\n'), { mode: 0o755 });

        const commit = 'a'.repeat(40);
        const script = remoteScript({
          mirror: '~/mirror/elanous-agent.git',
          commit,
          fetchShas: [commit],
          argv: [
            'sh',
            '-c',
            'mkdir -p "$W/t/sub" && : > "$W/t/sub/file" && ps -p $$ -o pgid= > "$TEST_PGID_FILE" && trap "" TERM && exec perl -e \'$SIG{TERM}="IGNORE"; while (1) { sleep 1 }\'',
          ],
          installPwa: false,
          slotDir,
          hostCap: 1,
          runLimitSeconds: 1,
        });

        const run = spawnSync('sh', ['-s'], {
          input: script,
          encoding: 'utf8',
          timeout: 15_000,
          env: {
            ...process.env,
            HOME: fakeHome,
            PATH: `${binDir}:${process.env.PATH}`,
            TEST_PGID_FILE: pgidFile,
          },
        });

        assert.equal(run.error, undefined, run.error ? String(run.error) : undefined);
        const outcome = decodeRemoteRun({ rc: run.status, stdout: run.stdout, stderr: run.stderr }, commit, 'msb1', 10);
        assert.equal(outcome.kind, 'infra');
        assert.equal(outcome.stage, 'run-timeout');
        assert.equal(outcome.reason, 'remote-run-timeout');
        assert.equal(existsSync(markerFile), true, 'expected transient rm Directory not empty failure to trigger');
        assert.equal(existsSync(scratchRecordFile), true, 'expected cleanup() to invoke rm on scratch');
        const scratchPath = readFileSync(scratchRecordFile, 'utf8').trim();
        assert.ok(scratchPath.length > 0, 'expected non-empty scratch path');
        assert.equal(existsSync(scratchPath), false, 'expected scratch directory to be removed after retry');

        const pgid = existsSync(pgidFile) ? Number(readFileSync(pgidFile, 'utf8').trim()) : 0;
        assert.ok(pgid > 1, 'expected worker process group to have started');
        let groupAlive = true;
        try {
          process.kill(-pgid, 0);
        } catch {
          groupAlive = false;
        }
        assert.equal(groupAlive, false, 'expected worker process group to be terminated on timeout');

        ctx.recorder.event('clear-suite.verified', { scene: ctx.scenarioId, stage: outcome.stage, reason: outcome.reason });
        ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0, calls: 2, costUsd: 0, timeMs: 1 });
        return { ok: true };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return simWorldFailure('remote gate run-timeout cleanup check failed', msg);
      } finally {
        if (existsSync(pgidFile)) {
          const pgid = Number(readFileSync(pgidFile, 'utf8').trim());
          if (Number.isSafeInteger(pgid) && pgid > 1) {
            try { process.kill(-pgid, 'SIGKILL'); } catch {}
          }
        }
        if (existsSync(scratchRecordFile)) {
          const scratchPath = readFileSync(scratchRecordFile, 'utf8').trim();
          if (/^\/var\/tmp\/elanous-gate-remote-[A-Za-z0-9]+$/.test(scratchPath)) rmSync(scratchPath, { recursive: true, force: true });
        }
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];
