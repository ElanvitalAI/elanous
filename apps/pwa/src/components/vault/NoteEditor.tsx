'use client';

// ── Obsidian 노트 에디터 (OP2 · 2026-07-09) ───────────────────────────────
// The shared Markdown editor (components/markdown) on a note of the vault: saved by itself after a moment, «changed in two places» asks
// which one stays, [[ offers the notes, headings and the notes that link here stand at the side.
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { HeadingList } from '@/components/markdown/HeadingList';
import type { MarkdownEditorHandle } from '@/components/markdown/MarkdownEditor';
import type { Heading } from '@/components/markdown/markdown-rules';
import { useMarkdownFile } from '@/components/markdown/use-markdown-file';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { Button } from '@/components/ui/button';
import { useAskAi } from '@/lib/use-ask-ai';
import { useWords } from '@/lib/screen-words';
import { useUnsavedEdit } from '@/lib/unsaved-edit';
import { cn } from '@/lib/utils';
import { VaultApi, type Backlink } from '@/lib/vault-api';
import { noteBasename } from '@/lib/vault-helpers';
import { vaultFile, vaultPorts } from '@/lib/vault-markdown';

const MarkdownEditor = lazy(() => import('@/components/markdown/MarkdownEditor'));
const AUTOSAVE_MS = 2500;

