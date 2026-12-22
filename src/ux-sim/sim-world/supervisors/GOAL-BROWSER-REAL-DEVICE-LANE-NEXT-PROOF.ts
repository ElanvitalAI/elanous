import { strict as assert } from 'node:assert';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Command } from 'commander';
import { registerDeviceLane } from '../../../cli/browser-device-lane.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { readTriggerDecl, openTriggerRegistry, registerTrigger, detectorOwnerRefusal } from '../../../loops/trigger-registry.js';
import { parse } from 'yaml';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-BROWSER-REAL-DEVICE-LANE-NEXT-PROOF',
  title: 'Daily device receipts become four rows and automatic failure cells',
  async run({ universeRoot }) {
    const home = mkdtempSync(join(universeRoot, 'device-daily-'));
    const previous = getElanousConfigDirOverride();
    setElanousConfigDir(home);
    const ledger = join(home, 'attempts.jsonl');
    const rows: Record<string, unknown>[] = [];
    async function daily(day: string, files = [ledger]) {
      const program = new Command().exitOverride();
      let output = '', status = 0;
      registerDeviceLane(program.command('browser'), s => { output = s; }, n => { status = n; });
      await program.parseAsync(['browser', 'device-lane', 'daily', ...files, '--day', day], { from: 'user' });
      const result = JSON.parse(output);
      assert.equal(status, result.ok ? 0 : 1);
      assert.ok(!output.includes('private-marker'));
      return result;
    }
    function seed(day: string) {
      rows.length = 0;
      for (const scene of ['A', 'B', 'C', 'D']) for (const platform of ['darwin', 'win32']) {
        rows.push({ scene, platform, at: Date.parse(day + 'T12:00:00Z'), device: 'a'.repeat(64),
          launch: crypto.randomUUID(), version: '1.0.0', packaged: true, signatureVerified: true,
          completed: true, canaries: 0, seconds: 60, taps: 1, handleVerified: true,
          modelCalls: 0, regressionGenerated: true, roundTrip: true, secretFrames: 0,
          previewVerified: true, text: 'private-marker' });
      }
    }
    function save() { writeFileSync(ledger, rows.map(r => JSON.stringify(r)).join('\n')); }
    try {
      const repo = resolve(import.meta.dir, '../../../..');
      const decl = readTriggerDecl('graphs/triggers/browser-device-daily.yaml', repo);
      assert.equal(detectorOwnerRefusal(decl, join(repo, 'graphs/loop-agents')), null);
      const db = openTriggerRegistry(home, repo);
      try { assert.equal(registerTrigger(db, decl, { packageRoot: repo }).row.stage, 'live'); }
      finally { db.close(); }
      const recipes = parse(readFileSync(join(repo, 'graphs/triggers/recipes.yaml'), 'utf8'));
      assert.match(recipes['browser-device-daily'].command, /browser device-lane daily$/);
      assert.equal(decl.cron, '15 0 * * *');
      assert.equal(decl.timeZone, 'UTC');
      seed('2026-01-01'); save();
      const green = await daily('2026-01-01');
      assert.equal(green.ok, true);
      assert.deepEqual(green.matrix.map((r: { scene: string }) => r.scene), ['A', 'B', 'C', 'D']);
      assert.ok(green.matrix.every((r: { failureCell: unknown }) => r.failureCell === null));
      writeFileSync(ledger, 'broken');
      assert.deepEqual(await daily('2026-01-01'), green); // persisted dedup across fresh command instances
      seed('2026-01-02');
      rows[0]!.canaries = 1;
      rows[3]!.modelCalls = 1;
      rows[4]!.secretFrames = 1;
      rows[7]!.previewVerified = false;
      save();
      const red = await daily('2026-01-02');
      assert.equal(red.ok, false);
      assert.equal(red.matrix.length, 4);
      assert.ok(red.matrix.every((r: { failureCell: { status: string } }) => r.failureCell.status === 'open'));
      assert.equal(new Set(red.matrix.map((r: { failureCell: { id: string } }) => r.failureCell.id)).size, 4);
      assert.deepEqual(JSON.parse(readFileSync(join(home, 'browser-device-lane', '2026-01-02.json'), 'utf8')), red);
      const missing = await daily('2026-01-03'); // old passes/failures cannot supply today's evidence
      assert.ok(missing.matrix.every((r: { lanes: { reason: string }[] }) => r.lanes.every(l => l.reason === 'Missing real-device attempt')));
      const invalid = await daily('2026-01-04', [join(home, 'missing')]);
      assert.ok(invalid.matrix.every((r: { ok: boolean }) => !r.ok));
      assert.equal((await daily('../escape')).ok, false);
      assert.equal((await daily('2026-02-30')).ok, false);
      return { ok: true };
    } finally {
      previous === undefined ? resetElanousConfigDir() : setElanousConfigDir(previous);
      rmSync(home, { recursive: true, force: true });
    }
  },
}];
