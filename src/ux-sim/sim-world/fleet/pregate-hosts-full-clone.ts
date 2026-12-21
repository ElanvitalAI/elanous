import { execFileSync, spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { factGet } from '../../../kit/resource-facts/get.js';
import type { HostFact, ResourceFacts } from '../../../kit/resource-facts/types.js';
import type { SimWorldScenario } from '../types.js';

const tools = resolve(import.meta.dir, '../../../../seat-state/RES/tools');
const filterKey = 'remote.origin.partialclonefilter';

function shard(host: string, priority: number, extra: Partial<HostFact> = {}): HostFact {
  return {
    host, roles: ['gate'], paid: false, paidApproved: true, hq: false, health: 'healthy',
    priority, ncpu: 8, note: null, source: 'ledger', state: 'active', registryHealth: 'ready',
    tags: ['cloud:local', 'role:test-shard'], ...extra,
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PREGATE-HOSTS-FULL-CLONE-NO-FIXED-LIST',
  title: 'World shard admission and full pregate repositories on two workers',
  async run(ctx) {
    const preferred = 'sim-preferred';
    const workers = ['sim-laptop', 'sim-mini'];
    const facts = { hosts: [
      shard('sim-cloud', 0, { tags: ['cloud:gcp', 'role:test-shard'] }),
      shard('sim-stopped', 1, { registryHealth: 'down' }),
      shard('sim-other-role', 2, { tags: ['role:review'] }),
      shard(workers[0]!, 20), shard(workers[1]!, 30), shard(preferred, 40),
    ], retryHosts: [preferred] } as unknown as ResourceFacts;
    const admitted = factGet(facts, 'hosts.pregate-shards');
    if (JSON.stringify(admitted) !== JSON.stringify([preferred, ...workers, 'sim-cloud'])) {
      return { ok: false, diff: `Unexpected world shard admission: ${JSON.stringify(admitted)}` };
    }
    ctx.recorder.event('pregate.world-admission', { admitted });

    const cli = join(ctx.universeRoot, 'world-facts');
    writeFileSync(cli, '#!/bin/sh\n[ "$*" = "world facts get hosts.pregate-placement --json" ] || exit 2\nprintf "%s\\n" "$SIM_ADMITTED"\n', { mode: 0o700 });
    const env = { ...process.env, RES_FACTS_CLI: cli, RES_HOST_LEDGER: '', RES_ADMITTED_HOSTS: '', SIM_ADMITTED: JSON.stringify(admitted) };
    const repo = join(ctx.universeRoot, 'upstream');
    const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', timeout: 15_000 }).trim();
    git('init', '--quiet', repo);
    git('-C', repo, 'config', 'uploadpack.allowFilter', 'true');
    writeFileSync(join(repo, 'source.txt'), 'Synthetic source for pregate\n');
    git('-C', repo, 'add', 'source.txt');
    git('-C', repo, '-c', 'user.name=SimKit', '-c', 'user.email=sim@example.invalid', 'commit', '-qm', 'Base');
    const base = git('-C', repo, 'rev-parse', 'HEAD');
    writeFileSync(join(repo, 'source.txt'), 'Synthetic pregate change\n');
    git('-C', repo, 'add', 'source.txt');
    git('-C', repo, '-c', 'user.name=SimKit', '-c', 'user.email=sim@example.invalid', 'commit', '-qm', 'Head');
    const head = git('-C', repo, 'rev-parse', 'HEAD');

    for (const host of workers) {
      const mirror = join(ctx.universeRoot, `${host}.git`);
      git('clone', '--quiet', '--bare', '--filter=blob:none', pathToFileURL(repo).href, mirror);
      const before = git('-C', mirror, 'config', '--get', filterKey);
      const missingBefore = git('-C', mirror, 'rev-list', '--objects', '--all', '--missing=print').split('\n').some(line => line.startsWith('?'));
      execFileSync('python3', [join(tools, 'pregate-full-clone.py'), mirror], { timeout: 15_000 });
      const after = spawnSync('git', ['-C', mirror, 'config', '--get', filterKey], { encoding: 'utf8' });
      const missingAfter = git('-C', mirror, 'rev-list', '--objects', '--all', '--missing=print').split('\n').some(line => line.startsWith('?'));
      ctx.recorder.event('pregate.clone', { host, before, after: after.stdout.trim(), missingBefore, missingAfter });
      if (before !== 'blob:none' || !missingBefore || after.status !== 1 || after.stdout || missingAfter) {
        return { ok: false, diff: `Full clone conversion failed for ${host}` };
      }

      const plan = spawnSync('python3', [join(tools, 'pregate.py'), head, '--base', base, '--host', host, '--light', '--plan'],
        { env, encoding: 'utf8', timeout: 15_000 });
      if (plan.status !== 0 || JSON.parse(plan.stdout).status !== 'PLAN_ONLY_NOT_EXECUTED') {
        return { ok: false, diff: `Light pregate rejected ${host}: ${plan.stderr}` };
      }
      // The remote light execution supplies a synthetic result after real admission and a local source check.
      git('-C', mirror, 'diff', '--check', base, head);
      ctx.recorder.event('pregate.light-result', { host, head, status: 'LIGHT_PASS_NOT_FULL_GATE', synthetic: true });
    }
    return { ok: true };
  },
}];
