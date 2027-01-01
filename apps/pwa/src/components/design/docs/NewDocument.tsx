'use client';

import { useState } from 'react';
import { type DocsClient } from '@/lib/design/design-docs-client';
import { withProject } from '@/lib/design/design-project';
import { useKorean, useWords } from '@/lib/screen-words';

const choices = [ ['requirements', 'Requirements document'], ['rfc', 'RFC'], ['ux', 'UX requirements'], ['deployment', 'Deployment structure'], ['drawing', 'Drawing'], ['board', 'Board'], ['sequence', 'Sequence'], ['class', 'Class'], ['state', 'State'], ['er', 'ER'], ['canvas', 'Unfolded map'] ] as const;

export function NewDocument({ client, onOpen }: { readonly client: DocsClient; readonly onOpen: (path: string) => void }) {
  const t = useWords();
  const korean = useKorean();
  const [kind, setKind] = useState<string>('requirements');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  if (client.lookOnly) return null;
  async function create() {
    if (busy) return;
    setBusy(true); setFailed(false);
    try {
      const response = await client.fetchResponse(withProject('/v1/design/docs?action=new'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind, name: name || kind, language: korean ? 'ko' : 'en' }) });
      const result = await response.json() as { ok: boolean; path?: string };
      if (!response.ok || !result.ok || !result.path) throw new Error('create failed');
      onOpen(result.path);
    } catch { setFailed(true); } finally { setBusy(false); }
  }
  return <details className="shrink-0 px-3 pb-2"><summary>{t('New document')}</summary><div>
    <label>{t('New document')} <select value={kind} onChange={(event) => setKind(event.target.value)}>{choices.map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}</select></label>
    <label>{t('Document name')} <input value={name} onChange={(event) => setName(event.target.value)} placeholder={kind} /></label>
    <button type="button" disabled={busy} onClick={() => void create()}>{t('Create document')}</button>
    {failed && <p role="alert">{t('Could not create the document. Check its name and try again.')}</p>}
  </div></details>;
}
