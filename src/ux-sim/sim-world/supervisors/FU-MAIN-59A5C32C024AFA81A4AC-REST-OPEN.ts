import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const targetTest = 'src/ux-sim/sim-world/fleet/ASK-AGAIN-AFTER-NO-START.sim.test.ts';
const targetRef = 'fleet/ASK-AGAIN-AFTER-NO-START';
const repo = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-59A5C32C024AFA81A4AC-REST-OPEN',
  title: 'fleet/ASK-AGAIN-AFTER-NO-START passes on main and stays registered green',
  async run(ctx) {
    const testRun = spawnSync(process.execPath, ['test', targetTest], {
      cwd: repo,
      encoding: 'utf8',
      timeout: 120_000,
    });
    const output = `${testRun.stdout ?? ''}\n${testRun.stderr ?? ''}`;
    const summary = output.match(/\b(\d+) pass\s+(?:\d+ filtered out\s+)?0 fail\b/);
    const c1TestPassed = !testRun.error && testRun.status === 0 && Boolean(summary) && Number(summary?.[1] ?? 0) >= 1;

    const expectDoc = JSON.parse(
      readFileSync(join(repo, 'src/ux-sim/worlds/expect/fleet/ASK-AGAIN-AFTER-NO-START.json'), 'utf8'),
    ) as { entries?: Record<string, { expect?: string }> };
    const packDoc = readFileSync(join(repo, 'src/ux-sim/worlds/packs/fleet/ASK-AGAIN-AFTER-NO-START.yaml'), 'utf8');
    const e1Pinned = expectDoc.entries?.[targetRef]?.expect === 'green' && packDoc.includes('id: ASK-AGAIN-AFTER-NO-START');

    const simParent = join(ctx.universeRoot, 'simkit-parent');
    mkdirSync(simParent, { recursive: true });
    const { receipt } = await runSimKit({
      ref: targetRef,
      seeds: [1],
      isolate: 'inline',
      parent: simParent,
      isolationDeps: { lockParent: simParent, portFree: async () => true },
      publish: () => null,
      sourceHead: null,
    });
    const u1ShippedEntry = receipt.verdict === 'green' && receipt.totals.pass >= 1 && receipt.totals.failures === 0;

    const checks = { c1TestPassed, e1Pinned, u1ShippedEntry };
    ctx.recorder.event('fu-main-59a5c32c024afa81a4ac-rest-open', {
      ...checks,
      testSummary: summary?.[0] ?? null,
      receiptVerdict: receipt.verdict,
    });
    if (!c1TestPassed || !e1Pinned || !u1ShippedEntry) {
      return simWorldFailure('FU-MAIN-59A5C32C024AFA81A4AC-REST-OPEN check failed', JSON.stringify({ checks, output: output.slice(-2000) }));
    }
    return { ok: true };
  },
}];
