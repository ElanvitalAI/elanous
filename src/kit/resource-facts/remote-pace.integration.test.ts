import { test, expect } from 'bun:test';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { llmAccountsViewYaml } from './llm-pack.js';

test('remote HQ pace changes account decision and HQ failure refuses a live pick', () => {
  const dir = mkdtempSync(join(tmpdir(), 'remote-pace-'));
  try {
    writeFileSync(join(dir, 'pack.yaml'), llmAccountsViewYaml());
    const wrapper = join(dir, 'hq');
    writeFileSync(wrapper, `#!/bin/sh\nif [ "$PACE_FAILURE" = 1 ]; then exit 1; fi\nprintf '%s\\n' "$PACE_FRAME"\n`, { mode: 0o755 });
    const source = `const { llmAccountDecision } = require('./src/kit/resource-facts/llm-decide.ts'); const { livePick } = require('./src/kit/resource-facts/llm-pick.ts'); if (process.env.PACE_FAILURE) console.log(JSON.stringify(livePick({ use: 'hand', provider: 'openai-codex' }))); else { const d = llmAccountDecision(); console.log(JSON.stringify({ route: d.route['openai-codex'], team: d.accounts.find(a => a.id === 'openai-codex:team') })); }`;
    const run = (rows: object, failure = false) => {
      const env: NodeJS.ProcessEnv = { ...process.env, HOME: dir, LLM_ACCOUNT_POLICY_PACK: join(dir, 'pack.yaml'), LLM_ACCOUNT_POLICY_OVERLAY: join(dir, 'missing.yaml'), RESOURCE_FACTS_LEDGER: join(dir, 'events.jsonl'), ELANOUS_HQ_ELN: wrapper, PACE_FRAME: `ELN-HQ-ANSWER ${JSON.stringify({ ok: true, result: rows })}`, PACE_FAILURE: failure ? '1' : '' };
      delete env.ELANOUS_STATE_DIR; delete env.ELANOUS_REMOTE_HOST; delete env.ELANOUS_HQ_FORWARDED;
      const p = spawnSync(process.execPath, ['-e', source], { cwd: process.cwd(), env, encoding: 'utf8', timeout: 30000 });
      expect(p.status).toBe(0);
      return JSON.parse(p.stdout.trim().split('\n').at(-1)!);
    };
    const baseline = run({ 'openai-codex:team': { pace: 0, state: 'cold', why: 'under budget' } });
    const hot = run({ 'openai-codex:team': { pace: 21.9, state: 'hot', why: 'over budget' } });
    expect(baseline.team.demote.value).toBe(false);
    expect(hot.team.demote.value).toBe(true);
    expect(hot.route.indexOf('team')).toBeGreaterThan(baseline.route.indexOf('team'));
    const failed = run({}, true);
    expect(failed.verdict).toBe('refused');
    expect(failed.why).toContain('HQ account pace unavailable');
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 120000);
