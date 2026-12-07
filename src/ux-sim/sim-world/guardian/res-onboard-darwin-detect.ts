import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadOnboardLedger, onboardHostAsync, type Detection } from '../../../res-graphs/onboard-door.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const expectedDetection: Detection = {
  os: 'darwin-15.2', cpus: 10, ramGiB: 24, ramBytes: 25_769_803_776, container: 'none', wsl: false,
};

// Fake SSH runs the real remote script with synthetic macOS commands. Docker is
// installed, and the Linux-only CPU and memory probes are unavailable.
const syntheticSsh = `#!/bin/sh
shift 5
[ "$1" = true ] && exit 0
exec /bin/sh -c '
uname() { echo Darwin; }
sw_vers() { echo 15.2; }
sysctl() {
  case "$2" in
    hw.logicalcpu) echo 10 ;;
    hw.memsize) echo 25769803776 ;;
    *) return 1 ;;
  esac
}
memory_pressure() { echo "System-wide memory free percentage: 50%"; }
nproc() { return 127; }
docker() { return 0; }
find() { return 0; }
df() { printf "header\\nfixture 100 20 80 20%% /\\n"; }
eval "$1"
' synthetic-darwin "$1"
`;

export async function runDarwinOnboardScene({ universeRoot, recorder }: Pick<SimWorldScenarioContext, 'universeRoot' | 'recorder'>) {
  const host = 'synthetic-office-return';
  const bin = join(universeRoot, '.bun', 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'ssh'), syntheticSsh, { mode: 0o700 });
  const root = join(universeRoot, 'res');
  const steps: string[] = [];
  const outcome = await onboardHostAsync(root, host, { requester: 'GUARDIAN', reason: 'Synthetic office return' }, {
    now: new Date('2026-12-05T00:00:00Z'),
    smokePr: '1',
    async actuate(step, target, lease) {
      steps.push(step);
      if (step === 'detect' || step === 'sanitize') {
        const result = spawnSync(readActuatorPathFromRepo, [step, target, lease], {
          encoding: 'utf8', timeout: 5_000, env: { HOME: universeRoot, NODE_ENV: 'test' },
        });
        recorder.event('guardian.onboard-probe', { step, status: result.status, stdout: result.stdout, stderr: result.stderr });
        return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? String(result.error ?? '') };
      }
      recorder.event('guardian.onboard-synthetic-pass', { step });
      return { status: 0, stdout: 'PASS', stderr: '' };
    },
  });
  const ledger = loadOnboardLedger(root);
  recorder.event('guardian.onboard-outcome', { outcome, ledger, steps });
  return { outcome, ledger, steps };
}

const readActuatorPathFromRepo = fileURLToPath(new URL('../../../../scripts/res/res-actuator.sh', import.meta.url));

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'RES-ONBOARD-DARWIN-DETECT',
  title: 'Returning macOS host passes the GUARDIAN onboarding door',
  async run(ctx) {
    const { outcome, ledger, steps } = await runDarwinOnboardScene(ctx);
    const registered = outcome.outcome === 'registered' && ledger.at(-1)?.outcome === 'registered';
    const detected = outcome.outcome === 'registered'
      && Object.entries(expectedDetection).every(([key, value]) => outcome.detection[key as keyof Detection] === value);
    if (registered && detected && steps.join(',') === 'detect,sanitize,catchup,auth,smoke') return { ok: true };
    return { ok: false, diff: JSON.stringify({ expectedDetection, outcome, ledger, steps }) };
  },
}];
