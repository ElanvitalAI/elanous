import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const scripts = join(import.meta.dir, '../../../../scripts/ops');
const desired = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const old = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

interface RailInput {
  readonly operation: 'catchup' | 'rail';
  readonly host?: string;
  readonly remoteInstallExit?: number;
  readonly hosts?: string;
  readonly failHost?: string;
  readonly wrapperExit?: number;
  readonly unreachableHost?: string;
}

export function runRail(root: string, input: RailInput) {
  const bin = join(root, 'bin');
  const seatState = join(root, 'seat-state');
  const admissionDir = join(seatState, 'RES-INFRA/rail-admission');
  const devices = join(root, 'devices');
  const edge = join(root, 'edge');
  for (const dir of [bin, devices, edge]) mkdirSync(dir, { recursive: true });
  const workers = ['sim-new-spot', 'sim-permanent'];
  if (input.host === '-unsafe') workers.push('-unsafe');
  writeFileSync(join(devices, 'workers.json'), JSON.stringify(workers));
  writeFileSync(join(devices, 'sim-new-spot.sha'), old);
  writeFileSync(join(devices, 'sim-permanent.sha'), old);
  writeFileSync(join(devices, 'local.sha'), old);
  writeFileSync(join(root, 'phase.py'), 'print(\'{"rules":{"rail":true}}\')\n');
  if (input.operation === 'rail') {
    writeFileSync(join(root, 'desired.py'), `import json, os, pathlib, sys
assert sys.argv[1] == 'set'
(pathlib.Path(os.environ['DEVICES']) / 'desired.json').write_text(json.dumps(sys.argv[2:]))
`);
  }
  const driver = join(bin, 'driver');
  writeFileSync(driver, `#!/bin/sh
set -eu
case "${'$'}{0##*/}:$1" in
  uname:-s) echo Linux ;;
  timeout:*) shift; exec "$@" ;;
  git:fetch) ;;
  git:checkout) printf '%s' "$4" > "$DEVICES/checkout" ;;
  git:rev-parse) cat "$DEVICES/checkout" ;;
  eln:world) [ "$4" = workers ]; cat "$DEVICES/workers.json" ;;
  eln:rail)
    case "$2" in
      desired) printf '{"desired":{"sha":"%s"}}\\n' "$SIM_DESIRED" ;;
      run)
        while [ "$1" != -- ]; do shift; done
        shift
        export ELANOUS_RAIL_LOCK_HELD=1 RAIL_PINNED_SHA="$SIM_DESIRED"
        if [ -z "$SIM_WRAPPER_EXIT" ]; then exec "$@"; fi
        "$@" || :
        echo 'rail-result {"host":"sim-permanent","installedSha":"cccccccccccccccccccccccccccccccccccccccc","rc":72,"logTail":"unrelated failure"}'
        exit "$SIM_WRAPPER_EXIT" ;;
      *) exit 98 ;;
    esac ;;
  eln:self-update) cat "$DEVICES/checkout" > "$DEVICES/local.sha" ;;
  eln:--version) cat "$DEVICES/local.sha" ;;
  ssh:*)
    while [ "$1" = -o ]; do shift 2; done
    host=$1
    case "$2" in
      true) [ "$host" != "$SIM_UNREACHABLE_HOST" ] ;;
      'eln --version') cat "$DEVICES/$host.sha" ;;
      RAIL_SHA=*)
        if [ "$SIM_REMOTE_EXIT" != 0 ] && { [ -z "$SIM_FAIL_HOST" ] || [ "$host" = "$SIM_FAIL_HOST" ]; }; then
          echo 'starting installation'
          echo 'installation failed before cron setup' >&2
          exit "$SIM_REMOTE_EXIT"
        fi
        pinned=\${2#RAIL_SHA=}
        pinned=\${pinned%% *}
        [ "$pinned" = "$(cat "$DEVICES/checkout")" ]
        printf '%s' "$pinned" > "$DEVICES/$host.sha" ;;
      installed=*) touch "$DEVICES/$host.verified"; printf 'installed=%s\\n' "$(cat "$DEVICES/$host.sha")" ;;
      *) exit 98 ;;
    esac ;;
  *) exit 98 ;;
esac
`, { mode: 0o700 });
  for (const name of ['eln', 'git', 'ssh', 'uname', 'timeout']) symlinkSync(driver, join(bin, name));

  const result = spawnSync(input.operation === 'catchup' ? 'python3' : 'zsh',
    input.operation === 'catchup'
      ? [join(scripts, 'rail-catchup.py'), `--host=${input.host}`, '--ssh-wait', '0']
      : [join(scripts, 'rail-now.sh')], {
      encoding: 'utf8',
      timeout: 10_000,
      env: {
        NODE_ENV: 'test',
        PATH: `${bin}:${process.env.PATH ?? ''}`,
        HOME: root, DEVICES: devices, SIM_DESIRED: desired, SIM_REMOTE_EXIT: String(input.remoteInstallExit ?? 0),
        SIM_FAIL_HOST: input.failHost ?? '', SIM_WRAPPER_EXIT: input.wrapperExit?.toString() ?? '',
        SIM_UNREACHABLE_HOST: input.unreachableHost ?? '',
        ...(input.hosts ? { RAIL_HOSTS: input.hosts } : {}),
        ELANOUS_SEAT_STATE: seatState, ELANOUS_BIN: join(bin, 'eln'),
        RAIL_NOW_SCRIPT: join(scripts, 'rail-now.sh'), RAIL_EDGE_DIR: edge, RAIL_PHASE_PY: join(root, 'phase.py'),
        RAIL_DESIRED_PY: join(root, 'desired.py'), RAIL_SKIP_DEPS: '1', RAIL_SKIP_SERVICES: '1', RAIL_CATCHUP_NO_NOTIFY: '1',
        ...(input.operation === 'rail' ? { ELANOUS_RAIL_LOCK_HELD: '1', RAIL_PINNED_SHA: desired } : {}),
      },
    });
  if (result.error) throw result.error;

  const admissionPath = join(admissionDir, `${input.host}.json`);
  const admission = existsSync(admissionPath) ? JSON.parse(readFileSync(admissionPath, 'utf8')) as {
    status: string; reason: string; installedSha: string | null;
  } : null;
  const sha = (host: string) => readFileSync(join(devices, `${host}.sha`), 'utf8');
  const observed = {
    exit: result.status,
    status: admission?.status ?? null,
    reason: admission?.reason ?? null,
    admittedSha: admission?.installedSha ?? null,
    unsafe: result.stderr.includes("unsafe hostname: '-unsafe'"),
    remoteFailure: result.stdout.includes('sim-new-spot: remote-install-rc=41 installation failed before cron setup'),
    subset: result.stdout.includes('subset=local sim-new-spot sim-permanent — skipping mirror and image pin'),
    desiredTargets: existsSync(join(devices, 'desired.json')) ? readFileSync(join(devices, 'desired.json'), 'utf8') : null,
    spotVerified: existsSync(join(devices, 'sim-new-spot.verified')),
    localSha: sha('local'),
    spotSha: sha('sim-new-spot'),
    permanentSha: sha('sim-permanent'),
  };
  return { observed, diagnostics: result.stdout + result.stderr };
}

