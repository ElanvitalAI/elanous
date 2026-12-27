import { FEATURE_VIEWER_RETRY_MS } from '../../../../src/members/feature-viewer-policy';
import { parseSseBlock, type DaemonClient } from './daemon-client';

/** Listen to local, authenticated account-change signals; the event carries no account data. */
export function subscribeFeatureViewerChanges(client: DaemonClient, onChange: () => void): () => void {
  const abort = new AbortController();
  void (async () => {
    while (!abort.signal.aborted) {
      try {
        const response = await client.fetchResponse('/v1/events?topics=config.changed', {
          headers: { accept: 'text/event-stream' }, signal: abort.signal,
        });
        if (!response.ok || !response.body) throw new Error('event stream unavailable');
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        try {
          for (;;) {
            const { value, done } = await reader.read();
            if (done || abort.signal.aborted) break;
            buffer += decoder.decode(value, { stream: true });
            let end: number;
            while ((end = buffer.indexOf('\n\n')) >= 0) { // 출처: index zero is the first possible SSE boundary.
              const frame = parseSseBlock(buffer.slice(0, end));
              buffer = buffer.slice(end + 2); // 출처: SSE frames end with two newlines.
              const data = frame?.data as { detail?: { section?: unknown } } | undefined;
              if (frame?.event === 'config.changed' && data?.detail?.section === 'feature-viewer') onChange();
            }
          }
        } finally { reader.releaseLock(); }
      } catch { /* The focus and interval paths remain available. */ }
      if (!abort.signal.aborted) await new Promise<void>(resolve => {
        const done = () => { clearTimeout(timer); abort.signal.removeEventListener('abort', done); resolve(); };
        // Pause before opening the ended stream again, so an unreachable service is not asked in a tight loop.
        const timer = setTimeout(done, FEATURE_VIEWER_RETRY_MS);
        abort.signal.addEventListener('abort', done, { once: true });
      });
    }
  })();
  return () => abort.abort();
}
