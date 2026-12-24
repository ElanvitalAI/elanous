import { isStableVersion } from '../../scripts/release-loop/release-version.js';
import type { InProcessHandler } from './in-process-registry.js';

/** Reached only after npm-publish succeeds. The runner persists the event for routing and replay. */
export const releasePublishedHandler: InProcessHandler = async (ctx) => {
  if (!ctx.emitEvent) return { ok: false, outcome: 'error', error: 'Graph event bus unavailable' };
  const input = ctx.input && typeof ctx.input === 'object' ? ctx.input as Record<string, unknown> : {};
  const version = input.version;
  const npm = ctx.outputs['npm-publish'];
  const envelope = npm && typeof npm === 'object' && !Array.isArray(npm) ? npm as Record<string, unknown> : {};
  const receipt = envelope.result && typeof envelope.result === 'object' && !Array.isArray(envelope.result)
    ? envelope.result as Record<string, unknown> : envelope;
  // `ok` also covers staged-but-not-visible npm releases. Never announce them as published.
  if (receipt.outcome !== 'ok' || !['published', 'already-published'].includes(String(receipt.npm)))
    return { ok: true, outcome: 'ok', result: { announcement: 'not-published' } };
  // Only identity travels in the event. Downstream consumers must read the durable release receipt;
  // the graph event ledger is an operational surface, not a release-notes data store.
  try {
    await ctx.emitEvent('release.published', { releaseRunId: ctx.runId,
      ...(typeof version === 'string' && isStableVersion(version) ? { version } : {}) });
    return { ok: true, outcome: 'ok' };
  } catch (error) {
    return { ok: false, outcome: 'error', error: `Release event failed: ${String(error)}` };
  }
};
