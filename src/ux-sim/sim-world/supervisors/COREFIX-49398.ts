import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { FAKE_GCLOUD } from '../../../../scripts/dr/hq-golden-bake.test-fixture.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const script = resolve(import.meta.dir, '../../../../scripts/dr/hq-cloud-up.sh');
function exercise(root: string, mode: string) {
  const dir = mkdtempSync(join(root, 'corefix-')); mkdirSync(join(dir, 'bin')); mkdirSync(join(dir, 'dr', 'tools'), { recursive: true });
  const log = join(dir, 'log'), disk = join(dir, 'disk'), machine = join(dir, 'machine');
  writeFileSync(disk, 'original'); writeFileSync(machine, 'old-type');
  const fake = FAKE_GCLOUD.replace('if [ -n "$FAKE_WARM" ]; then', `case "$args" in
    *" instances describe hq-cloud "*status*)
      if [ "$CASE" = absent ] && ! [ -f "$FAKE_WARM.created" ]; then echo "ERROR: The resource 'projects/example-project/zones/asia-northeast3-a/instances/hq-cloud' was not found" >&2; exit 1; fi
      if [ "$CASE" = error ]; then echo "ERROR: permission denied" >&2; exit 1; fi
      echo TERMINATED; exit 0 ;;
    *" instances describe hq-cloud "*machineType*) cat "$FAKE_MACHINE"; exit 0 ;;
    *" instances set-machine-type hq-cloud "*) [ "$CASE" != resize-fail ] || exit 1; echo "$args" | sed -E 's/.* --machine-type ([^ ]+) .*/\\1/' > "$FAKE_MACHINE"; exit 0 ;;
    *" instances create hq-cloud "*) touch "$FAKE_WARM.created" ;;
    *" compute ssh "*DR_STARTUP_PROBE=1*) echo '{"outcome":"pull-ok"}'; exit 0 ;;
  esac
if [ -n "$FAKE_WARM" ]; then`);
  writeFileSync(join(dir, 'bin', 'gcloud'), fake, { mode: 0o755 });
  const prep = join(dir, 'dr', 'tools', 'hq-cloud-host-prep.sh');
  writeFileSync(prep, '#!/bin/bash\necho "prep $*" >> "$FAKE_LOG"\n[ "$2" != --check ] || echo ready\nexit 0\n', { mode: 0o755 });
  const hook = join(dir, 'join'); writeFileSync(hook, '#!/bin/bash\necho "join $*" >> "$FAKE_LOG"\n', { mode: 0o755 });
  const r = spawnSync('bash', [script, '--provision', '--replace', '--image', 'golden-image', ...(['existing', 'resize-fail'].includes(mode) ? ['--final-machine', 'new-type'] : [])], {
    encoding: 'utf8', timeout: 30000, env: { ...process.env, PATH: `${join(dir, 'bin')}:${process.env.PATH}`, DR_DIR: join(dir, 'dr'), DR_HQ_DIR_NAME: 'hq', DR_HQ_VM: 'hq-cloud', DR_TAILNET_JOIN: hook, FAKE_LOG: log, FAKE_WARM: disk, FAKE_MACHINE: machine, CASE: mode, FAULT: '', FAKE_SHA: 'abcdef123456', ELANOUS_STATE_DIR: dir, ELANOUS_STATE_DIR_SOURCE: 'explicit' },
  });
  const calls = existsSync(log) ? readFileSync(log, 'utf8') : '';
  return { rc: r.status, calls, machine: readFileSync(machine, 'utf8').trim(), output: r.stdout.trim() };
}
async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const a = exercise(ctx.universeRoot, 'absent'), e = exercise(ctx.universeRoot, 'error'), m = exercise(ctx.universeRoot, 'existing'), f = exercise(ctx.universeRoot, 'resize-fail');
  const failures: string[] = [];
  if (!(a.rc === 0 && a.calls.includes('instances create hq-cloud ') && a.calls.includes('join hq-cloud') && a.calls.includes('prep hq-cloud --check') && a.calls.includes('instances stop hq-cloud '))) failures.push(`absent: expected ready stopped, observed exit=${a.rc}`);
  if (!(e.rc !== 0 && !e.calls.includes('instances create hq-cloud '))) failures.push(`describe-error: expected no creation and failure, observed exit=${e.rc}`);
  if (!(m.rc === 0 && m.machine === 'new-type')) failures.push(`machine: expected target new-type, observed ${m.machine} exit=${m.rc}`);
  if (!(f.rc !== 0 && !f.calls.includes('instances detach-disk hq-cloud ') && !f.calls.includes('disks delete original '))) failures.push(`resize-fail: expected old disk retained, observed exit=${f.rc}`);
  for (const [name, value] of Object.entries({ absent: a, error: e, existing: m, resizeFail: f })) ctx.recorder.event('corefix-49398', { name, ...value });
  return failures.length ? { ok: false, reason: failures.join('\u2028'), diff: failures.join('\u2028') } : { ok: true };
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'COREFIX-49398', title: 'HQ standby replacement uses the real entry point', run }];
