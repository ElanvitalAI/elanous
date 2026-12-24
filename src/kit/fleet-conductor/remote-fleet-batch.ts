import { BODY_ENVIRONMENT_GUARD } from './body-environment.js';
import { BODY_KILLED, bodyScopeFunction } from './body-scope.js';
import type { PlacementVersion } from '../../worker/fleet-placement-version.js';
import { remoteUniverseScript, treeArgv, type RemoteUniversePolicy, type UniverseCapture } from '../../worker/remote-universe.js';
import { prodInstanceRoot, sameInstanceRoot } from '../../instance/resolve.js';
import { launchEnv } from '../../agent-mission/launch-env.js';
import { parseBatchOut, remoteHomePath, shellQuote } from './index.js';

/** The parent captures its universe before sending any work to the remote host. */
export interface RemoteFleetBatch {
  readonly universe: UniverseCapture;
  readonly version?: PlacementVersion;
  readonly workDir: string;
  readonly runId: string;
  readonly kind?: 'child-harness' | 'subagent';
  /** no batch of goals but the captain of the chunk that lies in the work folder (src/kit/grid/next-captain.ts) */
  readonly captain?: true;
}

/** The installed `eln` wrapper follows the current version. A pinned batch gets the same environment and the version it was given. */
const PINNED = 'export ELANOUS_HOME="${ELANOUS_HOME:-$1}" ELANOUS_STATE_DIR="${ELANOUS_STATE_DIR:-$HOME/.elanous}" PATH="$1/bin:$PATH"; main="$2/bin/elanous.mjs"; shift 2; exec bun "$main" "$@"';
export function fleetVersionArgv(version?: PlacementVersion): string[] {
  return version ? ['sh', '-c', PINNED, 'eln', version.home, version.root] : ['eln'];
}
export const fleetVersionCommand = (version?: PlacementVersion): string => version ? fleetVersionArgv(version).map(shellQuote).join(' ') : 'eln';

/** An operating conductor starts its batch in the pad's operating universe: a test universe pins the fake brain, and a production dispatch
 *  refuses to boot there (CHILD-HARNESS-REAL-BRAIN: 12-22 every child harness batch ended in exit 87). Each child still gets its own state.
 *  The operating root may be reached through a symlink; a conductor on any other root keeps its own universe. */
export function bodyUniverse(universe: UniverseCapture, root: string, prodRoot = prodInstanceRoot()): UniverseCapture {
  if (universe.stamp.kind !== 'test' || universe.patch || !sameInstanceRoot(root, prodRoot)) return universe;
  return { ...universe, stamp: { ...universe.stamp, kind: 'prod' } };
}

export function fleetBatchCommand(batch: RemoteFleetBatch): readonly string[] {
  const argv = [...fleetVersionArgv(batch.universe.stamp.kind === 'prod' ? batch.version : undefined), 'fleet', ...(batch.captain ? ['union', 'captain'] : ['batch', ...(batch.kind ? ['--kind', batch.kind] : [])])];
  return batch.universe.stamp.kind === 'prod' ? argv : treeArgv(argv);
}

/** A body told to think with an HQ relay session asks that relay for its slots from the host itself, before anything starts. A host
 *  without the relay address, token or network refuses here, so the conductor tries the next host; without this the brain ladder
 *  quietly moves to another subscription. Disk, memory and tools are the host-readiness gate's, logins the brain door's. */
function relayPreflight(batch: RemoteFleetBatch, env: Readonly<Record<string, string>>): string[] {
  if (batch.universe.stamp.kind !== 'prod') return [];
  if (!env.ELANOUS_BRAIN_RELAY_URL && !Object.values(env).some(v => v.startsWith('hq:'))) return [];
  return ['if ! relay_said=$(eln brain relay status 2>&1); then',
    '  printf "capsule preflight: HQ relay brain is not usable on this host: %s\\n" "$(printf %s "$relay_said" | tail -n 1)" >&2; exit 1', 'fi'];
}

/** The SSH stdin payload for the detached batch. Publish the exit code only after stdout has closed. */
export function fleetBatchScript(batch: RemoteFleetBatch, policy: RemoteUniversePolicy, checkout: string,
  env: Readonly<Record<string, string>>): string {
  const { stamp, patch } = batch.universe;
  const argv = ['bash', '-c', batch.captain ? 'exec "$@" --dir "$FLEET_BATCH_WORK" --repo "$PWD"' : 'exec "$@" --goals-file "$FLEET_BATCH_WORK/goals.json" --json', 'fleet-batch', ...fleetBatchCommand(batch)];
  const startup = stamp.kind === 'prod'
    ? [checkout, '(bun install --frozen-lockfile >/dev/null 2>&1; true)', argv.map(shellQuote).join(' ')].join('\n')
    : [
      `if [ ! -e ${remoteHomePath(policy.repoDir)}/.git ]; then (\n${checkout}\n) || exit $?; fi`,
      remoteUniverseScript({ stamp, patch, argv, runTag: batch.runId, policy, child: 'agent' }),
    ].join('\n');
  const exports = Object.entries({ ...launchEnv(), ...env }).filter(([key]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(key))
    .map(([key, value]) => `export ${key}=${shellQuote(value)}`);
  return [
    'export PATH="$HOME/.bun/bin:$PATH"',
    ...exports,
    `export ELANOUS_UNIVERSE_HEAD_SHA=${shellQuote(stamp.headSha)}`,
    `export FLEET_BATCH_WORK=${remoteHomePath(batch.workDir)}`,
    'cd "$FLEET_BATCH_WORK" || exit 1',
    'umask 077',
    ...(stamp.kind === 'prod' ? [BODY_ENVIRONMENT_GUARD] : []),
    ...relayPreflight(batch, env),
    "cat > batch-run.sh <<'__ELANOUS_FLEET_BATCH__' || exit 1",
    startup,
    '__ELANOUS_FLEET_BATCH__',
    'rm -f batch.rc batch.rc.tmp',
    `nohup bash -c ${shellQuote(`${bodyScopeFunction()}\neln_body_start bash batch-run.sh; rc=$?; rm -f batch-run.sh; printf "%s\\n" "$rc" > batch.rc.tmp && mv batch.rc.tmp batch.rc`)} >batch.out 2>batch.err </dev/null &`,
    'printf "%s\\n" "$!" > batch.pid',
  ].join('\n');
}

/** Keep mixed per-goal results when the CLI exits nonzero to report a failed child. */
export function readFleetBatchExit(out: string): string | { readonly died: string } {
  const exit = /^FLEET_BATCH_EXIT (\d+)\n/.exec(out);
  if (!exit) return out;
  const body = out.slice(exit[0].length);
  const killed = exit[1] === '137' && body.split('\n').find((line) => line.startsWith(BODY_KILLED + ':'));
  if (killed) return { died: killed };
  const parsed = parseBatchOut(body);
  if (!parsed || (exit[1] !== '0' && parsed.envelopes.every((e) => e.state === 'done'))) {
    const said = body.trim().split('\n').at(-1)!.slice(0, 200);   // the host's own words when nothing came back but an error line
    return { died: `remote batch exit ${exit[1]} without a usable outcome${said && !parsed ? `: ${said}` : ''}` };
  }
  return body;
}
