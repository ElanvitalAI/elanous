import { remoteUniverseScript, treeArgv, type RemoteUniversePolicy, type UniverseCapture } from '../../worker/remote-universe.js';
import { parseBatchOut, remoteHomePath, shellQuote } from './index.js';

/** The parent captures its universe before sending any work to the remote host. */
export interface RemoteFleetBatch {
  readonly universe: UniverseCapture;
  readonly workDir: string;
  readonly runId: string;
}

export function fleetBatchCommand(batch: RemoteFleetBatch): readonly string[] {
  const argv = ['eln', 'fleet', 'batch'];
  return batch.universe.stamp.kind === 'prod' ? argv : treeArgv(argv);
}

/** The SSH stdin payload for the detached batch. Publish the exit code only after stdout has closed. */
export function fleetBatchScript(batch: RemoteFleetBatch, policy: RemoteUniversePolicy, checkout: string,
  env: Readonly<Record<string, string>>): string {
  const { stamp, patch } = batch.universe;
  const argv = ['bash', '-c', 'exec "$@" --goals-file "$FLEET_BATCH_WORK/goals.json" --json', 'fleet-batch', ...fleetBatchCommand(batch)];
  const startup = stamp.kind === 'prod'
    ? [checkout, '(bun install --frozen-lockfile >/dev/null 2>&1; true)', argv.map(shellQuote).join(' ')].join('\n')
    : [
      `if [ ! -e ${remoteHomePath(policy.repoDir)}/.git ]; then (\n${checkout}\n) || exit $?; fi`,
      remoteUniverseScript({ stamp, patch, argv, runTag: batch.runId, policy, child: 'agent' }),
    ].join('\n');
  const exports = Object.entries(env).filter(([key]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(key))
    .map(([key, value]) => `export ${key}=${shellQuote(value)}`);
  return [
    'export PATH="$HOME/.bun/bin:$PATH"',
    ...exports,
    `export FLEET_BATCH_WORK=${remoteHomePath(batch.workDir)}`,
    'cd "$FLEET_BATCH_WORK" || exit 1',
    'umask 077',
    "cat > batch-run.sh <<'__ELANOUS_FLEET_BATCH__' || exit 1",
    startup,
    '__ELANOUS_FLEET_BATCH__',
    'rm -f batch.rc batch.rc.tmp',
    "nohup bash -c 'bash batch-run.sh; rc=$?; rm -f batch-run.sh; printf \"%s\\n\" \"$rc\" > batch.rc.tmp && mv batch.rc.tmp batch.rc' >batch.out 2>batch.err </dev/null &",
    'printf "%s\\n" "$!" > batch.pid',
  ].join('\n');
}

/** Keep mixed per-goal results when the CLI exits nonzero to report a failed child. */
export function readFleetBatchExit(out: string): string | { readonly died: string } {
  const exit = /^FLEET_BATCH_EXIT (\d+)\n/.exec(out);
  if (!exit) return out;
  const body = out.slice(exit[0].length);
  const parsed = parseBatchOut(body);
  if (!parsed || (exit[1] !== '0' && parsed.envelopes.every((e) => e.state === 'done'))) {
    return { died: `remote batch exit ${exit[1]} without a usable outcome` };
  }
  return body;
}
