// DESKTOP-WORK-CANVAS · ARTIFACTS-LEDGER — one store ⊕ one ledger per daemon (<instance root>/organs · <instance root>/artifacts).
// DESKTOP-HITL-CARD — the store raises one decision per Elan ask (src/work-canvas/hitl.ts) in the daemon's decision ledger,
// and a light timer (graphs/policies/desktop-hitl-card.yaml sync.every_ms · unref) closes asks answered on another surface.
import { join } from 'node:path';
import { debug } from '../debug/log.js';
import { DecisionLedger } from '../decisions/decision-ledger.js';
import { createArtifactsLedger, type ArtifactsLedger } from './artifacts-ledger.js';
import { artifactSnapshot } from './artifact-snapshot.js';
import { askStamper, hitlPolicy, syncAskAnswers } from './hitl.js';
import { createOrganEventStore, type OrganEventStore } from './organ-event-store.js';
import { workCanvasPolicy, type WorkCanvasPolicy } from './work-policy.js';

export interface WorkCanvasRuntime {
  readonly store: OrganEventStore;
  readonly ledger: ArtifactsLedger;
  readonly policy: WorkCanvasPolicy;
  readonly root: string;
  /** Close asks whose decision was answered elsewhere (also run before a board read). */
  readonly syncAsks: () => void;
  /** DESKTOP-HTML-WIDGET-INLINE-RENDER — an HTML artifact file drawn as PNG (cached per file version · null = cannot draw). */
  readonly snapshot: (file: string) => Promise<string | null>;
}

const runtimes = new Map<string, WorkCanvasRuntime>();
export function workCanvasRuntime(instanceRoot: string, decisions: DecisionLedger = new DecisionLedger()): WorkCanvasRuntime {
  let r = runtimes.get(instanceRoot);
  if (!r) {
    const policy = workCanvasPolicy();
    const ledger = createArtifactsLedger(join(instanceRoot, 'artifacts'), policy);
    const store = createOrganEventStore({ dir: join(instanceRoot, 'organs'), policy, ledger, stampAsk: askStamper({ ledger: decisions }) });
    const syncAsks = (): void => {
      try { syncAskAnswers({ store, ledger: decisions }); } catch (error) {
        debug.log('work.hitl', 'sync-failed', { reason: error instanceof Error ? error.message.slice(0, 120) : 'unknown' }, { level: 'warn' });
      }
    };
    const timer = setInterval(syncAsks, hitlPolicy().sync.everyMs);
    timer.unref?.();
    r = { policy, ledger, store, root: instanceRoot, syncAsks, snapshot: (file) => artifactSnapshot(file, join(instanceRoot, 'artifacts')) };
    runtimes.set(instanceRoot, r);
  }
  return r;
}
