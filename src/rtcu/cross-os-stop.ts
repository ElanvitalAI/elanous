/** Connect the caller's Stop to the ledger that guards every guest and import action. */
export function bindCrossOsStop(signal: AbortSignal | undefined, ledger: { stop(reason?: string): void }): () => void {
  if (!signal) return () => {};
  const stop = () => ledger.stop('person');
  if (signal.aborted) stop();
  else signal.addEventListener('abort', stop, { once: true });
  return () => signal.removeEventListener('abort', stop);
}
