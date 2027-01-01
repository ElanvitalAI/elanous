// SPOT-GOODBYE-BUDGET-IN-OLD-BASH-C2 — With EPOCHREALTIME present, spot goodbye budget counts down as before
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const script = resolve(import.meta.dir, '../../../../scripts/res/spot-actuator.sh');
const host = 'spot-goodbye-c2';

interface RunCase {
  unsetEpochRealtime: boolean;
  sshSleepS: number;
  statusSleepS: number;
  leavesOnSecond: boolean;
}

function runTerminate(root: string, item: RunCase) {
  const home = mkdtempSync(join(root, 'goodbye-c2-'));
  const file = (name: string) => join(home, name);
  const stub = (name: string, body: string) => writeFileSync(file(name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
  mkdirSync(file('.ssh'));
  stub(
    'ssh',
    `echo ssh >> "$HOME/events"
${item.sshSleepS > 0 ? `# Simulate slow SSH logout.\n/bin/sleep ${item.sshSleepS}` : ''}
exit 0`,
  );
  stub(
    'aws',
    `case "$1 $2" in
  'ec2 describe-instances') echo i-12345678 ;;
  'ec2 terminate-instances') echo terminate >> "$HOME/events" ;;
esac`,
  );
  stub(
    'tailscale',
    `echo status >> "$HOME/events"
n=$(grep -c '^status$' "$HOME/events" || true)
${item.statusSleepS > 0 ? `# Simulate slow tailscale status.\n/bin/sleep ${item.statusSleepS}` : ''}
${
  item.leavesOnSecond
    ? `if [ "$n" -eq 1 ]; then echo '{"Peer":{"k":{"HostName":"${host}","Online":true}}}'; else echo '{"Peer":{}}'; fi`
    : `echo '{"Peer":{"k":{"HostName":"${host}","Online":true}}}'`
}`,
  );
  try {
    const started = performance.now();
    const args = item.unsetEpochRealtime
      ? ['-c', 'unset EPOCHREALTIME; . "$0" "$@"', script, 'terminate', host, '{"provider":"aws","region":"sim"}']
      : [script, 'terminate', host, '{"provider":"aws","region":"sim"}'];
    const result = spawnSync('bash', args, {
      encoding: 'utf8',
      // source: #57677 (30s tailnet goodbye budget + 8s process margin)
      timeout: 38_000,
      killSignal: 'SIGKILL',
      env: {
        NODE_ENV: 'test',
        HOME: home,
        TMPDIR: home,
        ELANOUS_CLOUD_CLI_DIR: home,
        PATH: process.env.PATH ?? '/usr/bin:/bin',
      },
    });
    const elapsedMs = Math.round(performance.now() - started);
    const events = existsSync(file('events')) ? readFileSync(file('events'), 'utf8').trim().split('\n') : [];
    return {
      status: result.status,
      stdout: result.stdout?.trim() ?? '',
      stderr: result.stderr?.trim() ?? '',
      elapsedMs,
      events,
    };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SPOT-GOODBYE-BUDGET-IN-OLD-BASH-C2',
    title: 'With EPOCHREALTIME present, spot goodbye budget counts down as before',
    async run(ctx) {
      const failures: string[] = [];
      const omittedSteps = ['tailscale-status', 'tailscale-status-check', 'tailnet-propagate-wait', 'tailnet-offline-confirm'];

      // C2 + U1: Bash with EPOCHREALTIME counts down to the 30s budget limit when steps are slow
      const c2Budget = runTerminate(ctx.universeRoot, {
        unsetEpochRealtime: false,
        sshSleepS: 10,
        statusSleepS: 12,
        leavesOnSecond: false,
      });
      ctx.recorder.event('spot.goodbye.c2-slow-budget', c2Budget);
      // source: #57677 (30s tailnet_drop budget with EPOCHREALTIME precision + 1.5s process margin)
      const c2MinMs = 28_000;
      const c2MaxMs = 31_500;
      if (
        c2Budget.status !== 0 ||
        c2Budget.stdout !== `{"terminated":"${host}"}` ||
        c2Budget.events.join('|') !== 'ssh|status|status|terminate' ||
        c2Budget.elapsedMs < c2MinMs ||
        c2Budget.elapsedMs > c2MaxMs ||
        !omittedSteps.every(step => c2Budget.stderr.includes(step))
      ) {
        failures.push(`c2-slow-budget: ${JSON.stringify(c2Budget)}`);
      }

      // C2 fast path: Bash with EPOCHREALTIME completes promptly when peer leaves on second check
      const c2Leaves = runTerminate(ctx.universeRoot, {
        unsetEpochRealtime: false,
        sshSleepS: 0,
        statusSleepS: 0,
        leavesOnSecond: true,
      });
      ctx.recorder.event('spot.goodbye.c2-leaves', c2Leaves);
      // source: #57677 (2s propagation sleep + process margin)
      const c2LeavesMaxMs = 8_000;
      if (
        c2Leaves.status !== 0 ||
        c2Leaves.stdout !== `{"terminated":"${host}"}` ||
        c2Leaves.events.join('|') !== 'ssh|status|status|terminate' ||
        c2Leaves.elapsedMs > c2LeavesMaxMs ||
        c2Leaves.stderr !== ''
      ) {
        failures.push(`c2-leaves: ${JSON.stringify(c2Leaves)}`);
      }

      // E1: old Bash fallback (EPOCHREALTIME empty) stays intact as on main
      const e1OldBash = runTerminate(ctx.universeRoot, {
        unsetEpochRealtime: true,
        sshSleepS: 10,
        statusSleepS: 12,
        leavesOnSecond: false,
      });
      ctx.recorder.event('spot.goodbye.e1-old-bash', e1OldBash);
      // source: #57677 (30s tailnet_drop budget)
      const e1MaxMs = 30_000;
      if (
        e1OldBash.status !== 0 ||
        e1OldBash.stdout !== `{"terminated":"${host}"}` ||
        e1OldBash.events.join('|') !== 'ssh|status|status|terminate' ||
        e1OldBash.elapsedMs > e1MaxMs ||
        !omittedSteps.every(step => e1OldBash.stderr.includes(step))
      ) {
        failures.push(`e1-old-bash: ${JSON.stringify(e1OldBash)}`);
      }

      return failures.length
        ? simWorldFailure(failures.join('; '), 'spot goodbye C2 EPOCHREALTIME budget contract failed')
        : { ok: true };
    },
  },
];
