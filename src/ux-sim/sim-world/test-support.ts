import type { IncidentClaimStore } from '../../supervision/incident-claim.js';
import type { SimWorldRecorder, SimWorldVerdictRecord } from './types.js';

export type SimWorldTestEvent = {
  readonly name: string;
  readonly data?: Readonly<Record<string, unknown>>;
};

export function createTestRecorder(
  onEvent: (name: string, data?: Readonly<Record<string, unknown>>) => void = () => {},
): SimWorldRecorder {
  const recorder = {
    event(name, data) {
      onEvent(name, data);
    },
    step() {},
    seam() {},
    onNodeEntry() {},
    onProgress() {},
    nodeLifecycle() {},
    wrapSeams<T extends object>(seams: T) {
      return seams;
    },
    wrapClaimStore(store: IncidentClaimStore) {
      return store;
    },
    finalize(_verdict: SimWorldVerdictRecord) {
      return { ok: true, dir: 'test-recorder' };
    },
  } satisfies SimWorldRecorder;
  return recorder;
}