function scene(id: string, title: string, input: RailInput, expected: Partial<ReturnType<typeof runRail>['observed']>): SimWorldScenario {
  return {
    id, title,
    async run(ctx) {
      const { observed, diagnostics } = runRail(ctx.universeRoot, input);
      ctx.recorder.event('rail-hosts.result', observed);
      const differences = Object.entries(expected).filter(([key, value]) => observed[key as keyof typeof observed] !== value)
        .map(([key, value]) => `${key}: expected ${JSON.stringify(value)}, observed ${JSON.stringify(observed[key as keyof typeof observed])}`);
      return differences.length === 0 ? { ok: true } : { ok: false, reason: title, diff: [...differences, diagnostics].join('\n') };
    },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  scene('RAIL-NEW-SPOT', 'A newly listed spot worker installs and reaches READY',
    { operation: 'catchup', host: 'sim-new-spot' }, {
      exit: 0, status: 'READY', reason: 'verified',
      spotSha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      admittedSha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      permanentSha: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      localSha: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    }),
  scene('RAIL-UNSAFE-HOST', 'Catch-up rejects an unsafe host advertised by world facts',
    { operation: 'catchup', host: '-unsafe' }, {
      exit: 2, unsafe: true, status: null,
      spotSha: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    }),
  scene('RAIL-PRE-CRON-FAILURE', 'A remote installation failure exits nonzero and names its status before cron setup',
    { operation: 'rail', remoteInstallExit: 41 }, {
      exit: 1, remoteFailure: true, subset: false, spotVerified: false,
      spotSha: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    }),
  scene('RAIL-LINUX-HQ-PARTIAL', 'Linux headquarters updates itself and its world-fact workers as a partial rail',
    { operation: 'rail' }, {
      exit: 0, subset: true, spotVerified: true,
      desiredTargets: '["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "local", "sim-new-spot", "sim-permanent"]',
      localSha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      spotSha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      permanentSha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    }),
];
