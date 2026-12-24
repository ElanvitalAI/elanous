import { strict as assert } from 'node:assert';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const policyPath = resolve('graphs/policies/browser-rehearsal-0104.yaml');
const receipt = (platform: string, scene: string, at: number, extra: Record<string, unknown> = {}) => ({
  packaged: true, platform, device: (platform === 'darwin' ? 'a' : 'b').repeat(64),
  launch: '12345678-1234-1234-1234-123456789abc', version: '1.2.3', scene, at,
  signatureVerified: true, completed: true, canaries: 0, seconds: 45, taps: 1,
  handleVerified: true, modelCalls: 0, regressionGenerated: true, roundTrip: true, secretFrames: 0, ...extra,
});

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-50305-PROOF',
  title: 'Rehearsal real entrypoint fails closed and explains recovery',
  async run({ universeRoot, recorder }) {
    const ledger = join(universeRoot, 'receipts.jsonl');
    const config = join(universeRoot, 'config');
    const good = ['A', 'B', 'C'].flatMap((s, i) => [receipt('darwin', s, i * 2 + 1), receipt('win32', s, i * 2 + 2)]);
    const save = (rows: unknown[]) => writeFileSync(ledger, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
    const run = (preload?: string) => {
      const args = ['--config-dir', config, 'browser', 'device-lane', 'rehearsal-0104', ledger];
      const child = spawnElanousSync(args, { stateDir: config, ...(preload ? { bin: preload } : {}), encoding: 'utf8', timeout: 30000 });
      assert.equal(child.error, undefined);
      const result = JSON.parse(String(child.stdout)) as { ok: boolean; missing: string[]; next: string; reason?: string };
      assert.equal(child.status, result.ok ? 0 : 1, String(child.stderr));
      return result;
    };
    save(good);
    assert.equal(run().ok, true);
    for (const extra of [{ canaries: 1 }, { completed: false }]) {
      save([...good, receipt('darwin', 'A', 10, extra)]);
      const result = run();
      assert.equal(result.ok, false);
      assert.ok(result.missing.includes('A:darwin'));
    }
    recorder.event('rehearsal-pass-then-fail', { synthetic: true });
    writeFileSync(ledger, '');
    const empty = run();
    assert.equal(empty.ok, false);
    assert.ok(empty.missing.includes('A:darwin'));
    const invalids: [string, string][] = [
      ['{broken', 'JSON'],
      ['null', 'receipt'],
      [[good[0], { ...good[1], version: '2.0.0' }].map(row => JSON.stringify(row)).join('\n'), 'version'],
      [[good[0], receipt('darwin', 'A', 2, { device: 'c'.repeat(64) })].map(row => JSON.stringify(row)).join('\n'), 'device'],
      [[good[0], receipt('darwin', 'A', 1)].map(row => JSON.stringify(row)).join('\n'), 'chronological'],
    ];
    const errors: string[] = [];
    for (const [contents, hint] of invalids) {
      writeFileSync(ledger, contents);
      const result = run();
      if (result.ok || !result.missing?.length || !result.next?.includes(hint) || !result.reason) {
        errors.push(`${hint}: ${JSON.stringify(result)}`);
      }
    }
    assert.deepEqual(errors, []);
    unlinkSync(ledger);
    const unreadable = run();
    assert.equal(unreadable.ok, false);
    assert.ok(unreadable.missing.includes('ledger'));
    assert.ok(unreadable.next.includes('readable'));
    recorder.event('rehearsal-invalid-ledger-recovery', { synthetic: true });
    save(good);
    const preload = join(universeRoot, 'policy-preload.ts');
    writeFileSync(preload, `import { mock } from 'bun:test';\nmock.module(${JSON.stringify(policyPath)}, () => ({ default: { version: 1, platforms: ['darwin','win32'], scenes: ['A'], runsPerPlatform: 1, maxLedgers: 16 } }));\nawait import(${JSON.stringify(resolve('bin/elanous.mjs'))});\n`);
    const invalidPolicy = run(preload);
    assert.equal(invalidPolicy.ok, false);
    assert.ok(invalidPolicy.missing.includes('policy:B'));
    assert.ok(invalidPolicy.missing.includes('policy:C'));
    assert.ok(invalidPolicy.next.includes('policy'));
    recorder.event('rehearsal-policy-missing-scene', { synthetic: true });
    recorder.event('rehearsal-bin-entrypoint', { synthetic: true });
    return { ok: true };
  },
}];
