// Prepare through the real actuator; SSH and the remote OS are the synthetic boundary.
import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from '../../elan-sim/policy.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-CHECK-BOX-ON',
  title: 'A prepared spot boxes checks or names the unusable memory limit',
  async run(ctx) {
    const root = ctx.universeRoot, bin = join(root, 'bin'), os = join(root, 'os');
    mkdirSync(bin, { recursive: true });
    for (const dir of ['proc/self', 'var/lib/systemd/linger']) mkdirSync(join(os, dir), { recursive: true });
    writeFileSync(join(os, 'proc/meminfo'), 'MemTotal:       67108864 kB\n');
    writeFileSync(join(os, 'proc/self/oom_score_adj'), '0\n');
    const script = (name: string, body: string) => writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
    script('ssh', `cmd="\${@: -1}"
case "$cmd" in
  *spot/packages-missing*) echo 'pack: none';;
  'eln --version') echo '0.4.1 1111111111111111111111111111111111111111';;
  'unshare -rn true'*) exec bash -c "$cmd";;
  *) exit 0;;
esac`);
    script('unshare', 'exit 0');
    script('sudo', `if [ "$SIM_LINGER_FAIL" = 1 ]; then exit 1; fi\ntouch "$ELN_BOX_ROOT/var/lib/systemd/linger/$(id -un)"`);
    script('systemd-run', `case " $* " in *' MemoryMax=64M '*) echo "\${SIM_LIMIT:-67108864}"; exit 0;; esac
while [ "$#" -gt 0 ] && [ "$1" != -- ]; do shift; done
[ "$#" -gt 0 ] || exit 2
shift; exec "$@"`);
    script('systemctl', 'exit 0');
    script('sleep', 'exit 0');
    const env = { ...process.env, HOME: root, ELANOUS_CLOUD_CLI_DIR: bin, ELN_BOX_ROOT: os, PATH: `${bin}:${process.env.PATH ?? ''}` };
    const actuator = join(REPO_ROOT, 'scripts/res/spot-actuator.sh');
    const prepare = (extra: Record<string, string> = {}) => spawnSync('bash', [actuator, 'version', 'spot-sim', '{}'], { encoding: 'utf8', timeout: 15000, env: { ...env, ...extra } });
    const ready = prepare();
    assert.equal(ready.status, 0, `prepare: ${ready.stderr}`);
    const box = join(REPO_ROOT, 'scripts/land/check-box.sh');
    const records: string[] = [];
    for (let i = 0; i < 2; i++) {
      const check = spawnSync('sh', [box, '8', '4', 'true'], { encoding: 'utf8', timeout: 5000, env });
      assert.equal(check.status, 0, `check ${i}: ${check.stderr}`);
      records.push(check.stderr);
    }
    assert.equal(records.filter(r => r.includes('CHECK_BOX none')).length, 0, 'no unboxed check records');
    const faults: Record<string, string>[] = [{ SIM_LIMIT: 'max' }, { SIM_LINGER_FAIL: '1' }];
    for (const fault of faults) {
      const failed = prepare(fault);
      assert.equal(failed.status, 1, `prepare must fail: ${failed.stdout} ${failed.stderr}`);
      assert.match(failed.stderr, /check memory limit unusable.*spot-sim/);
    }
    ctx.recorder.event('spot.check-box', { checks: records.length, none: 0, failure: 'check memory limit unusable' });
    return { ok: true };
  },
}];