export function NoteEditor({ path, at, onClose, onOpen }: { path: string; at?: string; onClose: () => void; onOpen?: (path: string, ref?: string) => void }) {
  const t = useWords();
  const { client } = useDaemon();
  const api = useMemo(() => new VaultApi(client), [client]);
  const port = useMemo(() => vaultFile(api, path), [api, path]);
  const { opened, save, problem, dirty, store, settled, touched, now, takeOther } = useMarkdownFile(port, { autosave: AUTOSAVE_MS });
  const [plain, setPlain] = useState(false);
  const [side, setSide] = useState(false);
  const [headings, setHeadings] = useState<readonly Heading[]>([]);
  const [refTab, setRefTab] = useState<'backlinks' | 'outline'>('outline');
  const [backlinks, setBacklinks] = useState<Backlink[]>([]);
  const [missing, setMissing] = useState<string | null>(null);
  const ask = useAskAi();
  const editor = useRef<MarkdownEditorHandle | null>(null);
  const place = useRef(at);

  // 현재 노트의 backlinks 로드(basename 기준).
  useEffect(() => {
    let alive = true;
    setMissing(null);
    void api.backlinks(noteBasename(path), 100).then((r) => { if (alive) setBacklinks(r.matches ?? []); }).catch(() => {});
    return () => { alive = false; };
  }, [api, path]);
  useUnsavedEdit(dirty);

  const ports = useMemo(() => vaultPorts(api, path, {
    open: (to, ref) => {
      setMissing(null);
      if (to === path) { if (ref && !editor.current?.goTo(ref)) setMissing(`#${ref}`); }
      else if (onOpen) void settled().then((kept) => { if (kept) onOpen(to, ref); }); // text that could not be kept is not left behind
    },
    missing: setMissing,
  }), [api, path, onOpen, settled]);
  const hold = useCallback((handle: MarkdownEditorHandle | null) => {
    editor.current = handle;
    now.current = handle ? handle.file : null;
    if (handle && place.current) { handle.goTo(place.current); place.current = undefined; }
  }, [now]);

  if (opened.state === 'loading') return <div className="p-6 text-sm text-muted-foreground">{t('Loading…')}</div>;
  const unread = opened.state !== 'ready';
  const tab = (on: boolean) => ['h-8 rounded-lg px-2 text-xs max-sm:h-12', on ? 'bg-muted font-medium' : 'text-muted-foreground hover:bg-muted'].join(' ');

  return (
    <div className="mx-auto flex h-[calc(100vh-3rem)] flex-col px-3 py-3" onKeyDown={(event) => { if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') { event.preventDefault(); void store(); } }}>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <Button size="sm" variant="ghost" onClick={() => { if (dirty && save !== 'error') void settled().then((kept) => { if (kept) onClose(); }); else onClose(); }}>{t('Back to the list')}</Button>
        <span className="min-w-0 truncate text-sm font-medium">{path}</span>
        <span className={cn('ml-2 text-xs', save === 'conflict' || save === 'error' ? 'text-destructive' : 'text-muted-foreground')}>
          {{ clean: t('Saved'), dirty: t('Not saved yet'), saving: t('Saving…'), saved: t('Saved'), conflict: t('Changed in two places'), error: t('Not saved') }[save]}
        </span>
        {!unread && <div className="ml-auto flex items-center gap-1">
          <button type="button" aria-pressed={!plain} onClick={() => setPlain(false)} className={tab(!plain)}>{t('Edit')}</button>
          <button type="button" aria-pressed={plain} onClick={() => setPlain(true)} className={tab(plain)}>{t('Plain text')}</button>
          <button type="button" onClick={() => editor.current?.find()} className={tab(false)}>{t('Find')}</button>
          <button type="button" aria-expanded={side} onClick={() => setSide((was) => !was)} className={`${tab(side)} lg:hidden`}>{t('Headings')}</button>
          <Button size="sm" variant="outline" onClick={() => void store()}>{t('Save')}</Button>
        </div>}
      </div>

      {save === 'conflict' && (
        <div className="mb-2 flex flex-wrap items-center gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs">
          <span>{t('This note was changed outside this window. Keep mine replaces what was written there.')}</span>
          <Button size="sm" variant="outline" onClick={() => void store(true)}>{t('Keep mine')}</Button>
          <Button size="sm" variant="ghost" onClick={takeOther}>{t('Take the other one')}</Button>
        </div>
      )}
      {problem && <div className="mb-2 text-xs text-destructive" role="alert">{t(problem)}</div>}
      {unread && <div className="mb-2 text-xs text-destructive" role="alert">{t('The note could not be read. Go back to the list and open it again.')}</div>}
      {missing && <p role="status" className="mb-2 text-xs text-muted-foreground">{t('No note is named «{name}».', { name: missing })}</p>}
      {!unread && opened.cut && <p role="status" className="mb-2 text-xs text-muted-foreground">{t('This note is too long to change here. Only its first part is shown.')}</p>}

      {!unread && <div className="relative flex min-h-0 flex-1 gap-3">
        <div className="min-h-0 min-w-0 flex-1 overflow-hidden rounded-lg border border-border bg-card">
          <Suspense fallback={<p className="p-4 text-sm text-muted-foreground">{t('Loading…')}</p>}>
            <MarkdownEditor key={opened.round} ref={hold} raw={opened.text} label={path} plain={plain} readOnly={opened.cut} ports={ports} ask={ask} onChange={touched} onHeadings={setHeadings} />
          </Suspense>
        </div>
        {/* 참조 사이드바 — Outline / Backlinks */}
        <div className={`${side ? 'absolute inset-y-0 right-0 z-10 flex w-72 max-w-full' : 'hidden'} shrink-0 flex-col rounded-lg border border-border bg-card lg:static lg:flex lg:w-56`}>
          <div className="flex border-b border-border text-xs">
            {(['outline', 'backlinks'] as const).map((name) => (
              <button key={name} type="button" onClick={() => setRefTab(name)} className={['h-8 flex-1 px-2 max-sm:h-12', refTab === name ? 'border-b-2 border-primary text-foreground' : 'text-muted-foreground'].join(' ')}>
                {name === 'outline' ? t('Headings') : `${t('Linked from')} ${backlinks.length ? `(${backlinks.length})` : ''}`}
              </button>
            ))}
          </div>
          <div className="flex-1 overflow-auto p-1 text-xs">
            {refTab === 'outline' ? <HeadingList headings={headings} none={t('No headings in this note.')} onPick={(line) => { editor.current?.goToLine(line); setSide(false); }} />
              : backlinks.length === 0 ? <p className="p-2 text-muted-foreground">{t('No other note links here.')}</p>
                : backlinks.map((b, i) => (
                  <button key={i} type="button" disabled={!onOpen} onClick={() => ports.onLink?.(`/${b.path.split('/').map(encodeURIComponent).join('/')}`)} className="block h-7 w-full truncate rounded-md px-2 text-left hover:bg-muted max-sm:h-12" title={b.snippet}>
                    {b.path.split('/').pop()}{b.headingAnchor ? ` #${b.headingAnchor}` : ''}
                  </button>
                ))}
          </div>
        </div>
      </div>}
    </div>
  );
}
