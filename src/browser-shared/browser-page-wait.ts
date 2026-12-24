import policy from '../../graphs/policies/desktop-browser-policy.js';
import { BrowserActionError } from './browser-agent-actions.js';
export interface PageWaitPolicy { maxMs: number; defaultMs: number; pollMs: number; stableMs: number; leaseMs: number; maxActive: number }
export interface PageWaitProgress { reason: string; startedAt: number; deadline: number; elapsedMs: number; percent?: number; endedReason?: string; reasonTemplate?: string; reasonTarget?: string }
export function pageWaitPolicy(): PageWaitPolicy {
  const raw = (policy as unknown as { page_wait: Record<string, number> }).page_wait;
  const read = (key: string) => { const value = raw?.[key]; if (!Number.isFinite(value) || value <= 0) throw new Error(`desktop-browser policy: page_wait.${key} missing`); return value; };
  return { maxMs: read('max_ms'), defaultMs: read('default_ms'), pollMs: read('poll_ms'), stableMs: read('stable_ms'), leaseMs: read('lease_ms'), maxActive: read('max_active') };
}
export interface PageWaitOptions {
  signal?: AbortSignal; policy?: PageWaitPolicy; now?: () => number;
  pause?: (ms: number, signal?: AbortSignal) => Promise<void>;
  progress?: (facts: PageWaitProgress) => void;
  check?: () => Promise<void>;
}
export function pageWaitRequest(args: Record<string, unknown>, limits = pageWaitPolicy()) {
  const condition = args.condition ?? 'appears';
  if (!['appears', 'disappears', 'stable'].includes(String(condition))) throw new BrowserActionError('bad-request', 'condition must be appears, disappears or stable');
  if (args.selector !== undefined && (typeof args.selector !== 'string' || !args.selector.trim())) throw new BrowserActionError('bad-request', 'selector must be non-empty');
  if (args.text !== undefined && (typeof args.text !== 'string' || !args.text.trim())) throw new BrowserActionError('bad-request', 'text must be non-empty');
  if (condition !== 'stable' && args.selector === undefined && args.ref === undefined && args.text === undefined) throw new BrowserActionError('bad-request', 'selector or text is required');
  const timeout = args.timeoutMs ?? limits.defaultMs;
  if (typeof timeout !== 'number' || !Number.isFinite(timeout) || timeout < 0 || timeout > limits.maxMs) throw new BrowserActionError('bad-request', `timeoutMs must be between 0 and ${limits.maxMs}`);
  const reason = typeof args.reason === 'string' && args.reason.trim() ? args.reason.trim() : condition === 'stable' ? 'the page to stop changing' : `${String(args.text ?? args.selector ?? args.ref)} ${condition === 'disappears' ? 'to go away' : 'to appear'}`;
  const reasonTemplate = typeof args.reason === 'string' && args.reason.trim() ? undefined : condition === 'stable' ? 'the page to stop changing' : condition === 'disappears' ? '{target} to go away' : '{target} to appear';
  return { condition, timeout, reason: reason.slice(0, 300), reasonTemplate, reasonTarget: String(args.text ?? args.selector ?? '') };
}
// Bounded CDP pace, interruptible without waiting for the next poll. One timer, removed on every end.
export function pausePageWait(ms: number, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const done = () => { signal?.removeEventListener('abort', abort); resolve(); };
    const timer = setTimeout(done, ms); // The page is sampled at the YAML pace, never in a busy loop.
    const abort = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); reject(signal?.reason); };
    signal?.addEventListener('abort', abort, { once: true });
  });
}

/** A stalled renderer must not hold Stop hostage to its pending CDP reply. Late replies are consumed and ignored. */
export function interruptiblePageRead<T>(read: Promise<T>, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted();
  if (!signal) return read;
  return new Promise<T>((resolve, reject) => {
    const abort = () => { signal.removeEventListener('abort', abort); reject(signal.reason); };
    signal.addEventListener('abort', abort, { once: true });
    read.then(value => { signal.removeEventListener('abort', abort); if (!signal.aborted) resolve(value); }, error => {
      signal.removeEventListener('abort', abort); reject(error);
    });
  });
}
