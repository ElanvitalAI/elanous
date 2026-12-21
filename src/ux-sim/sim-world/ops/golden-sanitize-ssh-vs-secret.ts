import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { workerFixture, WORKER_OUTPUT } from '../../../../scripts/dr/hq-golden-bake.test-fixture.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOLDEN-SANITIZE-SSH-VS-SECRET', title: 'Golden bake SSH retry',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'golden');
    const bin = join(root, 'bin'); const repo = join(root, 'repo');
    mkdirSync(bin, { recursive: true }); mkdirSync(repo, { recursive: true });
    const git = (...args: string[]) => {
      const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
      if (r.status !== 0) throw new Error(`git ${args[0]} failed`);
      return r.stdout.trim();
    };
    git('init', '-q'); writeFileSync(join(repo, 'file'), 'fixture'); git('add', 'file');
    git('-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'commit', '-qm', 'fixture');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD'); const sha = git('rev-parse', 'HEAD');
    const tools = join(root, 'dr', 'tools'); mkdirSync(tools, { recursive: true });
    for (const f of ['dr-promote.sh','dr-restore.sh','cred-restore.sh','cred-smoke.sh','hq-cloud-services.sh','edge-retarget.sh','roster-reconcile.sh','cred-enum.py']) writeFileSync(join(tools, f), 'fixture');
    workerFixture(root);
    const fake = join(bin, 'gcloud');
    writeFileSync(fake, `#!/bin/bash
args=" $* "
echo "$args" >> "$LOG"
case "$args" in
 *" images describe-from-family "*) echo base;;
 *" instances describe "*) exit 1;;
 *" compute ssh "*)
 stage=''
 case "$args" in
 *worker-readiness*) ${WORKER_OUTPUT}; exit 0;;
 *"hq standby-units"*) echo "units 4/4"; exit 0;;
 *SSH-OK*) echo SSH-OK; exit 0;;
 *golden-build-guest.sh*) stage=guest;;
 *golden-sanitize-live.sh*) stage=sanitize;;
 *hq-cloud-startup.sh*) stage=g4;;
 *"eln --version"*) stage=boot;;
 esac
 if [ "$stage" = "$TARGET" ]; then
   n=0; [ -f "$COUNT" ] && n=$(cat "$COUNT"); n=$((n+1)); echo "$n" > "$COUNT"
   [ "$n" -le "$LOSSES" ] && { echo 'closed by remote host'; exit 255; }
 fi
 case "$stage" in
 guest) echo "ELN 0.4.14 $SHA"; echo 'NODE v26.15.0'; echo BUILD-OK;;
 sanitize) if [ "$SECRET" = 1 ]; then echo 'SECRET-LEFT:'; echo '/home/u/.codex/auth.json'; exit 4; fi; echo 'LAYOUT ok'; echo 'SECRET-LEFT none';;
 boot) echo "version $SHA";;
 g4) echo TOOLS-OK; echo '{"outcome":"noop-no-decision"}';;
 esac;;
esac
exit 0
`); chmodSync(fake, 0o755);
    const script = resolve('scripts/dr/hq-golden-bake.sh');
    const failures: string[] = [];
    for (const stage of ['guest', 'sanitize', 'boot', 'g4']) for (const losses of [1, 3]) {
      const dir = join(root, `${stage}-${losses}`); mkdirSync(dir, { recursive: true });
      const log = join(dir, 'log'); const count = join(dir, 'count');
      const r = spawnSync('bash', [script, '--apply', '--boot-test', '--sha', sha], { encoding: 'utf8', timeout: 60000,
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, ELANOUS_SEAT_STATE: root, DR_DIR: join(root, 'dr'), DR_WORK: join(dir, 'work'), GOLDEN_LEDGER: join(dir, 'ledger'), DR_HQ_REPO: repo, DR_GCP_SA: '', LOG: log, COUNT: count, SHA: sha, TARGET: stage, LOSSES: String(losses), SECRET: '0' } });
      const text = r.stdout + r.stderr; const calls = readFileSync(log, 'utf8');
      const countValue = readFileSync(count, 'utf8').trim();
      if (r.status !== (losses === 1 ? 0 : 1) || countValue !== (losses === 1 ? '2' : '3') || !text.includes('검사 불가(ssh)') || text.includes('비밀 잔여') || (losses === 3 && !text.includes('ssh-unreachable')) || (losses === 1 && !calls.includes('SSH-OK'))) failures.push(`${stage}/${losses}: rc=${r.status} count=${countValue} ${text.slice(-500)}`);
    }
    const dir = join(root, 'secret'); mkdirSync(dir, { recursive: true });
    const r = spawnSync('bash', [script, '--apply', '--sha', sha], { encoding: 'utf8', timeout: 60000, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, ELANOUS_SEAT_STATE: root, DR_DIR: join(root, 'dr'), DR_WORK: join(dir, 'work'), GOLDEN_LEDGER: join(dir, 'ledger'), DR_HQ_REPO: repo, DR_GCP_SA: '', LOG: join(dir, 'log'), COUNT: join(dir, 'count'), SHA: sha, TARGET: 'none', LOSSES: '0', SECRET: '1' } });
    if (r.status !== 1 || !r.stdout.includes('비밀 잔여') || readFileSync(join(dir, 'log'), 'utf8').includes('images create')) failures.push('secret list did not stop bake');
    ctx.recorder.event('golden-retry', { cases: 9, failures: failures.length });
    return failures.length ? { ok: false, diff: failures.join('\n'), reason: 'golden retry mismatch' } : { ok: true };
  },
}];
