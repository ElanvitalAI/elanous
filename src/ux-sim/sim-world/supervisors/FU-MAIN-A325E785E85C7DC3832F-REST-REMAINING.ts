import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../scenario.js';

const root = resolve(import.meta.dir, '../../../..');
const name = 'auto fallthrough → grok from env when no subscription exists';

function runProviderTests(args: string[], passes: number): void {
  const result = spawnSync(process.execPath, ['test', 'test/provider-summary.test.ts', ...args], {
    cwd: root, encoding: 'utf8', timeout: 120_000,
  });
  const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
  assert.equal(result.error, undefined, String(result.error));
  assert.equal(result.status, 0, output);
  assert.match(output, new RegExp(`\\b${passes} pass\\b`));
  assert.match(output, /\b0 fail\b/);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-A325E785E85C7DC3832F-REST-REMAINING',
  title: 'Provider summary env fallthrough and Grok credential precedence remain green',
  async run(ctx) {
    try {
      // Exactly one matching test excludes a missing or duplicate test case.
      runProviderTests(['--test-name-pattern', `${name}$`], 1);
      // Exercise the existing subscription, environment and config precedence cases.
      runProviderTests(['--test-name-pattern', 'grok (subscription takes precedence|env API key takes precedence|config apiKey alone)'], 3);
      ctx.recorder.event('provider.summary.proof', { targeted: 1, precedence: 3 });
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: String(error) };
    }
  },
}];
