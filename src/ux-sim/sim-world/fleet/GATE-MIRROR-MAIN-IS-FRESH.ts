// A server with no check work for eight hours measures its remote-less mirror,
// then the ordinary sanity repair sends HQ main and a new measurement admits it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkImage } from '../../../../scripts/dr/golden-worker.js';
import { seedGateMirror, type MirrorRun } from '../../../guardian/heal-gate-mirror.js';
import { sanityTick } from '../../../guardian/host-sanity.js';
import { PROBES, loadReadinessContract } from '../../../kit/host-readiness/contract.js';
import { judgeReadiness, loadReadinessPolicy, parseProbe, readinessBlocks } from '../../../kit/host-readiness/index.js';
import { resourceProbes } from '../../../kit/host-readiness/resource-probes.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GATE-MIRROR-MAIN-IS-FRESH',
  title: 'A server measures an idle mirror and HQ sends main when it is old',
  async run(ctx) {
    const root = mkdtempSync(join(realpathSync(ctx.universeRoot), 'mirror-fresh-'));
    const home = join(root, 'worker'), repo = join(root, 'hq'), state = join(root, 'state'), bin = join(root, 'bin');
    const mirror = join(home, 'mirror/elanous-agent.git'), host = 'synthetic-worker';
    for (const p of [home, repo, state, bin]) mkdirSync(p, { recursive: true });
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, TMPDIR: root, GIT_SSH_COMMAND: join(bin, 'ssh'), GIT_SSH_VARIANT: 'ssh' };
    for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES']) delete env[k];
    writeFileSync(join(bin, 'ssh'), '#!/bin/bash\ncd "$HOME" && exec bash -c "${@: -1}"\n', { mode: 0o755 });
    const shell = (cmd: string, args: string[]) => {
      const r = spawnSync(cmd, args, { env, encoding: 'utf8' });
      assert.equal(r.status, 0, `${cmd}: ${r.stderr}`);
      return r.stdout.trim();
    };
    const git = (...args: string[]) => shell('git', ['-C', repo, ...args]);
    let transfers = 0;
    const run: MirrorRun = async (cmd, args) => {
      if (cmd === 'ssh') return shell('bash', ['-c', args.at(-1)!]);
      if (cmd === 'scp') { transfers++; copyFileSync(args.at(-2)!, args.at(-1)!.slice(host.length + 1)); return ''; }
      return shell(cmd, args);
    };
    git('init', '-qb', 'main');
    env.GIT_AUTHOR_DATE = env.GIT_COMMITTER_DATE = new Date(Date.now() - 8 * 3600_000).toISOString();
    git('-c', 'user.name=SIM', '-c', 'user.email=sim@example.invalid', 'commit', '--allow-empty', '-qm', 'old');
    const old = git('rev-parse', 'HEAD');
    delete env.GIT_AUTHOR_DATE; delete env.GIT_COMMITTER_DATE;
    git('-c', 'user.name=SIM', '-c', 'user.email=sim@example.invalid', 'commit', '--allow-empty', '-qm', 'fresh');
    const fresh = git('rev-parse', 'HEAD');
    git('update-ref', 'refs/remotes/origin/main', fresh);
    mkdirSync(join(home, 'mirror'), { recursive: true });
    shell('git', ['init', '--bare', '-q', mirror]);
    git('push', '-q', mirror, `${old}:refs/heads/main`);

    // E1: fetch succeeds, but no remote exists and the old main is unchanged.
    assert.equal(shell('git', ['--git-dir=' + mirror, 'remote']), '');
    shell('git', ['--git-dir=' + mirror, 'fetch']);
    assert.equal(shell('git', ['--git-dir=' + mirror, 'rev-parse', 'main']), old);
    const contract = loadReadinessContract(), policy = loadReadinessPolicy();
    const role = { hqVersion: '0.4.22', maxPatchLag: contract.maxPatchLag, mirrorMaxMainAgeS: contract.mirrorMaxMainAgeS };
    const probe = resourceProbes.find(s => s.includes('echo gate_mirror=ok'))!;
    const measure = () => parseProbe(shell('bash', ['-c', 'R=' + JSON.stringify(repo) + '; ' + probe]));
    const judgeMirror = PROBES.probeGateMirror as Exclude<typeof PROBES[string], 'base'>;
    const readings = measure();
    assert.equal(readings.gate_mirror, 'ok');
    const stale = judgeMirror(readings, role);
    assert.equal(stale.ok, false);
    assert.ok(stale.value.includes(old));
    assert.ok(stale.value.includes('age 288'));
    assert.equal(judgeMirror({ gate_mirror: 'ok' }, role).ok, false);
    // A new image answers the same question: four images in a row were thrown away because the image check was given no limit.
    const image = (p: Record<string, string>) => checkImage(Object.entries(p).map(([k, v]) => `${k}=${v}`).join('\n'), 1, '0.4.22').failed.filter(f => f.includes('gate_mirror'));
    assert.ok(image(readings).some(f => f.includes('age 288')), 'an image with an old main is refused, and the record says why');
    shell('git', ['--git-dir=' + mirror, 'fetch', '-q', repo, `+${fresh}:refs/heads/main`]);
    assert.deepEqual(image(measure()), [], 'an image with a fresh main passes');
    assert.ok(image({ ...measure(), gate_mirror: '' }).length, 'an image whose mirror takes no push is refused');
    git('push', '-q', '--force', mirror, `${old}:refs/heads/main`);

    // Feed the real role judgment into a real readiness row and the scheduled repair.
    const base = { epoch: '1', tailnet: 'ok', bun: '1.3', node: 'v26.1.0', git: 'git 2', repo: '/r', head_epoch: '1', modules: '/r', native: 'ok', pty_spawn: 'ok', disk_free_kb: String(200 * 1048576), mem_total_kb: String(32 * 1048576) };
    const judged = judgeReadiness({ ...base, ...readings }, policy, 1, 1, role);
    const now = new Date(), at = now.toISOString();
    const row = { verdict: judged.verdict, at, failed: judged.failed, passed: judged.passed };
    assert.ok(!row.passed.includes('gate_mirror'));
    assert.ok(readinessBlocks({ host, readiness: row }, 'test-run', policy, null, contract)?.includes('gate_mirror'));
    const ledger = resourceLedgerPath(state);
    recordWorldEvents([{ event: 'world-actor', at, by: 'SIM', actor: { id: 'host:' + host, host, kind: 'host', mode: 'owner', registered: true, declaredState: 'live', meta: { registryState: 'active', registryHealth: 'ready', roles: ['gate'], tags: ['role:gate', 'billing:spot'], readiness: row } } }], ledger);
    const result = await sanityTick({ root: state, ledger, now, apply: true, scheduled: true,
      io: { stateRoot: state, policy: loadIncidentPolicy().policy! }, panes: () => [],
      federation: () => ({ hosts: [host], seats: {}, path: join(state, 'federation.yaml') }),
      repair: { busy: () => false, mirror: h => seedGateMirror(h, { run, repo, mirror: '~/mirror/elanous-agent.git' }) } });
    assert.deepEqual(result.errors, []);
    assert.ok(transfers > 0);
    assert.equal(shell('git', ['--git-dir=' + mirror, 'rev-parse', 'main']), fresh);
    const freshReadings = measure();
    const repaired = judgeMirror(freshReadings, role);
    assert.equal(repaired.ok, true);
    assert.ok(repaired.value.includes(fresh));
    const after = judgeReadiness({ ...base, ...freshReadings }, policy, 1, 1, role);
    assert.ok(after.passed.includes('gate_mirror'));
    assert.equal(readinessBlocks({ host, readiness: { verdict: after.verdict, at, failed: after.failed, passed: after.passed } }, 'test-run', policy, null, contract), null);
    ctx.recorder.event('mirror-main', { old, stale: stale.value, fresh, repaired: repaired.value, transfers });
    return { ok: true };
  },
}];
