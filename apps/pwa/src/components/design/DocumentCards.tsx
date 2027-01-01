'use client';

/** The documents of the Design home: a picture of each, a search, an order, projects, and a menu. Nothing is deleted: a document is put away and can be taken back. */
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { Cloud, CloudUpload, Laptop, MoreHorizontal, Search } from 'lucide-react';
import { useWords } from '@/lib/screen-words';
import { designBoardHref, designStudioHref, type DesignBoardRow, type DesignDocumentAction } from '@/lib/design/design-boards-client';
import { askWhereTo } from '@/lib/share-into';
import { OwnName } from './PagesPanel';

export interface DocumentCardsProps {
  readonly boards: readonly DesignBoardRow[];
  readonly day: (iso: string) => string;
  readonly busy: boolean;
  readonly onCopyProject?: (id: string) => void;
  readonly onDocument?: (id: string, action: DesignDocumentAction) => void;
}

const PLACE = { here: [Laptop, 'Only on this computer'], cloud: [Cloud, 'In the cloud'], waiting: [CloudUpload, 'Waiting for the cloud'] } as const;

function Place({ of }: { readonly of: keyof typeof PLACE }) {
  const t = useWords(), [Icon, words] = PLACE[of];
  return <span data-el="design.home.place" data-place={of} role="img" aria-label={t(words)} title={t(words)} className="mr-1 inline-flex align-text-bottom"><Icon className="h-3 w-3" aria-hidden /></span>;
}

const MENU = 'block w-full rounded px-2 py-1.5 text-left text-sm hover:bg-accent disabled:opacity-40';

