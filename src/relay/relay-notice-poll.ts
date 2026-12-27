// Poll the relay notice only while its page is visible and mounted.
export function startRelayNoticePoll(refresh: () => void, intervalMs: number): () => void {
  const timer = window.setInterval(() => { if (!document.hidden) refresh(); }, intervalMs);
  return () => window.clearInterval(timer);
}
