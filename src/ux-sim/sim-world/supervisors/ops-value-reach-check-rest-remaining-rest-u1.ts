// Preserve the base scenario and exercise the additional reach checks.
import { simWorldScenarios as baseScenarios } from './ops-value-reach-check.js';
// Synthetic reach checks and changed launch values on an empty host.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { setOpsValue } from '../../../kit/ops-values/live.js';
import { LAUNCH_VALUE_KEYS, launchEnv } from '../../../agent-mission/launch-env.js';
import { launchPushScope, readPushScopePolicy } from '../../../agent-mission/push-scope.js';
import { workLimits } from '../../../worker/work-limits.js';
import { parseOpsRegistry, requireLaunchReach, requireOpsReach, requireReachCheck } from '../../../kit/ops-values/index.js';
import { readOpsRegistry } from '../../../kit/ops-values/registry.js';
import { loadAlwaysRatchetPatterns, resolveAlwaysRatchetTests } from '../../../../scripts/ratchets/always-ratchets.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OPS-VALUE-REACH-CHECK-REST-REMAINING-REST-U1',
  title: 'Operating value reach classification and empty host',
  async run(ctx) {
    const base = baseScenarios.find(s => s.id === 'OPS-VALUE-REACH-CHECK');
    if (!base) return { ok: false, diff: 'missing base scenario OPS-VALUE-REACH-CHECK' };
    const baseResult = await base.run(ctx);
    if (!baseResult.ok) return baseResult;
    const old = parseOpsRegistry({ version: 1, writers: ['OP'], keys: {} });
    const registry = (key: string, reach?: string) => parseOpsRegistry({ version: 1, writers: ['OP'], keys: { [key]: { type: 'int', ...(reach ? { reach } : {}) } } });
    assert.throws(() => requireReachCheck(registry('new.yaml#limit'), old, [], []), /new\.yaml#limit/);
    assert.throws(() => requireReachCheck(registry('unsent.yaml#limit', 'launch'), old, [], []), /unsent\.yaml#limit/);
    assert.throws(() => requireReachCheck(registry('hq.yaml#limit', 'headquarters'), old, [], ['hq.yaml#limit']), /hq\.yaml#limit/);
    assert.doesNotThrow(() => requireReachCheck(registry('body.yaml#limit', 'launch'), old, ['body.yaml#limit'], ['body.yaml#limit']));
    const complete = parseOpsRegistry({ version: 1, writers: ['OP'], keys: {
      'synthetic.yaml#head': { type: 'int', reach: 'headquarters' },
      'synthetic.yaml#body': { type: 'int', reach: 'launch' },
      'synthetic.yaml#other': { type: 'bool', reach: 'headquarters' },
    } });
    assert.deepEqual(complete.keys.map(row => [row.pattern, row.reach]), [['synthetic.yaml#head', 'headquarters'], ['synthetic.yaml#body', 'launch'], ['synthetic.yaml#other', 'headquarters']]);
    assert.doesNotThrow(() => requireOpsReach(complete));
    assert.doesNotThrow(() => requireReachCheck(complete, old, ['synthetic.yaml#body'], ['synthetic.yaml#body']));
    for (const row of complete.keys) {
      const missing = { ...complete, keys: complete.keys.map(key => key.pattern === row.pattern ? { ...key, reach: undefined } : key) };
      assert.throws(() => requireReachCheck(missing, old, ['synthetic.yaml#body'], ['synthetic.yaml#body']), (error: Error) => error.message.includes(row.pattern));
    }
    assert.doesNotThrow(() => requireLaunchReach(complete, ['synthetic.yaml#body']));
    assert.throws(() => requireOpsReach(registry('prior.yaml#missing')), /prior\.yaml#missing/);
    assert.throws(() => requireLaunchReach(registry('prior.yaml#unsent', 'launch'), []), /prior\.yaml#unsent/);
    const actual = readOpsRegistry(join(process.cwd(), 'graphs/policies/ops-values.yaml'));
    const carried = ['work-limits.yaml#body_wall_min', 'work-limits.yaml#command_default_sec', 'work-limits.yaml#command_max_sec', 'work-limits.yaml#command_silent_sec', 'work-limits.yaml#batch_long_percent', 'work-limits.yaml#batch_memory_floor_mb', 'mission-push-scope.yaml#enabled', 'fleet-conductor.yaml#foreign_pr.file_cap', 'fleet-conductor.yaml#foreign_pr.extra_files'];
    assert.deepEqual([...LAUNCH_VALUE_KEYS].sort(), [...carried].sort());
    assert.deepEqual(actual.keys.filter(row => row.reach === 'launch').map(row => row.pattern).sort(), [...carried].sort());
    assert.ok(resolveAlwaysRatchetTests(process.cwd(), loadAlwaysRatchetPatterns(process.cwd())).includes('scripts/ratchets/ops-value-reach.test.ts'));
    const hq = join(ctx.universeRoot, 'hq');
    const host = join(ctx.universeRoot, 'empty-host');
    const values = { body_wall_min: 90, command_default_sec: 120, command_max_sec: 900, command_silent_sec: 180, batch_long_percent: 37, batch_memory_floor_mb: 1024 };
    for (const [key, value] of Object.entries(values)) {
      const result = await setOpsValue({ key: `work-limits.yaml#${key}`, value, by: 'OP', why: 'synthetic reach scene' }, { stateRoot: hq });
      assert.equal(result.ok, true, `${key}: ${result.error}`);
    }
    const scopeSet = await setOpsValue({ key: 'mission-push-scope.yaml#enabled', value: true, by: 'OP', why: 'synthetic reach scene' }, { stateRoot: hq });
    assert.equal(scopeSet.ok, true, `mission-push-scope.yaml#enabled: ${scopeSet.error}`);
    const before = workLimits({}, host);
    assert.deepEqual(before, {}, `empty host: ${JSON.stringify(before)}`);
    assert.equal(readPushScopePolicy(host).enabled, false);
    const checkout = join(ctx.universeRoot, 'checkout');
    mkdirSync(checkout, { recursive: true });
    execFileSync('git', ['init', '-q', '-b', 'OP/sim', checkout]);
    execFileSync('git', ['-C', checkout, 'remote', 'add', 'origin', 'https://github.com/joosung80/elanous-agent.git']);
    assert.equal(launchPushScope(host, checkout, 'codex', {}), undefined);
    const previous = process.env.ELANOUS_WORK_LIMITS;
    delete process.env.ELANOUS_WORK_LIMITS;
    let sent: Record<string, string>;
    try { sent = launchEnv(hq); } finally {
      if (previous === undefined) delete process.env.ELANOUS_WORK_LIMITS;
      else process.env.ELANOUS_WORK_LIMITS = previous;
    }
    assert.deepEqual(launchPushScope(host, checkout, 'codex', sent), { repo: 'joosung80/elanous-agent', branch: 'OP/sim', base: 'main' });
    assert.equal(launchPushScope(host, checkout, 'other-agent', sent), undefined);
    const received = workLimits(sent, host);
    assert.deepEqual(received, { body_wall_min: 90, command_default_sec: 120, command_max_sec: 900, command_silent_sec: 180, batch_long_percent: 37, batch_memory_floor_mb: 1024 }, `received: ${JSON.stringify(received)}`);
    ctx.recorder.event('changed-work-limits-received', { received });
    return { ok: true };
  },
}];
