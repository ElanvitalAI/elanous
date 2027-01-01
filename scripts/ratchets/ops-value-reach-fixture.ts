import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { LAUNCH_VALUE_KEYS, launchEnv } from '../../src/agent-mission/launch-env.js';
import { OpsValueStore, opsLedgerPath } from '../../src/kit/ops-values/store.js';
import { resetOpsValuesMemo } from '../../src/kit/ops-values/reader.js';
import { pathToFileURL } from 'node:url';

/** A real HQ ledger, real launcher, and a different host with no ledger. */
export function assertLaunchPropagation(root: string): unknown {
  const hq = join(root, 'hq'), host = join(root, 'host'), checkout = join(root, 'checkout');
  mkdirSync(checkout, { recursive: true });
  const git = (...args: string[]) => {
    const result = spawnSync('git', ['-C', checkout, ...args], { encoding: 'utf8', timeout: 10_000 });
    assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`);
  };
  git('init', '-q', '-b', 'OP/reach-proof');
  git('remote', 'add', 'origin', 'https://github.com/joosung80/elanous-agent.git');
  const values = { body_wall_min: 91, command_default_sec: 121, command_max_sec: 1201, command_silent_sec: 181, batch_long_percent: 31, batch_memory_floor_mb: 1024 };
  assert.deepEqual([...LAUNCH_VALUE_KEYS].sort(), [...Object.keys(values).map(key => `work-limits.yaml#${key}`), 'mission-push-scope.yaml#enabled', 'fleet-conductor.yaml#foreign_pr.file_cap', 'fleet-conductor.yaml#foreign_pr.extra_files'].sort(), 'every launch value has an independent propagation expectation');
  const store = OpsValueStore.open(hq);
  assert.ok(store, 'HQ ledger opens');
  try {
    for (const [key, value] of Object.entries(values)) store.set(`work-limits.yaml#${key}`, value, 'OP', 'synthetic proof', null, new Date().toISOString());
    store.set('mission-push-scope.yaml#enabled', true, 'OP', 'synthetic proof', null, new Date().toISOString());
    store.set('fleet-conductor.yaml#foreign_pr.file_cap', 73, 'TC', 'synthetic proof', null, new Date().toISOString());
    store.set('fleet-conductor.yaml#foreign_pr.extra_files', 7, 'TC', 'synthetic proof', null, new Date().toISOString());
  } finally { store.close(); }
  assert.equal(existsSync(opsLedgerPath(host)), false, 'host ledger must be absent');
  const previous = process.env.ELANOUS_WORK_LIMITS;
  delete process.env.ELANOUS_WORK_LIMITS;
  resetOpsValuesMemo();
  try {
    const env = launchEnv(hq);
    assert.equal(env.ELANOUS_MISSION_PUSH_SCOPE, 'on', 'push scope is carried');
    assert.deepEqual(JSON.parse(env.ELANOUS_WORK_LIMITS!).foreign_pr, { file_cap: 73, extra_files: 7 });
    const workModule = pathToFileURL(join(process.cwd(), 'src/worker/work-limits.ts')).href;
    const scopeModule = pathToFileURL(join(process.cwd(), 'src/agent-mission/push-scope.ts')).href;
    const script = `import { workLimits } from ${JSON.stringify(workModule)}; import { launchPushScope } from ${JSON.stringify(scopeModule)}; console.log(JSON.stringify({ limits: workLimits(process.env, ${JSON.stringify(host)}), scope: launchPushScope(${JSON.stringify(host)}, ${JSON.stringify(checkout)}, 'codex', process.env) }));`;
    const body = spawnSync('bun', ['-e', script], { cwd: process.cwd(), env: { ...process.env, ...env, ELANOUS_STATE_DIR: host }, encoding: 'utf8', timeout: 20_000 });
    assert.equal(body.status, 0, `empty-ledger body failed: ${body.stderr}`);
    const received = JSON.parse(body.stdout);
    assert.deepEqual(received.limits, values, 'each work limit reaches the empty-ledger host');
    assert.deepEqual(received.scope, { repo: 'joosung80/elanous-agent', branch: 'OP/reach-proof', base: 'main' }, 'push scope reaches the empty-ledger runtime');
    assert.equal(existsSync(opsLedgerPath(host)), false, 'host stayed without a ledger');
    return received;
  } finally {
    if (previous === undefined) delete process.env.ELANOUS_WORK_LIMITS; else process.env.ELANOUS_WORK_LIMITS = previous;
    resetOpsValuesMemo();
  }
}
