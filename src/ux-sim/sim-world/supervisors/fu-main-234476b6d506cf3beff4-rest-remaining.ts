import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { getUserConfig } from '../../../user-config.js';
import { harnessLaunchPolicyConfig } from '../../../harness/harness-substrate-default.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-234476B6D506CF3BEFF4-REST-REMAINING',
  title: 'Operational launch policy survives a missing derived policy',
  async run(ctx) {
    const operationalRoot = join(ctx.universeRoot, 'operational');
    const derivedRoot = join(ctx.universeRoot, 'derived');
    mkdirSync(operationalRoot, { recursive: true });
    mkdirSync(derivedRoot, { recursive: true });
    writeFileSync(join(operationalRoot, 'config.json'), JSON.stringify({ llm: { codexQuotaPolicy: 'credits', codexAccountRotationThresholdPercentByAccount: { team: 97, other: 99 }, fallbackChain: ['codex-rotate'] }, harness: { podPool: 'pool-msb1@msb1:8' } }));
    const warnings: string[] = [];
    const selected = harnessLaunchPolicyConfig({ derived: getUserConfig(join(derivedRoot, 'config.json')), derivedRoot, operationalRoot, warn: line => warnings.push(line) });
    assert.equal(selected.llm?.codexQuotaPolicy, 'credits');
    assert.deepEqual(selected.llm?.codexAccountRotationThresholdPercentByAccount, { team: 97, other: 99 });
    assert.deepEqual(selected.llm?.fallbackChain, ['codex-rotate']);
    assert.equal(selected.harness?.podPool, 'pool-msb1@msb1:8');
    assert.equal(warnings.length, 1);

    // The existing isolated fixture enters the registered self orchestrate CLI and checks
    // actual pool and provider plans, including refusal cases, with external ports stubbed.
    const cwd = resolve(import.meta.dir, '../../../..');
    const result = spawnSync(process.execPath, ['test', 'src/harness/harness-substrate-default.test.ts', '-t', 'selfOrchestrateCmd uses operational policy under NODE_ENV=test with a missing derived policy'], { cwd, encoding: 'utf8', timeout: 60000 });
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    assert.equal(result.error, undefined, `CLI test could not run: ${result.error}`);
    assert.equal(result.status, 0, `CLI test failed: ${output}`);
    assert.match(output, /\b1 pass\b/);
    assert.match(output, /\b0 fail\b/);
    assert.match(output, /Ran 1 test across 1 file/);
    ctx.recorder.event('launch-policy-checked', { warningCount: warnings.length, cliTests: 1 });
    return { ok: true };
  },
}];