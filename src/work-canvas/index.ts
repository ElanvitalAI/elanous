// DESKTOP-WORK-CANVAS · ARTIFACTS-LEDGER — one store ⊕ one ledger per daemon (<instance root>/organs · <instance root>/artifacts).
import { join } from 'node:path';
import { createArtifactsLedger, type ArtifactsLedger } from './artifacts-ledger.js';
import { createOrganEventStore, type OrganEventStore } from './organ-event-store.js';
import { workCanvasPolicy, type WorkCanvasPolicy } from './work-policy.js';

export interface WorkCanvasRuntime { readonly store: OrganEventStore; readonly ledger: ArtifactsLedger; readonly policy: WorkCanvasPolicy; readonly root: string }

const runtimes = new Map<string, WorkCanvasRuntime>();
export function workCanvasRuntime(instanceRoot: string): WorkCanvasRuntime {
  let r = runtimes.get(instanceRoot);
  if (!r) {
    const policy = workCanvasPolicy();
    const ledger = createArtifactsLedger(join(instanceRoot, 'artifacts'), policy);
    r = { policy, ledger, store: createOrganEventStore({ dir: join(instanceRoot, 'organs'), policy, ledger }), root: instanceRoot };
    runtimes.set(instanceRoot, r);
  }
  return r;
}
