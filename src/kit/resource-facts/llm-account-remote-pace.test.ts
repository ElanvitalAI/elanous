import { expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

// Run in a fresh process: bun test preloads an isolated universe, which intentionally disables HQ forwarding.
// This child's operating universe is itself an empty temporary HOME, never the operator's home or state.
test('llmAccountDecision uses remote HQ pace and propagates HQ failure', () => {
  const dir = mkdtempSync(join(tmpdir(), 'remote-pace-decision-'));
  try {
    const home = join(dir, 'home');
    mkdirSync(home);
    const fake = join(dir, 'fake-eln');
    const calls = join(dir, 'calls');
    const response = join(dir, 'response');
    writeFileSync(fake, `#!/bin/sh\nprintf '%s\\n' "$*" >> "$FAKE_CALLS"\n[ "$1 $2 $3" = 'work hq-tool account-pace' ] || exit 19\n[ "$ELANOUS_HQ_FORWARDED" = 1 ] || exit 20\n[ -f "$FAKE_RESPONSE" ] || exit 21\nprintf 'ELN-HQ-ANSWER '\ncat "$FAKE_RESPONSE"\nprintf '\\n'\n`);
    chmodSync(fake, 0o755);
    const runner = join(dir, 'runner.ts');
    const decisionPath = resolve(import.meta.dir, 'llm-decide.ts');
    const remotePath = resolve(import.meta.dir, '../remote-hand/hq-ledger.ts');
    writeFileSync(runner, `import { llmAccountDecision } from ${JSON.stringify(decisionPath)};
import { remoteHandHqEln } from ${JSON.stringify(remotePath)};
import { writeFileSync, unlinkSync } from 'node:fs';
import { strict as assert } from 'node:assert';
assert.equal(remoteHandHqEln(), process.env.ELANOUS_HQ_ELN);
const response = process.env.FAKE_RESPONSE!;
writeFileSync(response, JSON.stringify({ok:true,result:{}}));
const baseline = llmAccountDecision().route['openai-codex']!;
assert.ok(baseline.indexOf('team') >= 0 && baseline.indexOf('third') > baseline.indexOf('team'), JSON.stringify(baseline));
writeFileSync(response, JSON.stringify({ok:true,result:{'openai-codex:team':{pace:2,state:'hot',why:'team burns hot'},'openai-codex:third':{pace:0.2,state:'cold',why:'third burns cold'}}}));
const result = llmAccountDecision();
const route = result.route['openai-codex']!;
assert.ok(route.indexOf('third') >= 0 && route.indexOf('team') > route.indexOf('third'), JSON.stringify(route));
assert.equal(result.accounts.find(a => a.id === 'openai-codex:team')?.demote.value, true);
unlinkSync(response);
assert.throws(() => llmAccountDecision(), /HQ account pace unavailable/);
console.log(JSON.stringify({baseline, route, propagated:true}));
`);
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, ELANOUS_STATE_DIR: join(home, '.elanous'), ELANOUS_HQ_ELN: fake, FAKE_CALLS: calls, FAKE_RESPONSE: response, RESOURCE_FACTS_LEDGER: join(dir, 'ledger.jsonl') };
    for (const key of ['ELANOUS_REMOTE_HOST', 'ELANOUS_HQ_FORWARDED', 'ELANOUS_TEST_USER_HOME', 'ELANOUS_TEST_USER_HOME_PID', 'ELANOUS_CONFIG_DIR', 'LLM_ACCOUNT_POLICY_PACK', 'LLM_ACCOUNT_POLICY_OVERLAY']) delete env[key];
    const child = spawnSync(process.execPath, [runner], { cwd: resolve(import.meta.dir, '../../..'), env, encoding: 'utf8', timeout: 30000 });
    expect({ status: child.status, stdout: child.stdout, stderr: child.stderr, error: child.error?.message }).toEqual(expect.objectContaining({ status: 0 }));
    expect(JSON.parse(child.stdout.trim()).propagated).toBe(true);
    expect(readFileSync(calls, 'utf8').trim().split('\n')).toHaveLength(3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
