import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerCredCommands } from '../../../cli/cred-cli.js';
import { modifyVaultMeta } from '../../../nexus/config/secrets/vault/meta.js';
import type { SimWorldScenario } from '../types.js';

const now = new Date('2026-12-22T12:00:00Z');
const expiresAt = '2026-12-22T00:00:00.000Z';
const id = 'site:renew.example:key';
const canary = 'SYNTHETIC-SECRET-MUST-NOT-APPEAR';
export const cases = ['daily', 'stale', 'empty', 'corrupt', 'text', 'nonexistent-date'] as const;

/** Synthetic disk events enter the production Commander action, without replacing the report reader. */
export async function proveDailyReport(root: string, scene: typeof cases[number]) {
  const dir = mkdtempSync(join(root, 'daily-report-'));
  const logs: string[] = [], errors: string[] = [];
  let code = -1;
  const receipt = (itemId: string, expiry: string, outcome: string, at: string) => {
    const key = createHash('sha256').update(JSON.stringify([itemId, expiry])).digest('hex');
    writeFileSync(join(dir, 'renewals', key + '.json'), JSON.stringify({ id: itemId, expiresAt: expiry, outcome, at, secret: canary }));
  };
  const item = (itemId: string, expiry?: string) => modifyVaultMeta(dir, itemId, () => ({
    result: undefined, next: { id: itemId, kind: 'static', provider: 'synthetic', ownerHost: 'sim',
      allowedHosts: [], expiresAt: expiry, createdAt: now.toISOString(), updatedAt: now.toISOString(), generation: 0 },
  }));
  try {
    mkdirSync(join(dir, 'renewals'));
    if (scene !== 'empty') item(id, expiresAt);
    if (scene === 'daily' || scene === 'text') {
      receipt(id, expiresAt, 'stored', now.toISOString());
      item('site:other.example:key', expiresAt);
      receipt('site:other.example:key', expiresAt, 'pending', '2026-12-21T23:59:59Z');
      item('site:unknown.example:key');
    }
    if (scene === 'stale') receipt(id, '2026-12-21T00:00:00.000Z', 'stored', now.toISOString());
    if (scene === 'nonexistent-date') receipt(id, expiresAt, 'stored', '2026-02-30T00:00:00Z');
    if (scene === 'corrupt') receipt(id, expiresAt, 'stored', 'invalid-' + canary);
    const program = new Command().exitOverride();
    registerCredCommands(program, {
      renewalVaultDir: () => dir, now: () => now,
      listSecrets: async () => { throw new Error('must not read secrets'); },
      getSecret: async () => { throw new Error('must not read secrets'); },
      storageBackend: () => 'unused', initializeBackend: () => { throw new Error('must not initialize backend'); },
      output: { log: line => logs.push(line), error: line => errors.push(line) }, setExitCode: value => { code = value; },
    });
    await program.parseAsync(scene === 'text' ? ['cred', 'renew', 'status'] : ['cred', 'renew', 'status', '--json'], { from: 'user' });
    assert.ok(!JSON.stringify([logs, errors]).includes(canary));
    if (scene === 'corrupt' || scene === 'nonexistent-date') {
      assert.equal(code, 1); assert.equal(logs.length, 0); assert.match(errors[0]!, /unavailable/);
      return;
    }
    assert.equal(code, 0); assert.deepEqual(errors, []);
    if (scene === 'text') {
      assert.match(logs[0]!, /2026-12-22T12:00:00\.000Z/);
      assert.match(logs[0]!, /needs attention: 2/);
      return;
    }
    const report = JSON.parse(logs[0]!);
    assert.equal(report.day, '2026-12-22');
    if (scene === 'daily') {
      assert.equal(report.renewedToday, 1);
      assert.equal(report.needsAttention, 2);
      assert.deepEqual(report.credentials.map((r: any) => [r.expiry, r.renewal, r.today]),
        [['expired', 'pending', false], ['expired', 'stored', true], ['unknown', 'not-attempted', false]]);
    } else if (scene === 'stale') {
      assert.equal(report.renewedToday, 0);
      assert.equal(report.credentials[0].renewal, 'not-attempted');
      assert.equal(report.needsAttention, 1);
    } else assert.deepEqual(report.credentials, []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = cases.map(scene => ({
  id: 'GOAL-CRED-RENEW-DAILY-REPORT-PROOF' + (scene === 'daily' ? '' : '-' + scene.toUpperCase()),
  title: `Credential daily report: ${scene}`,
  async run(ctx) {
    try { await proveDailyReport(ctx.universeRoot, scene); return { ok: true }; }
    catch (error) { return { ok: false, diff: String(error) }; }
  },
}));
