import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runRepairDiffNamingRegression } from './goal-fu-recovery-848375cf862547e30756-1920-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HOOK = join(import.meta.dir, '..', '..', '..', 'worker', 'pre-push-hook.ts');
const EVIDENCE_FILTER = '!evidence.has(path)';
const RECORDED_TARGET = '353fab728f9de568f852f3499dec050df2028e88';
const RECORDED_HEAD = '9f7a0e4af6c46f6baeee388c81f977ee007fe620';
const RECORDED_REFUSAL = 'files 7/60, outside target 5/3';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-FU-RECOVERY-848375CF862547E30756-1920',
  title: 'The repair diff allowance keeps the recorded recovery case green',
  async run(ctx) {
    const brokenRoot = mkdtempSync(join(tmpdir(), 'promise-kept-fu-recovery-1920-'));
    try {
      const shipped = await runRepairDiffNamingRegression(ctx);
      if (!shipped.ok) return simWorldFailure(shipped.diff ?? 'shipped hook rejected the recorded repair', 'shipped hook did not keep the recovery promise');

      const source = readFileSync(HOOK, 'utf8');
      if (!source.includes(EVIDENCE_FILTER)) return simWorldFailure('the shipped hook evidence filter is missing', 'cannot make the one-line negative control');
      const brokenHook = join(brokenRoot, 'pre-push-hook.ts');
      writeFileSync(brokenHook, source.replace(EVIDENCE_FILTER, 'true'));
      const unrepaired = await runRepairDiffNamingRegression(ctx, brokenHook);
      if (unrepaired.ok || !unrepaired.diff?.includes(RECORDED_REFUSAL)) {
        return simWorldFailure(unrepaired.ok ? 'broken hook unexpectedly stayed green' : unrepaired.diff ?? 'broken hook gave no refusal', 'the negative control did not restore the recorded refusal');
      }

      ctx.recorder.event('promise-kept-fu-recovery-848375CF862547E30756-1920', {
        seed: ctx.seed,
        recordedTarget: RECORDED_TARGET,
        recordedHead: RECORDED_HEAD,
        shipped: 'green',
        withoutRepair: RECORDED_REFUSAL,
        restored: 'green',
      });
      return { ok: true };
    } finally {
      rmSync(brokenRoot, { recursive: true, force: true });
    }
  },
}];
