// GOAL-SMALLFIX-1219-46911-PROOF — verifies PR #46911 (DR-LADDER-CONTROL-SYNC) after merging origin/main.
// C1: DR-LADDER-CONTROL-SYNC and GOAL-LAND-REPAIR-46911-PROOF have no conflict markers and remain green.
// E1: The merged head exercises fast handback, main-only cron execution, and land-graph admission gates.
// U1: ops/DR-LADDER-CONTROL-SYNC and supervisors/GOAL-LAND-REPAIR-46911-PROOF expectations remain green on the merged head.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioOutcome } from '../types.js';
const CONFLICT_MARKERS = ['<' + '<<<<<< ', '=' + '======', '>' + '>>>>>> '];
interface SimWorldScenarioModule { readonly simWorldScenarios: readonly SimWorldScenario[] }
async function loadScenarios(relPath: string): Promise<readonly SimWorldScenario[]> {
  const mod = await import(new URL(relPath, import.meta.url).href) as SimWorldScenarioModule;
  return mod.simWorldScenarios;
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SMALLFIX-1219-46911-PROOF',
  title: 'PR #46911 merged head has no conflict markers and passes DR ladder handback, cron, and land admission',
  async run(ctx): Promise<SimWorldScenarioOutcome> {
    const root = join(import.meta.dir, '../../../..');
    const failures: string[] = [];
    const checkedFiles = ['src/hq/dr-ladder.ts', 'src/hq/dr-ladder.cron',
      'src/ux-sim/sim-world/ops/dr-ladder-control-sync.ts', 'src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-46911-PROOF.ts'];
    for (const rel of checkedFiles) {
      const full = join(root, rel);
      if (!existsSync(full)) {
        failures.push(`missing-file:${rel}`);
        continue;
      }
      const text = readFileSync(full, 'utf8');
      if (CONFLICT_MARKERS.some((m) => text.includes(m))) {
        failures.push(`conflict-marker:${rel}`);
      }
    }
    const opsExpect = JSON.parse(
      readFileSync(join(root, 'src/ux-sim/worlds/expect/ops/dr-ladder-control-sync.json'), 'utf8'),
    ) as { entries?: Record<string, { expect?: string }> };
    if (opsExpect.entries?.['ops/DR-LADDER-CONTROL-SYNC']?.expect !== 'green') {
      failures.push('ops-expect-not-green');
    }
    const supExpect = JSON.parse(
      readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/GOAL-LAND-REPAIR-46911-PROOF.json'), 'utf8'),
    ) as { entries?: Record<string, { expect?: string }> };
    if (supExpect.entries?.['supervisors/GOAL-LAND-REPAIR-46911-PROOF']?.expect !== 'green') {
      failures.push('supervisors-expect-not-green');
    }
    const ladderScenarios = await loadScenarios('../ops/dr-ladder-control-sync.js');
    const ladderScene = ladderScenarios.find((s) => s.id === 'DR-LADDER-CONTROL-SYNC');
    if (!ladderScene) failures.push('missing-ladder-scene');
    const repairScenarios = await loadScenarios('./GOAL-LAND-REPAIR-46911-PROOF.js');
    const repairScene = repairScenarios.find((s) => s.id === 'GOAL-LAND-REPAIR-46911-PROOF');
    if (!repairScene) failures.push('missing-repair-scene');
    if (failures.length === 0 && ladderScene && repairScene) {
      const runRoot = mkdtempSync(join(tmpdir(), 'smallfix-46911-'));
      try {
        const subCtx = {
          ...ctx,
          universeRoot: runRoot,
          recorder: ctx.recorder ?? { event: () => {} },
        };
        const ladderOutcome = await ladderScene.run(subCtx);
        if (!ladderOutcome.ok) {
          failures.push(`ladder-scene-failed:${ladderOutcome.reason ?? ladderOutcome.diff ?? 'unknown'}`);
        }
        const repairOutcome = await repairScene.run(subCtx);
        if (!repairOutcome.ok) {
          failures.push(`repair-scene-failed:${repairOutcome.reason ?? repairOutcome.diff ?? 'unknown'}`);
        }
      } finally {
        rmSync(runRoot, { recursive: true, force: true });
      }
    }
    ctx.recorder?.event('smallfix-46911-dr-ladder-proof', {
      ok: failures.length === 0,
      checkedFiles,
      failures,
    });
    if (failures.length > 0) {
      const detail = failures.join(', ');
      return simWorldFailure(detail, detail);
    }
    return { ok: true };
  },
}];
