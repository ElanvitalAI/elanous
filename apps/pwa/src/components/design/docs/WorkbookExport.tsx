'use client';

import { useRef, useState } from 'react';
import { exportWorkbook, type DocsClient } from '@/lib/design/design-docs-client';
import { receiverOffers, type ExportReceiver } from '@/lib/design/export-receivers';
import { loadExportReceiver, saveExportReceiver, type ReceiverStorage } from '../../../../../../src/design/docs/out/export-memory';
import { useWords } from '@/lib/screen-words';

function storage(): ReceiverStorage | null {
  try { return typeof window === 'undefined' ? null : window.localStorage; } catch { return null; }
}

export function WorkbookExport({ client, path, dirty }: { readonly client: DocsClient; readonly path: string; readonly dirty: boolean }) {
  const t = useWords();
  const [receiver, setReceiver] = useState<ExportReceiver | null>(() => {
    try { const saved = storage(); return saved ? loadExportReceiver(saved, path) : null; } catch { return null; }
  });
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const [message, setMessage] = useState<string | null>(null);
  const [exported, setExported] = useState<string | null>(null);
  const choose = (value: string) => {
    const offer = receiverOffers.find(one => one.receiver === value);
    if (!offer?.available) return;
    setReceiver(offer.receiver);
    try { const saved = storage(); if (!saved) throw new Error('storage unavailable'); saveExportReceiver(saved, path, offer.receiver); }
    catch { setMessage('The export receiver could not be remembered.'); }
  };
  const run = async () => {
    if (receiver !== 'workbook' || dirty || running.current || client.lookOnly) return;
    running.current = true; setBusy(true); setMessage(null); setExported(null);
    try {
      const result = await exportWorkbook(client, path);
      if (result.ok && typeof result.workbook === 'string' && result.workbook) setExported(result.workbook);
      else setMessage('The workbook could not be exported.');
    } catch { setMessage('The workbook could not be exported.'); }
    finally { running.current = false; setBusy(false); }
  };
  if (client.alone) return null;
  return <>
    <label className="sr-only" htmlFor="design-doc-export-receiver">{t('Export receiver')}</label>
    <select id="design-doc-export-receiver" data-el="design.docs.export-receiver" aria-label={t('Export receiver')} value={receiver ?? ''} onChange={event => choose(event.target.value)} className="h-8 max-w-32 rounded-md border border-border bg-background px-2 text-[13px] max-sm:h-11">
      <option value="">{t('Export receiver')}</option>
      {receiverOffers.map(offer => <option key={offer.receiver} value={offer.receiver} disabled={!offer.available}>{offer.receiver === 'workbook' ? t('Workbook (Excel)') : offer.receiver}{offer.available ? '' : ` (${t('Coming soon')})`}</option>)}
    </select>
    {receiver === 'workbook' && <button type="button" data-el="design.docs.export-workbook" data-says-more className="h-8 rounded-md px-2 text-[13px] text-muted-foreground hover:bg-muted max-sm:h-11" disabled={dirty || busy || client.lookOnly} onClick={() => void run()}>{t(busy ? 'Exporting workbook…' : 'Export workbook')}</button>}
    {receiver === 'workbook' && dirty && <span className="text-xs text-muted-foreground">{t('Save before exporting the workbook.')}</span>}
    {message && <span role="alert" className="text-xs">{t(message)}</span>}
    {exported && <span role="status" className="text-xs">{t('Workbook saved at {path}', { path: exported })}</span>}
  </>;
}
