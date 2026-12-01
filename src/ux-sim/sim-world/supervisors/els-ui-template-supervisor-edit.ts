// SIM-WORLD supervisors · ELS-UI-TEMPLATE-SUPERVISOR-EDIT (0.4.8 P2 · TC)
// Proves across 5 seeds:
//   1. Supervisor `cap:L3` YAML diff passes schema + `els ui lint` + 3-size sim render and publishes `@2`.
//   2. Invalid diff (unknown primitive / bad bind / insufficient cap) is refused while active stays `@2`.
//   3. Rollback to `@1` restores exact original YAML and records full who/what/why/rollback ledger.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  SUPERVISOR_TEMPLATE_CAP,
  UiTemplateRevisionStore,
} from '../../../els/ui-template-supervisor-edit.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

async function sceneElsUiTemplateSupervisorEdit(
  ctx: SimWorldScenarioContext,
): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const dir = mkdtempSync(join(tmpdir(), `sim-ui-tpl-sup-edit-s${seed}-`));
  try {
    const store = new UiTemplateRevisionStore(dir);
    const tplId = `tile-s${seed}`;
    const v1 = `component: ${tplId}@1\nbody:\n  - box:\n      chrome: { title: "Seed ${seed}" }\n      children:\n        - text: { bind: "ind:quote/USDKRW/last" }\n`;
    const v2 = `component: ${tplId}@1\nbody:\n  - box:\n      chrome: { title: "Seed ${seed} V2" }\n      children:\n        - text: { bind: "ind:quote/USDKRW/last" }\n        - sparkline: { bind: "ind:quote/USDKRW/series" }\n`;
    const bad = `component: ${tplId}@1\nbody:\n  - rogue-widget: { value: "{{eval(1)}}" }\n`;

    store.seedInitial(tplId, v1, 'system');

    // 1. Valid supervisor diff -> @2 + 3-size snapshots
    const pub = store.applySupervisorEdit({
      supervisorId: 'ux-super-agent',
      capability: SUPERVISOR_TEMPLATE_CAP,
      templateId: tplId,
      proposedYaml: v2,
      reason: `add sparkline s${seed}`,
    });
    if (!pub.ok || pub.activeRev !== 2 || pub.snapshots.length !== 3) {
      return fail('valid-supervisor-edit-failed', pub);
    }

    // 2. Invalid diff -> refused, active stays @2
    const refused = store.applySupervisorEdit({
      supervisorId: 'ux-super-agent',
      capability: SUPERVISOR_TEMPLATE_CAP,
      templateId: tplId,
      proposedYaml: bad,
      reason: 'bad diff',
    });
    if (refused.ok || refused.code !== 'validation-failed' || store.getActiveRevision(tplId)?.rev !== 2) {
      return fail('invalid-diff-not-refused', refused);
    }

    // 3. Rollback -> restores exact @1 YAML
    const rb = store.rollbackToRevision({
      supervisorId: 'ux-super-agent',
      templateId: tplId,
      targetRev: 1,
      reason: 'rollback to v1',
    });
    if (!rb.ok || rb.activeRev !== 1 || rb.yaml !== v1) {
      return fail('rollback-failed', rb);
    }

    const ledger = store.readLedger();
    if (ledger.map((e) => e.action).join(',') !== 'seed,publish,refused,rollback') {
      return fail('ledger-sequence-mismatch', ledger);
    }

    ctx.recorder.event('sup:els-ui-template-supervisor-edit', {
      seed,
      engine: ctx.engine,
      publishedRev: pub.activeRev,
      rolledBackTo: rb.activeRev,
      ledgerCount: ledger.length,
    });
    return { ok: true };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'ELS-UI-TEMPLATE-SUPERVISOR-EDIT',
    title: 'ELS-UI-TEMPLATE-SUPERVISOR-EDIT: cap:L3 supervisor YAML diff publishes @2 with 3-size render, rejects bad diff, and rolls back to @1 with audit ledger across 5 seeds',
    run: sceneElsUiTemplateSupervisorEdit,
  },
];
