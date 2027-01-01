// SPOT-GOODBYE-BUDGET-IN-OLD-BASH — With EPOCHREALTIME empty, slow goodbye steps finish within 30s and name unfinished steps
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const script = resolve(import.meta.dir, '../../../../scripts/res/spot-actuator.sh');
const host = 'spot-goodbye-oldbash';

interface RunCase {
  name: string;
  unsetEpochRealtime: boolean;
  sshSleepS: number;
  statusSleepS: number;
  leavesOnSecond: boolean;
}

function runTerminate(root: string, item: RunCase) {
  const home = mkdtempSync(join(root, 'goodbye-oldbash-'));
  const file = (name: string) => join(home, name);
  const stub = (name: string, body: string) => writeFileSync(file(name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
  mkdirSync(file('.ssh'));
  // Simulate slow SSH / tailscale CLI steps to exercise the 30s goodbye budget.
  stub(
    'ssh',
    `echo ssh >> "$HOME/events"
${item.sshSleepS > 0 ? `# Simulate a slow SSH logout step.\n/bin/sleep ${item.sshSleepS}` : ''}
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
${item.statusSleepS > 0 ? `# Simulate a slow tailscale status call.\n/bin/sleep ${item.statusSleepS}` : ''}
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
      // source: #57677 (30s tailnet goodbye budget + 8s process startup/margin)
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
    id: 'SPOT-GOODBYE-BUDGET-IN-OLD-BASH',
    title: 'With EPOCHREALTIME empty, slow goodbye steps finish within 30s and name unfinished steps',
    async run(ctx) {
      const failures: string[] = [];

      // C1 + U1: EPOCHREALTIME empty (Bash 3.2), every goodbye step is slow -> finishes within 30s budget and names every omitted step
      const slowAll = runTerminate(ctx.universeRoot, {
        name: 'old-bash-slow-steps',
        unsetEpochRealtime: true,
        sshSleepS: 10,
        statusSleepS: 12,
        leavesOnSecond: false,
      });
      ctx.recorder.event('spot.goodbye.old-bash-slow-steps', slowAll);
      // source: #57677 (30s tailnet_drop budget)
      const slowAllMaxMs = 30_000;
      const slowAllOmitted = ['tailscale-status', 'tailscale-status-check', 'tailnet-propagate-wait', 'tailnet-offline-confirm'];
      if (
        slowAll.status !== 0 ||
        slowAll.stdout !== `{"terminated":"${host}"}` ||
        slowAll.events.join('|') !== 'ssh|status|status|terminate' ||
        slowAll.elapsedMs > slowAllMaxMs ||
        !slowAllOmitted.every(step => slowAll.stderr.includes(step))
      ) {
        failures.push(`old-bash-slow-steps: ${JSON.stringify(slowAll)}`);
      }

      // C1 edge: EPOCHREALTIME empty, first goodbye step (ssh logout) hangs past 15s -> bounded and names every omitted step
      const slowSsh = runTerminate(ctx.universeRoot, {
        name: 'old-bash-slow-ssh',
        unsetEpochRealtime: true,
        sshSleepS: 20,
        statusSleepS: 0,
        leavesOnSecond: false,
      });
      ctx.recorder.event('spot.goodbye.old-bash-slow-ssh', slowSsh);
      // source: #57677 (15s ssh timeout + 3s process margin)
      const slowSshMaxMs = 18_000;
      const slowSshOmitted = ['tailscale-logout', 'tailscale-status', 'tailscale-status-check', 'tailnet-propagate-wait', 'tailnet-offline-confirm'];
      if (
        slowSsh.status !== 0 ||
        slowSsh.stdout !== `{"terminated":"${host}"}` ||
        slowSsh.events.join('|') !== 'ssh|terminate' ||
        slowSsh.elapsedMs > slowSshMaxMs ||
        !slowSshOmitted.every(step => slowSsh.stderr.includes(step))
      ) {
        failures.push(`old-bash-slow-ssh: ${JSON.stringify(slowSsh)}`);
      }

      // E1: newer Bash with EPOCHREALTIME counts down to the 30s budget limit when steps are slow
      const newBashBudget = runTerminate(ctx.universeRoot, {
        name: 'new-bash-slow-budget',
        unsetEpochRealtime: false,
        sshSleepS: 10,
        statusSleepS: 12,
        leavesOnSecond: false,
      });
      ctx.recorder.event('spot.goodbye.new-bash-slow-budget', newBashBudget);
      // source: #57677 (30s tailnet_drop budget with EPOCHREALTIME precision + 1.5s process margin)
      const newBashBudgetMinMs = 28_000;
      const newBashBudgetMaxMs = 31_500;
      if (
        newBashBudget.status !== 0 ||
        newBashBudget.stdout !== `{"terminated":"${host}"}` ||
        newBashBudget.events.join('|') !== 'ssh|status|status|terminate' ||
        newBashBudget.elapsedMs < newBashBudgetMinMs ||
        newBashBudget.elapsedMs > newBashBudgetMaxMs ||
        !slowAllOmitted.every(step => newBashBudget.stderr.includes(step))
      ) {
        failures.push(`new-bash-slow-budget: ${JSON.stringify(newBashBudget)}`);
      }

      // E1: newer Bash with EPOCHREALTIME also completes normally when peer leaves quickly
      const newBash = runTerminate(ctx.universeRoot, {
        name: 'new-bash-leaves',
        unsetEpochRealtime: false,
        sshSleepS: 0,
        statusSleepS: 0,
        leavesOnSecond: true,
      });
      ctx.recorder.event('spot.goodbye.new-bash-leaves', newBash);
      // source: #57677 (2s propagation sleep + process margin)
      const newBashMaxMs = 8_000;
      if (
        newBash.status !== 0 ||
        newBash.stdout !== `{"terminated":"${host}"}` ||
        newBash.events.join('|') !== 'ssh|status|status|terminate' ||
        newBash.elapsedMs > newBashMaxMs ||
        newBash.stderr !== ''
      ) {
        failures.push(`new-bash-leaves: ${JSON.stringify(newBash)}`);
      }

      return failures.length
        ? simWorldFailure(failures.join('; '), 'spot goodbye old-bash budget contract failed')
        : { ok: true };
    },
  },
];
