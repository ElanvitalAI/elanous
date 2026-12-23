import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRun, loadRun, readLedger, runDir, saveRun, tickRelease, type ExecDeps } from '../../../release-loop/release-graph-exec.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RELEASE-RECEIPT-HASH-MATCH', title: 'Windows receipt matches the signed installer',
  async run(ctx) {
    const version = '0.4.24', commit = 'a'.repeat(40);
    const now = new Date('2026-12-20T22:00:00Z');
    const clock = { rehearsalAt: '2026-12-20T10:00:00Z', cutAt: '2026-12-20T12:00:00Z', publishAt: '2026-12-20T20:00:00Z' };
    for (const scenario of ['mismatch', 'missing-folder', 'valid'] as const) {
      const root = join(ctx.universeRoot, scenario), assets = join(root, 'assets');
      const planOptions = { railHqHost: null, pregateHosts: [], instanceRoot: root };
      const state = createRun(root, { version, quick: true, clock, prepDir: join(root, 'prep') }, now, planOptions);
      for (const [id, step] of Object.entries(state.steps)) if (!['desktop-win-sign', 'desktop-win-feed-stage', 'desktop-feed-publish'].includes(id)) step.status = 'done';
      saveRun(root, state);
      writeFileSync(join(root, 'cut.sha'), commit);
      if (scenario !== 'missing-folder') { mkdirSync(assets); writeFileSync(join(assets, 'installer.exe'), 'abc'); }
      const starts: string[] = [];
      const deps: ExecDeps = { now: () => now, stateRoot: root, planOptions, mode: () => 'live', detect: async () => null,
        start: (step, _cmd, log, rc) => { starts.push(step.id); writeFileSync(log, 'ok'); writeFileSync(rc, '0'); return 1; },
        alive: () => false, post: () => 'card',
        probes: { now: () => now, watch: async () => null, mtimeMs: () => null, readJson: () => ({}), readLines: () => [], cells: async () => [], idleSeats: async () => [], landedCount: async () => 0, handsUpCount: async () => 0, publishedVersions: async () => [], installedVersion: async () => null } };
      await tickRelease(version, deps);
      const logs = join(runDir(root, version), 'logs');
      writeFileSync(join(logs, 'desktop-win-sign.receipt.json'), JSON.stringify({ version, commit, signed: true, windowsSigned: 'signed', signature: 'valid', timestamped: true, assetsDir: assets, installer: 'installer.exe', sha256: scenario === 'mismatch' ? 'b'.repeat(64) : 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' }));
      await tickRelease(version, deps);
      const updated = loadRun(root, version)!;
      const rows = readLedger(root, version);
      ctx.recorder.event('receipt-verdict', { scenario, status: updated.steps['desktop-win-sign']?.status });
      if (scenario === 'valid') {
        assert.equal(updated.steps['desktop-win-sign']?.status, 'done');
        assert.ok(starts.includes('desktop-win-feed-stage'));
      } else {
        assert.equal(updated.steps['desktop-win-sign']?.status, 'failed');
        assert.ok(!starts.includes('desktop-win-feed-stage') && !starts.includes('desktop-feed-publish'));
        assert.ok(rows.some(row => row.kind === 'step-failed' && row.step === 'desktop-win-sign' && String(row.cause).includes(scenario === 'mismatch' ? 'hash mismatch' : 'assets folder')));
      }
    }
    return { ok: true };
  },
}];
