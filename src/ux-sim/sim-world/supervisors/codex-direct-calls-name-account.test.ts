import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { buildLoaded } from '../../../kit/resource-facts/llm-accounts.js';
import { buildOverrideSet } from '../../../kit/resource-facts/llm-override.js';
import { llmAccountsViewYaml } from '../../../kit/resource-facts/llm-pack.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';

test('scene uses its synthetic policy even when the host forbids its default login', () => {
  const root = mkdtempSync(join(tmpdir(), 'codex-scene-host-ban-'));
  try {
    const policyDir = join(import.meta.dir, '../../../../graphs/policies/llm');
    const pack = join(root, 'pack.yaml');
    const yaml = llmAccountsViewYaml(policyDir);
    writeFileSync(pack, yaml);
    const loaded = buildLoaded({ packRaw: { present: true, raw: parse(yaml), error: null }, overlayRaw: { present: false, raw: null, error: null }, packPath: pack, overlayPath: 'none', changedAtMs: 0 });
    if (!loaded.pack) throw new Error('synthetic policy pack did not load');
    const ban = buildOverrideSet({ by: 'OP', scope: 'openai-codex:default', action: 'skip', why: 'synthetic host ban', now: new Date() }, loaded.pack.overrides.defaultHours, []);
    if ('error' in ban) throw new Error(ban.error);
    const state = join(root, 'scene-state');
    mkdirSync(state, { recursive: true });
    const ledger = resourceLedgerPath(join(root, '.elanous'));
    mkdirSync(dirname(ledger), { recursive: true });
    writeFileSync(ledger, `${JSON.stringify(ban.event)}\n`);
    const script = `
      const { codexAccountRefusal, liveCodexRefusalPorts } = await import(${JSON.stringify(join(import.meta.dir, '../../../kit/resource-facts/codex-account-refusal.ts'))});
      const reason = codexAccountRefusal('default', { ...liveCodexRefusalPorts, hqUnread: () => false, elsewhere: () => null });
      if (!reason?.includes('synthetic host ban')) {
        throw Error('host ban fixture not active: ' + reason);
      }
      const { simWorldScenarios } = await import(${JSON.stringify(join(import.meta.dir, 'codex-direct-calls-name-account.ts'))});
      const previousLedger = process.env.RESOURCE_FACTS_LEDGER;
      const result = await simWorldScenarios[0].run({ universeRoot: ${JSON.stringify(state)}, recorder: { event() {} } });
      if (!result.ok) throw Error('isolated scene failed: ' + JSON.stringify(result));
      if (process.env.ELANOUS_TEST_RUNNER !== undefined) throw Error('scene leaked its test isolation flag');
      if (process.env.RESOURCE_FACTS_LEDGER !== previousLedger) throw Error('scene leaked its synthetic ledger path');
      const after = codexAccountRefusal('default', { ...liveCodexRefusalPorts, hqUnread: () => false, elsewhere: () => null });
      if (!after?.includes('synthetic host ban')) throw Error('host ban was disabled outside the scene');
    `;
    const result = Bun.spawnSync([process.execPath, '-e', script], { env: {
      PATH: process.env.PATH!, HOME: root, NODE_ENV: 'production', ELANOUS_STATE_DIR: state,
      ELANOUS_STATE_DIR_SOURCE: 'explicit', LLM_ACCOUNT_POLICY_PACK: pack,
      LLM_ACCOUNT_POLICY_OVERLAY: join(root, 'absent.yaml'), RESOURCE_FACTS_LEDGER: join(state, 'empty.jsonl'),
    }, timeout: 60_000 });
    if (result.exitCode !== 0) throw new Error(result.stderr.toString());
    expect(result.exitCode).toBe(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 90_000);
