'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useOptionalDaemon } from '@/components/providers/DaemonProvider';
import { withProject } from '@/lib/design/design-project';
import { useWords } from '@/lib/screen-words';
import { ProjectDocsCards as Cards } from '../ProjectDocs';
import type { ProjectDocsRow } from '@/lib/design/project-docs';
export { ProjectDocsLink, useProjectDocs } from '../ProjectDocs';

type FileRow = { path: string; changedAt: string };
const NEWEST = 3; // not-policy: the door shows a short preview, not the full list

function DocsDoor() {
  const daemon = useOptionalDaemon();
  const client = daemon?.client;
  const baseUrl = daemon?.config?.baseUrl;
  const token = daemon?.config?.token;
  const t = useWords();
  const [result, setResult] = useState<{ files: FileRow[]; more: boolean } | null>(null);
  useEffect(() => {
    if (!client) return;
    let live = true;
    setResult(null);
    void client.fetchResponse(withProject('/v1/design/docs')).then(async (response) => {
      if (!response.ok) throw new Error('documents unavailable');
      const data = await response.json() as { ok?: boolean; folder?: string | null; files?: FileRow[]; more?: boolean };
      if (!data.ok || !data.folder || !Array.isArray(data.files)) throw new Error('documents unavailable');
      if (live) setResult({ files: data.files, more: data.more === true });
    }).catch(() => { if (live) setResult(null); });
    return () => { live = false; };
  }, [client, baseUrl, token]);
  if (!result) return null;
  const names = [...result.files].sort((a, b) => b.changedAt.localeCompare(a.changedAt) || a.path.localeCompare(b.path)).slice(0, NEWEST);
  return <Link data-el="design.home.docs-door" href={withProject('/design/docs') as never} className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-border bg-card px-3 py-2 text-sm hover:border-foreground/30">
    <span className="font-semibold">{result.files.length ? t('Documents: {n}', { n: `${result.files.length}${result.more ? '+' : ''}` }) : t('Make the first document')}</span>
    {names.length > 0 && <span className="min-w-0 truncate text-muted-foreground">{names.map((file) => file.path.split('/').pop()).join(' · ')}</span>}
  </Link>;
}

/** Keep the home insertion to its existing project-cards import. */
export function ProjectDocsCards(props: { readonly rows: readonly ProjectDocsRow[]; readonly day: (iso: string) => string }) {
  return <><DocsDoor /><Cards {...props} /></>;
}
