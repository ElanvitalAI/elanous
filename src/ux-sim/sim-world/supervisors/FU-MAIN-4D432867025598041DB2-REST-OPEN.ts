import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { prodInstanceRoot } from '../../../instance/resolve.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-4D432867025598041DB2-REST-OPEN',
  title: 'Windows resident dispatch never touches the isolated operating ledger',
  async run(ctx) {
    const root = mkdtempSync(join(isInsideOpsRoot(tmpdir()) ? join(sep, 'tmp') : tmpdir(), 'win-ledger-scene-'));
    try {
      const home = join(root, 'home');
      mkdirSync(home);
      const operating = resourceLedgerPath(prodInstanceRoot(home));
      const sentinel = '{"sentinel":"do not modify"}\n';
      for (const [i, value] of ['absent', sentinel].entries()) {
        if (i === 0) assert.equal(existsSync(operating), false);
        else { mkdirSync(dirname(operating), { recursive: true }); writeFileSync(operating, sentinel); }
        const child = spawnSync(process.execPath, ['src/ux-sim/sim-world/supervisors/fu-main-4d432867-ledger-probe.ts', operating, join(root, `explicit-${i}.jsonl`), value], {
          cwd: process.cwd(), env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home, TMPDIR: root } as unknown as typeof process.env, encoding: 'utf8', timeout: 30_000,
        });
        assert.equal(child.status, 0, `ledger probe failed: ${child.error?.message ?? ''}\n${child.stderr}`);
      }
      ctx.recorder.event('ledger-isolation', { phases: ['absent', 'existing'], desktopScenes: 'passed' });
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
