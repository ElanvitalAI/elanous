// Fake systemd is the external boundary; launch and harvest use shipped code.
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { bodyScopeFunction } from '../../../kit/fleet-conductor/body-scope.js';
import { readBatchScript } from '../../../kit/fleet-conductor/batch-read.js';
import { readFleetBatchExit } from '../../../kit/fleet-conductor/remote-fleet-batch.js';
import { causeOf, loadCausePolicy } from '../../../kit/fleet-conductor/failure-causes.js';
import { loadFleetBatchPolicy } from '../../../worker/fleet-batch-capacity.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { fleetUniverseCase } from './remote-child-test-universe-6.js';

export function redOf(root: string): string | null {
  const bin = join(root, 'bin'), state = join(root, 'state');
  mkdirSync(bin, { recursive: true }); mkdirSync(state, { recursive: true });
  const executable = (name: string, body: string) => {
    const file = join(bin, name); writeFileSync(file, `#!/bin/sh\n${body}\n`); chmodSync(file, 0o755);
  };
  executable('uname', 'echo "${FAKE_OS:-Linux}"');
  executable('loginctl', 'echo yes');
  executable('awk', `case "$*" in *MemTotal*) echo 16777216000 ;; *) exec /usr/bin/awk "$@" ;; esac`);
  executable('systemctl', `
case "$*" in
  *show-environment*) [ "\${NO_MANAGER:-0}" != 1 ]; exit $? ;;
  *set-property*) echo "$*" >> "$STATE/properties"; printf '%s\\n' "$*" > "$STATE/config" ;;
  *MemoryMax*) if [ -f "$STATE/config" ]; then sed -n 's/.*MemoryMax=\\([0-9]*\\).*/\\1/p' "$STATE/config"; else echo infinity; fi ;;
  *MemorySwapMax*) if [ -f "$STATE/config" ]; then echo 0; else echo infinity; fi ;;
  *ControlGroup*) echo /bodies ;;
  *TasksMax*) if [ -f "$STATE/config" ]; then sed -n 's/.*TasksMax=\\([0-9]*\\).*/\\1/p' "$STATE/config"; else echo infinity; fi ;;
esac`);
  // A real lock, for macOS too: two bodies start at once below, and only one of them may set the limit.
  executable('flock', `exec perl -e 'use Fcntl ":flock"; open(F, ">&=9") or exit 1; flock(F, LOCK_EX) or exit 1'`);
  executable('systemd-run', `[ "\${NO_SCOPE:-0}" != 1 ] || { echo 'Unknown assignment: OOMPolicy=continue' >&2; exit 1; }; case "$*" in *' -- true') exit 0 ;; esac; echo "$*" >> "$STATE/scopes"; while [ "$#" -gt 0 ] && [ "$1" != -- ]; do shift; done; shift; exec "$@"`);
  mkdirSync(join(root, 'cgroup/bodies'), { recursive: true });
  const hits = (memory: number, tasks: number) => { writeFileSync(join(root, 'cgroup/bodies/memory.events'), `low 0\noom 0\noom_kill ${memory}\n`); writeFileSync(join(root, 'cgroup/bodies/pids.events'), `max ${tasks}\n`); };
  hits(3, 5);   // earlier hits of this server are not this body's
  const env = { ELN_CGROUP_ROOT: join(root, 'cgroup'), ...process.env, PATH: `${bin}:${process.env.PATH}`, XDG_RUNTIME_DIR: root, STATE: state };
  const launch = (body: string, extra: Record<string, string> = {}) => spawnSync('bash', ['-c', `${bodyScopeFunction()}\n${body}`], { cwd: root, env: { ...env, ...extra }, encoding: 'utf8' });
  const { bodyServerRoomMb, bodyServerTasksMax } = loadFleetBatchPolicy();
  // Two independent batches overlap, one body dies, and the second completes.
  const first = launch(`(eln_body_start sh -c 'kill -KILL $$' >bad.out 2>bad.err; echo $? >bad.rc) &
(eln_body_start sh -c 'sleep .1; echo alive >good.out' >other.out 2>other.err; echo $? >good.rc) &
wait
eln_body_start sh -c 'echo server-alive >server.out'`);
  if (first.status !== 0) return `server did not continue: ${first.stderr}`;
  const props = readFileSync(join(state, 'properties'), 'utf8').trim().split('\n');
  const expected = 16777216000 - bodyServerRoomMb! * 1048576;
  if (props.length !== 1 || !props[0]!.includes(`MemoryMax=${expected}`) || !props[0]!.includes('MemorySwapMax=0') || !props[0]!.includes(`TasksMax=${bodyServerTasksMax}`)) return `shared server policy wrong: ${props}`;
  const scopes = readFileSync(join(state, 'scopes'), 'utf8').trim().split('\n');
  if (scopes.length !== 3 || scopes.some(s => !s.includes('--scope') || !s.includes('--slice=eln-bodies.slice'))) return `batches did not share one slice: ${scopes}`;
  if (readFileSync(join(root, 'bad.rc'), 'utf8').trim() !== '137' || readFileSync(join(root, 'good.rc'), 'utf8').trim() !== '0' || !readFileSync(join(root, 'good.out'), 'utf8').includes('alive') || !readFileSync(join(root, 'server.out'), 'utf8').includes('server-alive')) return 'body failure stopped its peer or server';
  // Exercise real harvesting and cause mapping on the failing body's files.
  writeFileSync(join(root, 'batch.rc'), readFileSync(join(root, 'bad.rc')));
  writeFileSync(join(root, 'batch.err'), readFileSync(join(root, 'bad.err')));
  writeFileSync(join(root, 'batch.out'), 'partial output\n');
  const harvest = spawnSync('sh', ['-c', readBatchScript(root, 'scene-batch')], { cwd: root, encoding: 'utf8' });
  const outcome = readFleetBatchExit(harvest.stdout);
  if (harvest.status !== 0 || typeof outcome === 'string' || !outcome.died?.includes('ELN_BODY_RESOURCE_LIMIT_OR_SIGKILL') || causeOf({ class: 'lost', reason: outcome.died }, loadCausePolicy()).cause !== 'body-resource-limit-or-sigkill') return `goal lost the reason: ${harvest.stdout}`;
  // The words say which limit it was, and say «from outside» when it was neither.
  for (const [memory, tasks, words] of [[4, 5, /used up their memory \(\d+ GB\)/], [4, 6, /used up their processes \(\d+\)/], [4, 6, /ended from outside/]] as const) {
    const died = launch(`eln_body_start sh -c 'printf "low 0\\noom 0\\noom_kill ${memory}\\n" > "$ELN_CGROUP_ROOT/bodies/memory.events"; echo "max ${tasks}" > "$ELN_CGROUP_ROOT/bodies/pids.events"; kill -KILL $$'`);
    if (died.status !== 137 || !words.test(died.stderr)) return `the reason is wrong: wanted ${words}, got ${died.stderr}`;
  }
  const boxed = readFileSync(join(state, 'scopes'), 'utf8').trim().split('\n').length;
  // A server where no limit can be set still starts the body: an old systemd (NO_SCOPE) must not stop all work there.
  const noLimitHere: readonly Record<string, string>[] = [{ FAKE_OS: 'Darwin' }, { NO_MANAGER: '1' }, { NO_SCOPE: '1' }];
  for (const extra of noLimitHere) {
    const fallback = launch(`eln_body_start sh -c 'echo fallback'`, extra);
    if (fallback.status !== 0 || fallback.stdout.trim() !== 'fallback' || (fallback.stderr.match(/server has no body limit/g) ?? []).length !== 1) return `fallback failed: ${fallback.stdout} ${fallback.stderr}`;
  }
  if (readFileSync(join(state, 'scopes'), 'utf8').trim().split('\n').length !== boxed) return 'fallback unexpectedly used systemd';
  return null;
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BODIES-LEAVE-THE-SERVER-ROOM',
  title: 'Bodies share a server limit while the server keeps its room',
  async run(ctx) {
    fleetUniverseCase('test', 1, ctx.recorder.event.bind(ctx.recorder));
    const red = redOf(ctx.universeRoot);
    ctx.recorder.event('bodies-server-room', { ok: !red });
    return red ? simWorldFailure('bodies did not leave the server room', red) : { ok: true };
  },
}];
