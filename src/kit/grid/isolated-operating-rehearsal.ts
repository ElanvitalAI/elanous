// Rehearse the catalogued trigger transition on a private SQLite snapshot, never on the live registry.
import { Database } from 'bun:sqlite';
import { retireTrigger, reviveTrigger, triggerRegistryPath } from '../../loops/trigger-registry.js';
import { resolveStepUndo, type StepUndoExecutor } from './ops-step.js';

/** Fail closed for actions whose isolation and inverse have not been implemented. */
export function isolatedOperatingUndo(stateRoot: string): StepUndoExecutor {
  return async step => {
    const undo = resolveStepUndo(step);
    const undoParams = undo?.params;
    const id = step.params?.graphId;
    const revive = step.action === 'trigger.revive';
    const retire = step.action === 'trigger.retire';
    if ((!revive && !retire) || typeof id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/u.test(id) ||
        Object.keys(step.params ?? {}).length !== 1 || undo?.action !== (revive ? 'trigger.retire' : 'trigger.revive') ||
        (undo.door !== undefined && undo.door !== step.door) || !undoParams || undoParams.graphId !== id || Object.keys(undoParams).length !== 1) {
      return { ok: false, error: 'no isolated rehearsal for this action and undo' };
    }
    let source: Database | undefined;
    let isolated: Database | undefined;
    try {
      source = new Database(triggerRegistryPath(stateRoot), { readonly: true, create: false });
      const bytes = source.serialize();
      source.close(); source = undefined;
      isolated = Database.deserialize(bytes);
      const row = () => isolated!.query('SELECT graph_id, decl_json, decl_sha, stage, shadow_successes, registered_at FROM graph_trigger_registry WHERE graph_id = ?').get(id);
      const before = row();
      const initial = revive ? 'retired' : 'live';
      const target = revive ? 'live' : 'retired';
      if (!before || (before as { stage: string }).stage !== initial) return { ok: false, error: `trigger is not ${initial} in the rehearsal snapshot` };
      const forward = revive ? reviveTrigger(isolated, id) : retireTrigger(isolated, id);
      if (forward.was !== initial || forward.stage !== target || ('changed' in forward && !forward.changed)) return { ok: false, error: 'rehearsal did not transition the trigger' };
      const undone = revive ? retireTrigger(isolated, id) : reviveTrigger(isolated, id);
      if (undone.was !== target || undone.stage !== initial || ('changed' in undone && !undone.changed) || JSON.stringify(row()) !== JSON.stringify(before)) return { ok: false, error: 'rehearsal did not restore the trigger' };
      return { ok: true };
    } catch (error) {
      return { ok: false, error: `isolated rehearsal failed: ${error instanceof Error ? error.message : String(error)}` };
    } finally {
      source?.close();
      isolated?.close();
    }
  };
}
