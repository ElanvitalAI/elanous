import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { orchestratorShardEnv } from '../self-implement/weave-orchestrator-test-both-forms.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-63656-PROOF',
  title: 'Orchestrator test shards carry their own state provenance',
  async run(ctx) {
    for (const shard of ['0', '1', '0']) {
      const home = join(ctx.universeRoot, `home-${shard}`);
      const env = orchestratorShardEnv(home, { NODE_ENV: 'test', PATH: process.env.PATH, ELANOUS_STATE_DIR: '/foreign', ELANOUS_STATE_DIR_SOURCE: 'explicit' });
      const child = spawnSync(process.execPath, ['-e', 'console.log(JSON.stringify([process.env.HOME,process.env.ELANOUS_HOME,process.env.ELANOUS_STATE_DIR,process.env.ELANOUS_STATE_DIR_SOURCE,process.env.ELANOUS_CONFIG_DIR,process.env.TMPDIR]))'], { env, encoding: 'utf8', timeout: 10_000 });
      if (child.error || child.status !== 0) return simWorldFailure(`Shard child failed: ${child.error?.message ?? child.stderr}`);
      let actual: unknown;
      try { actual = JSON.parse(child.stdout); } catch { return simWorldFailure('Shard child did not return valid JSON'); }
      const expected = [home, join(home, 'install'), join(home, '.elanous'), 'test', join(home, '.elanous'), join(home, 'tmp')];
      if (JSON.stringify(actual) !== JSON.stringify(expected)) return simWorldFailure(`Shard ${shard} environment differs: ${JSON.stringify(actual)}`);
      ctx.recorder.event('shard-environment', { shard, source: 'test' });
    }
    return { ok: true };
  },
}];
