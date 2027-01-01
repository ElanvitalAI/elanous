import { LogStore } from '../mss/logging/log-store.js';
import { redactSecretText } from '../debug/secret-redaction.js';
import type { probeDesktopSnapshot } from '../../apps/desktop/src/daemon-probe.js';

/** Import each development event once, even across repeated probes and concurrent CLI processes. */
export function recordDesktopProbeLogs(snapshot: Awaited<ReturnType<typeof probeDesktopSnapshot>>): void {
  if (!snapshot.eventIds || !snapshot.console || !snapshot.ipc || !snapshot.main) return;
  const ts = new Date().toISOString();
  const rows = (['console', 'ipc', 'main'] as const).flatMap(kind => snapshot[kind]!.map((message, index) => ({
    rec: { ts, level: 'info' as const, category: `desktop.${kind}`, event: redactSecretText(message) },
    surface: 'desktop', federatedId: `desktop-probe:${snapshot.eventIds![kind][index]}`,
  })));
  if (!rows.length) return;
  const store = new LogStore();
  try { store.insertBatch(rows); } finally { store.close(); }
}
