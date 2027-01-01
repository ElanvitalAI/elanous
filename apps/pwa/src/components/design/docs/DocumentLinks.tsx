'use client';

// «문서 공유»: chosen documents for another device of the same Elanous network, only to look at. The pictures they show go along (design-link.ts).
import { useCallback, useEffect, useState } from 'react';
import { Link2 } from 'lucide-react';
import { withProject } from '@/lib/design/design-project';
import type { DocsClient, DocRow } from '@/lib/design/design-docs-client';
import { useWords } from '@/lib/screen-words';

type OpenLink = { id: string; docPaths?: string[]; expiresAt: string };
type Made = { id: string; url: string };
const LINKS = '/v1/design/links', DAYS = [1, 7, 30] as const; // not-policy: a day, a week, a month
const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1).replace(/\.\w+$/u, '');
/** The folder under docs/, for two documents of one name. */
const folderOf = (path: string): string => path.split('/').slice(1, -1).join('/');

export function DocumentLinks({ client, files }: { readonly client: DocsClient; readonly files: readonly DocRow[] }) {
  const t = useWords();
  const [opened, setOpened] = useState(false), [selected, setSelected] = useState<readonly string[]>([]);
  const [days, setDays] = useState(7), [links, setLinks] = useState<readonly OpenLink[]>([]), [made, setMade] = useState<Made | null>(null); // not-policy: a trip's length, as in design-link.ts
  const [busy, setBusy] = useState(false), [copied, setCopied] = useState(false), [error, setError] = useState('');
  const read = useCallback(async () => {
    const response = await client.fetchResponse(withProject(LINKS));
    if (!response.ok) throw new Error('links unavailable');
    const answer = await response.json() as { ok?: boolean; links?: OpenLink[] };
    if (!answer.ok || !Array.isArray(answer.links)) throw new Error('links unavailable');
    setLinks(answer.links.filter((link) => Array.isArray(link.docPaths)));
  }, [client]);
  useEffect(() => { if (opened) void read().catch(() => setError('The links could not be read.')); }, [opened, read]);
  const post = async (body: object): Promise<{ id?: string; url?: string } | null> => {
    setBusy(true); setError('');
    try {
      const response = await client.fetchResponse(withProject(LINKS), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const answer = await response.json() as { ok?: boolean; id?: string; url?: string; reason?: string };
      if (!response.ok || !answer.ok) { setError(answer.reason === 'no-private-network' ? 'No link was made: this computer is not on a private network.' : 'That did not work. Try again.'); return null; }
      try { await read(); } catch { setError('The links could not be read.'); }
      return answer;
    } catch { setError('That did not work. Try again.'); return null; } finally { setBusy(false); }
  };
  const make = async (): Promise<void> => {
    const answer = await post({ action: 'make', docPaths: selected, days });
    if (answer?.id && answer.url) { setMade({ id: answer.id, url: answer.url }); setCopied(false); }
  };
  const end = async (id: string): Promise<void> => { if (await post({ action: 'end', id }) && made?.id === id) setMade(null); };
  const button = 'h-8 shrink-0 rounded-md border border-border bg-transparent px-2 text-[13px] font-medium hover:bg-muted disabled:opacity-40 max-sm:h-11';
  return <section className="shrink-0 px-2 pb-2 text-[13px]">
    <button type="button" data-el="design.docs.share" aria-expanded={opened} onClick={() => setOpened(!opened)} className="flex h-auto min-h-11 w-full items-center justify-center gap-2 rounded-md border border-border bg-transparent px-2 text-[13px] font-medium hover:bg-muted sm:min-h-8">
      <Link2 aria-hidden className="size-4 shrink-0" />{t('Share documents')}
    </button>
    {opened && <div data-el="design.docs.share.panel" className="mt-2 space-y-2 rounded-md border border-border p-2">
      <p className="text-xs text-muted-foreground">{t('Choose documents. The link only shows them, on a device of the same Elanous network.')}</p>
      <div className="max-h-48 overflow-auto">{files.filter((file) => file.path.startsWith('docs/')).map((file) => <label key={file.path} title={file.path} className="flex min-h-8 items-center gap-2 rounded-md px-1 hover:bg-muted max-sm:min-h-11">
        <input type="checkbox" className="shrink-0" checked={selected.includes(file.path)} onChange={(event) => setSelected((current) => event.target.checked ? [...current, file.path] : current.filter((path) => path !== file.path))} />
        <span className="min-w-0 truncate">{nameOf(file.path)}{folderOf(file.path) && <span className="text-xs text-muted-foreground"> · {folderOf(file.path)}</span>}</span></label>)}</div>
      <div className="flex items-center gap-2">
        <select value={days} aria-label={t('How long')} onChange={(event) => setDays(Number(event.target.value))} className="h-8 min-w-0 flex-1 rounded-md border border-border bg-background px-2 max-sm:h-11">{DAYS.map((n) => <option key={n} value={n}>{t(n === 1 ? 'One day' : '{n} days', { n })}</option>)}</select>
        <button type="button" data-el="design.docs.share.make" disabled={busy || !selected.length} onClick={() => void make()} className={button}>{t('Make a link')}</button>
      </div>
      {made && <div className="flex items-center gap-2">
        <input readOnly aria-label={t('Link')} value={made.url} onFocus={(event) => event.currentTarget.select()} className="h-8 min-w-0 flex-1 truncate rounded-md border border-border bg-background px-2 text-xs max-sm:h-11" />
        <button type="button" data-el="design.docs.share.copy" className={button} onClick={() => { void navigator.clipboard.writeText(made.url).then(() => setCopied(true), () => setError('That did not work. Try again.')); }}>{t(copied ? 'Copied' : 'Copy the link')}</button>
      </div>}
      {links.length > 0 && <ul aria-label={t('Open links')} className="space-y-1">{links.map((link) => <li key={link.id} className="flex items-center gap-2">
        <span className="min-w-0 flex-1 text-xs"><span className="block truncate" title={link.docPaths?.map(nameOf).join(', ')}>{link.docPaths?.map(nameOf).join(', ')}</span>
          <span className="text-muted-foreground">{t('Only looks · until {day}', { day: link.expiresAt.slice(0, 10) })}</span></span>
        <button type="button" data-el="design.docs.share.end" disabled={busy} onClick={() => void end(link.id)} className={button}>{t('End the link')}</button></li>)}</ul>}
      {error && <p role="alert" className="text-xs text-destructive">{t(error)}</p>}
    </div>}
  </section>;
}
