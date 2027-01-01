import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { orchestratorShardEnv } from './weave-orchestrator-test-both-forms.js';

test('shard child receives its own test state root and provenance instead of the parent origin', () => {
  const env = orchestratorShardEnv('/tmp/scene/home-0', { PATH: process.env.PATH, ELANOUS_STATE_DIR: '/other', ELANOUS_STATE_DIR_SOURCE: 'explicit' });
  const child = spawnSync(process.execPath, ['-e', 'console.log(JSON.stringify([process.env.HOME, process.env.ELANOUS_HOME, process.env.ELANOUS_STATE_DIR, process.env.ELANOUS_STATE_DIR_SOURCE, process.env.ELANOUS_CONFIG_DIR, process.env.TMPDIR]))'], { env, encoding: 'utf8' });
  expect(child.status).toBe(0);
  expect(JSON.parse(child.stdout)).toEqual(['/tmp/scene/home-0', '/tmp/scene/home-0/install', '/tmp/scene/home-0/.elanous', 'test', '/tmp/scene/home-0/.elanous', '/tmp/scene/home-0/tmp']);
});
