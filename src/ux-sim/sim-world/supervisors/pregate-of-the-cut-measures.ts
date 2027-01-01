import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Real release launcher, Git mirrors, worker, and receipt validation; SSH, Bun and host devices are faked.
const DRIVER = `
import importlib.util,json
from pathlib import Path
spec=importlib.util.spec_from_file_location('fixture', 'seat-state/RES/tools/test_pregate_send_head.py')
m=importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
f=m.SendHead(); f.setUp()
try:
 ref='refs/heads/rehearsal/0.4.26-fixture'
 absent=m.subprocess.run(['git','-C',str(f.mirror),'show-ref','--verify','--quiet',ref]).returncode == 1 and not f.reads(f.head)
 rc,good=f.launcher(ref)
 f.git('-C',str(f.mirror),'update-ref',ref,f.fork)
 badrc,bad=f.launcher(ref)
 print(json.dumps(dict(absent=absent,rc=rc,good=good,badrc=badrc,bad=bad)))
finally: f.doCleanups()
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PREGATE-OF-THE-CUT-MEASURES',
  title: 'Release pregate reaches a spot mirror without its release branch',
  async run(ctx) {
    const tmp = join(ctx.universeRoot, 'pregate-fixture'); mkdirSync(tmp, { recursive: true });
    const repo = resolve(import.meta.dir, '../../../..');
    const run = spawnSync('python3', ['-c', DRIVER], { cwd: repo, env: { ...process.env, TMPDIR: tmp }, encoding: 'utf8', timeout: 60_000 });
    if (run.status !== 0) return simWorldFailure('fixture failed', run.stderr);
    let row: any;
    try { row = JSON.parse(run.stdout.trim()); } catch { return simWorldFailure('fixture output invalid', run.stdout); }
    const stages = ['fetch-main', 'fetch-head', 'fetch-base', 'checkout', 'diff-check', 'frozen-install', 'desktop-main-build', 'rules-and-ratchets', 'focused', 'baseline-checkout', 'baseline-install', 'baseline-focused', 'changed-tsc'];
    if (row.absent !== true || row.rc !== 0 || row.good.status !== 'GREEN' || JSON.stringify(row.good.stages) !== JSON.stringify(stages))
      return simWorldFailure('missing branch did not run stages', JSON.stringify(row.good));
    if (row.badrc !== 1 || row.bad.status !== 'RED' || row.bad.failure !== 'RELEASE_REF_MISMATCH' || JSON.stringify(row.bad.stages) !== '[]')
      return simWorldFailure('different branch was not RED', JSON.stringify(row.bad));
    ctx.recorder.event('release-pregate', { stages: row.good.stages, mismatch: row.bad.failure });
    return { ok: true };
  },
}];