export function DocumentCards({ boards, day, busy, onCopyProject, onDocument }: DocumentCardsProps) {
  const t = useWords();
  const [find, setFind] = useState(''), [order, setOrder] = useState<'time' | 'name'>('time'), [project, setProject] = useState(''), [away, setAway] = useState(false);
  const [moving, setMoving] = useState<string | null>(null), [goal, setGoal] = useState('');
  const [naming, setNaming] = useState<{ id: string; n: number }>({ id: '', n: 0 });
  const projects = useMemo(() => [...new Set(boards.flatMap((b) => (b.project ? [b.project] : [])))].sort((a, b) => a.localeCompare(b)), [boards]);
  const put = boards.filter((b) => b.archivedAt).length, showAway = away && put > 0, only = projects.includes(project) ? project : '';
  const shown = boards.filter((b) => Boolean(b.archivedAt) === showAway && (!only || b.project === only) && b.title.toLowerCase().includes(find.trim().toLowerCase()));
  if (order === 'name') shown.sort((a, b) => a.title.localeCompare(b.title));
  const act = (id: string, action: DesignDocumentAction) => (event: { currentTarget: HTMLElement }): void => { event.currentTarget.closest?.('details')?.removeAttribute('open'); onDocument?.(id, action); };
  const move = (id: string): void => { if (goal.trim()) onDocument?.(id, { action: 'move-project', project: goal.trim() }); setMoving(null); setGoal(''); };
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <label className="flex min-w-48 flex-1 items-center gap-2 rounded-md border border-border px-2 py-1"><Search className="h-4 w-4 shrink-0 text-muted-foreground" />
          <input data-el="design.home.find" value={find} onChange={(event) => setFind(event.target.value)} placeholder={t('Find a document')} aria-label={t('Find a document')} className="min-w-0 flex-1 bg-transparent outline-none" /></label>
        {projects.length > 0 && <select data-el="design.home.project" aria-label={t('Project')} value={only} onChange={(event) => setProject(event.target.value)} className="rounded-md border border-border bg-background px-2 py-1">
          <option value="">{t('All projects')}</option>{projects.map((p) => <option key={p} value={p}>{p}</option>)}</select>}
        <select data-el="design.home.order" aria-label={t('Order of the documents')} value={order} onChange={(event) => setOrder(event.target.value as 'time' | 'name')} className="rounded-md border border-border bg-background px-2 py-1">
          <option value="time">{t('Last changed')}</option><option value="name">{t('By name')}</option></select>
        {put > 0 && <button type="button" data-el="design.home.away" aria-pressed={showAway} onClick={() => setAway(!showAway)} className="rounded-md border border-border px-2 py-1 aria-pressed:bg-accent">{t('Put away ({n})', { n: put })}</button>}
      </div>
      {shown.length === 0 && <p className="text-sm text-muted-foreground">{t('No document by that name.')}</p>}
      <ul className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {shown.map((b) => (
          <li key={b.id} data-el="design.home.document" data-board-id={b.id} className="relative rounded-xl border border-border p-2 hover:bg-muted/50">
            <Link href={designStudioHref(b.id) as never} data-el={`design.home.recent.${b.id}`} aria-label={b.title} className="block">
              <span className="flex h-28 items-center justify-center overflow-hidden rounded-lg bg-muted p-2" aria-hidden>
                {b.previewSvg && <img alt="" src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(b.previewSvg)}`} className="max-h-full max-w-full rounded-sm object-contain shadow-sm" />}
              </span>
            </Link>
            <div className="mt-2 flex items-start gap-1">
              <div className="min-w-0 flex-1 text-sm font-medium"><OwnName name={b.title} ask={naming.id === b.id ? naming.n : 0} label={t('Rename')} resting={<Link href={designStudioHref(b.id) as never} data-el={`design.home.name.${b.id}`} className="block truncate hover:underline">{b.title}</Link>}
                onKeep={(name) => onDocument?.(b.id, { action: 'rename', name })} />
                <span className="block truncate text-xs font-normal text-muted-foreground">{b.cloud && <Place of={b.cloud} />}{b.reference && <span data-el="design.home.is-reference">{t('Example')} · </span>}{b.project ? `${b.project} · ` : ''}{t('{n} screens', { n: b.frameCount })} · {day(b.updatedAt)}</span></div>
              <details className="relative shrink-0">
                <summary data-el={`design.home.menu.${b.id}`} aria-label={t('More')} title={t('More')} className="cursor-pointer list-none rounded p-1 hover:bg-accent"><MoreHorizontal className="h-4 w-4" /></summary>
                <div className="absolute right-0 z-20 mt-1 w-52 rounded-lg border border-border bg-background p-1 shadow-lg">
                  <button type="button" data-el={`design.home.rename.${b.id}`} disabled={busy || !onDocument} onClick={(event) => { event.currentTarget.closest?.('details')?.removeAttribute('open'); setNaming((was) => ({ id: b.id, n: was.n + 1 })); }} className={MENU}>{t('Change the name')}</button>
                  <button type="button" data-el={`design.home.share.${b.id}`} onClick={(event) => { event.currentTarget.closest?.('details')?.removeAttribute('open'); askWhereTo({ items: [{ kind: 'design', title: b.title, href: designStudioHref(b.id), ...(b.previewSvg ? { svg: b.previewSvg } : {}) }] }); }} className={MENU}>{t('Send to a chat or a room…')}</button>
                  <button type="button" data-el={`design.home.duplicate.${b.id}`} disabled={busy || !onDocument} onClick={act(b.id, { action: 'copy-board', name: t('{name} copy', { name: b.title }) })} className={MENU}>{t('Duplicate')}</button>
                  <button type="button" data-el={`design.home.move.${b.id}`} disabled={busy || !onDocument} onClick={(event) => { event.currentTarget.closest?.('details')?.removeAttribute('open'); setMoving(b.id); setGoal(b.project ?? ''); }} className={MENU}>{t('Move to a project')}</button>
                  {b.reference !== undefined && <button type="button" data-el={`design.home.reference.${b.id}`} disabled={busy || !onDocument} onClick={act(b.id, { action: b.reference ? 'revoke-reference' : 'approve-reference' })} className={MENU}>{t(b.reference ? 'Stop using as an example' : 'Use as an example')}</button>}
                  {b.archivedAt ? <button type="button" data-el={`design.home.take-back.${b.id}`} disabled={busy || !onDocument} onClick={act(b.id, { action: 'take-back' })} className={MENU}>{t('Take back')}</button>
                    : <button type="button" data-el={`design.home.put-away.${b.id}`} disabled={busy || !onDocument} onClick={act(b.id, { action: 'put-away' })} className={MENU}>{t('Put away')}</button>}
                  <Link href={`${designBoardHref(b.id)}#palette` as never} data-el={`design.home.palette.${b.id}`} className={MENU}>{t('Theme and palette')}</Link>
                  <button type="button" data-el={`design.home.copy.${b.id}`} disabled={busy || !onCopyProject} onClick={() => onCopyProject?.(b.id)} className={MENU}>{t('Copy the whole folder')}</button>
                </div>
              </details>
            </div>
            {moving === b.id && <form onSubmit={(event) => { event.preventDefault(); move(b.id); }} className="mt-2 flex gap-1">
              <input autoFocus data-el="design.home.move-to" list="design-projects" value={goal} onChange={(event) => setGoal(event.target.value)} onKeyDown={(event) => { if (event.key === 'Escape') setMoving(null); }} placeholder={t('Name of the project')} aria-label={t('Name of the project')} className="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1 text-sm" />
              <button type="submit" className="rounded-md border border-border px-2 py-1 text-sm">{t('Move')}</button></form>}
          </li>
        ))}
      </ul>
      <datalist id="design-projects">{projects.map((p) => <option key={p} value={p} />)}</datalist>
    </div>
  );
}
