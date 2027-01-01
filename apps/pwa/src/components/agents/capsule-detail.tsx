'use client';
import { useEffect, useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { Button } from '@/components/ui/button';
import { useWords } from '@/lib/screen-words';
import { DESKTOP_CAPSULE_DETAIL_PATH } from '../../../../../src/nexus/api/rest-route-paths';
import type { CapsuleDetail } from '../../../../../src/nexus/api/desktop-capsule-detail-contract';
import { capsuleDetailMessages } from '../../../../../src/expression/i18n/capsule-detail';
const text = capsuleDetailMessages.en;

export function CapsuleDetailPanel({ workerId, onClose, onWatch }: {
  workerId: string; onClose: () => void; onWatch: () => void;
}): React.ReactElement {
  const t = useWords();
  const { client, config } = useDaemon();
  const [body, setBody] = useState<CapsuleDetail | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    setBody(null); setError(false);
    void client.fetchJson<CapsuleDetail>(`${DESKTOP_CAPSULE_DETAIL_PATH}?id=${encodeURIComponent(workerId)}`).then(
      value => { if (current) setBody(value); },
      () => { if (current) setError(true); },
    );
    return () => { current = false; };
  }, [client, config.baseUrl, config.token, workerId, attempt]);
  return <section aria-label={t(text.title)} className="min-w-0 space-y-3 rounded-lg border border-border bg-card p-4 text-sm" data-capsule-detail="">
    <div className="flex flex-wrap items-center gap-2"><h2 className="mr-auto font-semibold">{t(text.title)}</h2>
      <Button type="button" variant="outline" onClick={onClose}>{t(text.close)}</Button>
      <Button type="button" variant="outline" onClick={() => setAttempt(n => n + 1)}>{t(text.retry)}</Button>
      {body?.status === 'present' && <Button type="button" variant="outline" onClick={onWatch}>{t(text.watch)}</Button>}
    </div>
    {error ? <p role="alert">{t(text.unavailable)}</p> : !body ? <p role="status">{t(text.loading)}</p> : <>
      {body.status === 'gone' && <p role="status" data-capsule-tombstone="">{t(text.gone)}</p>}
      <dl className="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-1 break-words text-xs"><dt className="text-muted-foreground">{t(text.layer)}</dt><dd data-capsule-layer="">{body.layer ?? t(text.unknown)}</dd>
        <dt className="text-muted-foreground">{t(text.isolation)}</dt><dd>{body.isolation ?? t(text.unknown)}</dd></dl>
      <h3 className="text-xs text-muted-foreground">{t(text.receipts)}</h3>
      {!body.receipts.length && <p>{t(text.empty)}</p>}
      <ul className="space-y-2 text-xs">{body.receipts.map(receipt => <li key={receipt.seq}>
        <time>{receipt.at}</time> · {receipt.kind} · #{receipt.seq}
        <a className="ml-2 underline" href={`#capsule-log-${receipt.seq}`}>{t(text.logs)}</a>
        <pre id={`capsule-log-${receipt.seq}`} className="mt-1 whitespace-pre-wrap break-all rounded-lg bg-muted p-2 font-mono text-[11px]">{receipt.preview}</pre>
      </li>)}</ul>
    </>}
  </section>;
}
