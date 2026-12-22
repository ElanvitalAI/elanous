'use client';
import { useEffect, useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { DESKTOP_CAPSULE_DETAIL_PATH } from '../../../../../src/nexus/api/rest-route-paths';
import type { CapsuleDetail } from '../../../../../src/nexus/api/desktop-capsule-detail-contract';
import { capsuleDetailMessages } from '../../../../../src/expression/i18n/capsule-detail';
const t = capsuleDetailMessages.en;

export function CapsuleDetailPanel({ workerId, onClose, onWatch }: {
  workerId: string; onClose: () => void; onWatch: () => void;
}): React.ReactElement {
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
  return <section aria-label={t.title} className="min-w-0 rounded border p-3 text-sm" data-capsule-detail="">
    <div className="flex flex-wrap gap-3"><h2 className="font-semibold">{t.title}</h2>
      <button type="button" onClick={onClose}>{t.close}</button>
      <button type="button" onClick={() => setAttempt(n => n + 1)}>{t.retry}</button>
      {body?.status === 'present' && <button type="button" onClick={onWatch}>{t.watch}</button>}
    </div>
    {error ? <p role="alert">{t.unavailable}</p> : !body ? <p role="status">{t.loading}</p> : <>
      {body.status === 'gone' && <p role="status" data-capsule-tombstone="">{t.gone}</p>}
      <dl className="break-words"><dt>{t.layer}</dt><dd data-capsule-layer="">{body.layer ?? t.unknown}</dd>
        <dt>{t.isolation}</dt><dd>{body.isolation ?? t.unknown}</dd></dl>
      <h3>{t.receipts}</h3>
      {!body.receipts.length && <p>{t.empty}</p>}
      <ul>{body.receipts.map(receipt => <li key={receipt.seq}>
        <time>{receipt.at}</time> · {receipt.kind} · #{receipt.seq}
        <a className="ml-2 underline" href={`#capsule-log-${receipt.seq}`}>{t.logs}</a>
        <pre id={`capsule-log-${receipt.seq}`} className="whitespace-pre-wrap break-all">{receipt.preview}</pre>
      </li>)}</ul>
    </>}
  </section>;
}
