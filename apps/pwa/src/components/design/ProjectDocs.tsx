'use client';

// DOCS-HOME-CARDS — on the Design home: a card for every project with documents, and the way to «project documents».
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { lastDocsProject, loadProjectDocs, projectDocsHref, type ProjectDocsRow } from '@/lib/design/project-docs';
import { withProject } from '@/lib/design/design-project';
import { useWords } from '@/lib/screen-words';
import type { DaemonClient } from '@/lib/daemon-client';

export function useProjectDocs(client: Pick<DaemonClient, 'fetchResponse'> | null): readonly ProjectDocsRow[] {
  const [rows, setRows] = useState<readonly ProjectDocsRow[]>([]);
  useEffect(() => {
    if (!client) return;
    let live = true;
    void loadProjectDocs(client).then((got) => { if (live) setRows(got); });
    return () => { live = false; };
  }, [client]);
  return rows;
}

const LINK = 'flex min-h-11 shrink-0 items-center border-0 bg-transparent text-sm font-medium underline-offset-4 hover:underline sm:min-h-8';

/** «Project documents»: the project used last, or the only one; with several and none used yet, the list of them. */
export function ProjectDocsLink({ rows }: { readonly rows: readonly ProjectDocsRow[] }) {
  const t = useWords();
  const [last, setLast] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => { setLast(lastDocsProject()); }, [rows]);
  const one = rows.find((row) => row.id === last) ?? (rows.length === 1 ? rows[0] : undefined);
  if (one || rows.length === 0) return (
    <Link href={(one ? projectDocsHref(one.id, one.first) : withProject('/design/docs')) as never} data-el="design.home.docs" className={LINK}>{t('Project documents')}</Link>
  );
  return (
    <div className="relative shrink-0">
      <button type="button" data-el="design.home.docs" aria-expanded={open} onClick={() => setOpen(!open)} className={LINK}>{t('Project documents')}</button>
      {open && <ul data-el="design.home.docs.list" className="absolute right-0 top-full z-20 max-h-72 w-64 max-w-[80vw] overflow-auto rounded-lg border border-border bg-card p-1 shadow-md">
        {rows.map((row) => <li key={row.id}><Link href={projectDocsHref(row.id, row.first) as never} className="flex min-h-11 items-center gap-2 rounded-md px-2 text-sm hover:bg-muted sm:min-h-8">
          <span className="min-w-0 flex-1 truncate">{row.name}</span><span className="shrink-0 text-xs text-muted-foreground">{row.count}{row.more ? '+' : ''}</span></Link></li>)}
      </ul>}
    </div>
  );
}

export function ProjectDocsCards({ rows, day }: { readonly rows: readonly ProjectDocsRow[]; readonly day: (iso: string) => string }) {
  const t = useWords();
  if (!rows.length) return null;
  return (
    <ul data-el="design.home.projects" className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
      {rows.map((row) => <li key={row.id} data-el="design.home.project" data-project={row.id}>
        <Link href={projectDocsHref(row.id, row.first) as never} className="flex h-full flex-col gap-2 rounded-lg border border-border bg-card p-3 hover:border-foreground/30">
          <span aria-hidden className="block h-24 overflow-hidden rounded-md bg-muted px-3 py-2 text-[11px] leading-4 text-muted-foreground">
            {row.preview.map((line, index) => <span key={index} className={`block truncate ${index === 0 ? 'font-semibold text-foreground' : ''}`}>{line}</span>)}
          </span>
          <span className="block truncate text-sm font-semibold">{row.name}</span>
          <span className="block text-xs text-muted-foreground">{t('Documents: {n}', { n: `${row.count}${row.more ? '+' : ''}` })} · {day(row.changedAt)}</span>
        </Link>
      </li>)}
    </ul>
  );
}
