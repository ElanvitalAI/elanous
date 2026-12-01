import type { NodeOutput } from './types.js';

/** Normalize synchronous or asynchronous node exceptions into workflow failures. */
export async function normalizeNodeException(run: () => Promise<NodeOutput>): Promise<NodeOutput> {
  const started = Date.now();
  try { return await run(); } catch (err) {
    return { ok: false, output: '', error: err instanceof Error ? err.message : String(err), durationMs: Date.now() - started };
  }
}
