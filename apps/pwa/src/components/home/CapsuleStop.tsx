'use client';
import { useRef, useState } from 'react';
import { messagesEn as text } from '../../../../../src/expression/i18n/messages.en';
import { stopDesktopCapsule, type CapsuleStopStatus } from '@/lib/desktop-capsule-stop';
import type { DaemonClient } from '@/lib/daemon-client';
import { Button } from '@/components/ui/button';
import { COMPUTER_ONLY, isComputerOnly } from '@/lib/computer-only';
import { useWords } from '@/lib/screen-words';

const labels: Record<CapsuleStopStatus, string> = {
  stopped: text.capsuleStopped, finished: text.capsuleFinished, pending: text.capsulePending,
  refused: text.capsuleRefused, failed: text.capsuleFailed,
};
export function CapsuleStop({ id, client, onStopped }: {
  id: string; client: Pick<DaemonClient, 'fetchJson'>; onStopped: () => void;
}) {
  const t = useWords();
  const [status, setStatus] = useState<CapsuleStopStatus>();
  const [onlyThere, setOnlyThere] = useState(false);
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
    } catch (error) { if (isComputerOnly(error)) setOnlyThere(true); else setStatus('failed'); }
    finally { inFlight.current = false; setBusy(false); }
  }
  return <span className="flex items-center gap-2">
    {status && <span role="status">{t(labels[status])}</span>}
    {onlyThere && <span role="status">{t(COMPUTER_ONLY)}</span>}
    <Button type="button" variant="outline" disabled={busy || status === 'stopped' || status === 'finished'}
      onClick={() => void stop()}>{busy ? t(text.capsuleStopping) : t(text.capsuleStop)}</Button>
  </span>;
}
