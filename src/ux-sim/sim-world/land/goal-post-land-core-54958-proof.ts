// GOAL-POST-LAND-CORE-54958-PROOF — Both release hosts are attempted after a non-A158 build failure
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { prepareRemote, type Exec } from '../../../../scripts/release-loop/prepare-remote.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const hosts = ['host-one', 'host-two'] as const;
const sha = 'a'.repeat(40);
type PrepareMode = 'non-a158-failure' | 'a158-failure' | 'success';

function runFakePrepare(
  out: string,
  logText: (host: string) => string,
  mode: PrepareMode = 'non-a158-failure',
  runHosts: readonly string[] = hosts,
) {
  const initialHosts: string[] = [];
  const exec: Exec = (command, args, input) => {
    if (command === 'ssh') {
      const host = args[4];
      if (input?.includes('worktree remove')) return { status: 0, stdout: '', stderr: '' };
      initialHosts.push(host);
      if (mode === 'success') {
        return {
          status: 0,
          stdout: `PREPARE_REMOTE_DIR=/tmp/prepare-${host}\nPREPARE_REMOTE_OK=/tmp/prepare-${host}\n`,
          stderr: '',
        };
      }
      return {
        status: 1,
        stdout: `PREPARE_REMOTE_DIR=/tmp/prepare-${host}\n`,
        stderr: mode === 'a158-failure'
          ? 'PREPARE_REMOTE_BUILD_STARTED=1\nA158 Nexus: first-run failed\n'
          : 'PREPARE_REMOTE_BUILD_STARTED=1\nnon-A158 build failure\n',
      };
    }
    if (command !== 'rsync') throw new Error(`unexpected fake command: ${command}`);
    const source = args.at(-2)!;
    const destination = args.at(-1)!;
    if (destination.endsWith('/')) {
      mkdirSync(destination, { recursive: true });
      writeFileSync(join(destination, 'release.json'), JSON.stringify({ sourceCommit: sha }));
    } else {
      mkdirSync(join(destination, '..'), { recursive: true });
      writeFileSync(destination, logText(source.split(':', 1)[0]));
    }
    return { status: 0, stdout: '', stderr: '' };
  };
  const result = prepareRemote({ version: '0.4.31', sha, out, hosts: runHosts, mirror: '~/mirror', exec, log: () => {} });
  return { result, initialHosts };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-POST-LAND-CORE-54958-PROOF',
    title: 'Both release hosts are attempted after a non-A158 build failure',
    async run(ctx) {
      const out = join(ctx.universeRoot, 'release', '0.4.31', 'prepared');
      const twoHost = runFakePrepare(out, (host) => `error: build failed on ${host}\n`);
      const attemptHosts = twoHost.result.attempts.map((attempt) => attempt.host);
      const failureLogs = twoHost.result.attempts.map((attempt) => {
        const file = /log=(.+)$/u.exec(attempt.detail)?.[1];
        return file ? readFileSync(file, 'utf8').trim() : 'missing log';
      });

      const a158Out = join(ctx.universeRoot, 'release', '0.4.31', 'a158-prepared');
      const a158 = runFakePrepare(a158Out, () => 'A158 Nexus: first-run failed\n', 'a158-failure');
      const a158Hosts = a158.result.attempts.map((attempt) => attempt.host);
      const a158CurrentResult = a158.result.ok === false && a158.result.attempts.length === 2
        && JSON.stringify(a158Hosts) === JSON.stringify(['host-one', 'host-two'])
        && a158.result.attempts.every((attempt) => attempt.outcome === 'prepare-failed');
      const successOut = join(ctx.universeRoot, 'release', '0.4.31', 'success-prepared');
      const success = runFakePrepare(successOut, () => '', 'success', ['host-one']);
      const successManifest = JSON.parse(readFileSync(join(successOut, 'release.json'), 'utf8')) as { sourceCommit?: string };
      const successCurrentResult = success.result.ok === true && success.result.host === 'host-one'
        && success.result.attempts.length === 1 && success.result.attempts[0]?.outcome === 'ok'
        && successManifest.sourceCommit === sha;
      const c1 = twoHost.result.ok === false && twoHost.result.attempts.length === 2
        && JSON.stringify(attemptHosts) === JSON.stringify(['host-one', 'host-two'])
        && JSON.stringify(failureLogs) === JSON.stringify(['error: build failed on host-one', 'error: build failed on host-two']);
      const e1 = a158CurrentResult && successCurrentResult;
      const u1 = twoHost.initialHosts.length === 2
        && JSON.stringify(twoHost.initialHosts) === JSON.stringify(['host-one', 'host-two'])
        && failureLogs.every((line) => line.startsWith('error: build failed on '));

      ctx.recorder.event('done-when', {
        cell: 'POST-LAND-CORE-54958',
        synthetic: true,
        C1: 'two non-A158 build failures attempted and retained; overall result failed',
        E1: 'A158 multi-host failure stays failed and a successful prepare stays successful',
        U1: 'synthetic hosts produced two independent failure logs',
        checks: { C1: c1, E1: e1, U1: u1 },
      });
      if (!c1 || !e1 || !u1) {
        return simWorldFailure(
          `C1=${c1} E1=${e1} U1=${u1}; A158=${a158CurrentResult}; success=${successCurrentResult}; attempts=${JSON.stringify(twoHost.result.attempts)}; logs=${JSON.stringify(failureLogs)}`,
          'release host failure checks did not match independent literals',
        );
      }
      rmSync(a158Out, { recursive: true, force: true });
      rmSync(successOut, { recursive: true, force: true });
      return { ok: true };
    },
  },
];
