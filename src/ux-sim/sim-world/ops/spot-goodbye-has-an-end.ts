// The shipped terminate actuator is exercised with only SSH, tailscale and cloud CLI edges replaced.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const script = resolve(import.meta.dir, '../../../../scripts/res/spot-actuator.sh');
const host = 'spot-goodbye-sim';

function terminate(root: string, mode: string) {
  const home = mkdtempSync(join(root, 'goodbye-'));
  const file = (name: string) => join(home, name);
  const stub = (name: string, body: string) => writeFileSync(file(name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
  mkdirSync(file('.ssh'));
  stub('ssh', 'exit 0');
  stub('aws', `case "$1 $2" in
    'ec2 describe-instances') echo i-12345678 ;;
    'ec2 terminate-instances') echo terminate >> "$HOME/events" ;;
  esac`);
  stub('tailscale', `echo status >> "$HOME/events"
    case "$MODE" in
      hang) exec /bin/sleep 60 ;;
      broken) echo 'broken text' ;;
      leaves) n=$(wc -l < "$HOME/events"); if [ "$n" -eq 1 ]; then echo '{"Peer":{"k":{"HostName":"${host}","Online":true}}}'; else echo '{"Peer":{}}'; fi ;;
    esac`);
  try {
    const started = performance.now();
    const result = spawnSync('bash', [script, 'terminate', host, '{"provider":"aws","region":"sim"}'], {
      encoding: 'utf8', timeout: 35_000, killSignal: 'SIGKILL',
      env: { NODE_ENV: 'test', HOME: home, TMPDIR: home, ELANOUS_CLOUD_CLI_DIR: home, MODE: mode },
    });
    const elapsedMs = Math.round(performance.now() - started);
    const events = existsSync(file('events')) ? readFileSync(file('events'), 'utf8').trim().split('\n') : [];
    return { status: result.status, stdout: result.stdout?.trim(), elapsedMs, events };
  } finally { rmSync(home, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-GOODBYE-HAS-AN-END',
  title: 'A rented server is not held by an unreadable tailnet status',
  async run(ctx) {
    const cases = [
      { mode: 'hang', events: ['status', 'terminate'], maxMs: 34_000 },
      { mode: 'broken', events: ['status', 'terminate'], maxMs: 2_000 },
      { mode: 'leaves', events: ['status', 'status', 'terminate'], maxMs: 8_000 },
    ];
    const failures: string[] = [];
    for (const item of cases) {
      const observed = terminate(ctx.universeRoot, item.mode);
      const expected = { status: 0, stdout: `{"terminated":"${host}"}`, events: item.events, maxMs: item.maxMs };
      ctx.recorder.event('spot.goodbye.terminate', { mode: item.mode, expected, observed });
      if (observed.status !== expected.status || observed.stdout !== expected.stdout ||
          observed.events.join('|') !== expected.events.join('|') || observed.elapsedMs > expected.maxMs) {
        failures.push(`${item.mode}: expected ${JSON.stringify(expected)} observed ${JSON.stringify(observed)}`);
      }
    }
    return failures.length ? simWorldFailure(failures.join('; '), 'spot goodbye did not meet the termination contract') : { ok: true };
  },
}];
