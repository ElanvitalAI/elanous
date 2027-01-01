import { parseSseBlock, type DaemonClient } from './daemon-client';
import { subscribeLiveEvents } from './live-events';

/** Listen to local, authenticated account-change signals; the event carries no account data. A change during a break is asked for after it. */
export function subscribeFeatureViewerChanges(client: DaemonClient, onChange: () => void): () => void {
  return subscribeLiveEvents(client, {
    topics: ['config.changed'],
    onBack: onChange,
    onEvent: (block) => {
      const frame = parseSseBlock(block), data = frame?.data as { detail?: { section?: unknown } } | undefined;
      if (frame?.event === 'config.changed' && data?.detail?.section === 'feature-viewer') onChange();
    },
  });
}
