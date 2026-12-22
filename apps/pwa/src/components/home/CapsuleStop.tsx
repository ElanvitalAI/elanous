'use client';
import { useRef, useState } from 'react';
import { messagesEn as text } from '../../../../../src/expression/i18n/messages.en';
import { stopDesktopCapsule, type CapsuleStopStatus } from '@/lib/desktop-capsule-stop';
import type { DaemonClient } from '@/lib/daemon-client';

const labels: Record<CapsuleStopStatus, string> = {
  stopped: text.capsuleStopped, finished: text.capsuleFinished, pending: text.capsulePending,
  refused: text.capsuleRefused, failed: text.capsuleFailed,
};
export function CapsuleStop({ id, client, onStopped }: {
  id: string; client: Pick<DaemonClient, 'fetchJson'>; onStopped: () => void;
}) {
  const [status, setStatus] = useState<CapsuleStopStatus>();
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  async function stop() {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      const next = await stopDesktopCapsule(client, id);
      setStatus(next);
      if (next === 'stopped') onStopped();
    } catch { setStatus('failed'); }
    finally { inFlight.current = false; setBusy(false); }
  }
  return <span className="flex items-center gap-2">
    {status && <span role="status">{labels[status]}</span>}
    <button type="button" disabled={busy || status === 'stopped' || status === 'finished'}
      onClick={() => void stop()}>{busy ? text.capsuleStopping : text.capsuleStop}</button>
  </span>;
}
