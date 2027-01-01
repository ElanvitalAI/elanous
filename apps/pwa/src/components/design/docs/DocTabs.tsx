'use client';

// DESIGN-DOCS-TABS — the documents at the left, the open ones as tabs; on a phone one document with a switcher above it.
// An open viewer stays mounted while another tab is shown, so nothing typed in it is lost by looking elsewhere.
import Link from 'next/link';
import { Component, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, FileText, FolderOpen, X } from 'lucide-react';
import { list, read, setState, type DocKind, type DocList, type DocRow, type DocsClient } from '@/lib/design/design-docs-client';
import { dropDraft, hasDraft } from '@/lib/design/doc-drafts';
import { dropDrawings } from '@/lib/design/doc-drafts-idb';
import { diagnoseDoc, diagnoseViewerCrash, type DocDiagnosis } from '@/lib/design/doc-repair';
import { DocBarPlace } from '@/lib/design/doc-bar';
import { pageProjectId, withProject } from '@/lib/design/design-project';
import { listDesignBoards, type DesignBoardsList } from '@/lib/design/design-boards-client';
import { rememberDocsProject } from '@/lib/design/project-docs';
import { useWords } from '@/lib/screen-words';
import { docKind } from '../../../../../../src/design/docs/doc-kinds';
import { BrokenDoc } from './BrokenDoc';
import BoardDoc from './BoardDoc';
import { UnfoldButton } from './UnfoldButton';
import { NewDocument } from './NewDocument';
import { FileFilter } from './FileFilter';
import { StateChip } from './StateChip';
import { AsBuiltChip } from './AsBuiltChip';
import { AsBuiltDifference } from './AsBuiltDifference';
import { BothVersions } from './BothVersions';
import { SearchAll } from './SearchAll';
import { DocumentLinks } from './DocumentLinks';
import './NewDocument';
import { viewerFor, type DocViewer } from './viewers';
import { useDocVersions } from './useDocVersions';
import { DocSplit } from './DocSplit';
import { FingerMark } from './FingerMark';

interface Tab { readonly path: string; readonly at?: string }

interface BoundaryProps {
  readonly resetKey: string;
  readonly fallback: (error: unknown) => ReactNode;
  readonly children: ReactNode;
}
interface BoundaryState { readonly error: unknown; readonly resetKey: string }

class ViewerBoundary extends Component<BoundaryProps, BoundaryState> {
  override state: BoundaryState = { error: null, resetKey: this.props.resetKey };

  static getDerivedStateFromProps(props: BoundaryProps, state: BoundaryState): BoundaryState | null {
    return props.resetKey !== state.resetKey ? { error: null, resetKey: props.resetKey } : null;
  }

  static getDerivedStateFromError(error: unknown): Partial<BoundaryState> {
    return { error };
  }

  override render(): ReactNode {
    if (this.state.error !== null) return this.props.fallback(this.state.error);
    return this.props.children;
  }
}

type GateState =
  | { readonly at: 'checking' }
  | { readonly at: 'broken'; readonly rawText: string | null; readonly version: string | null; readonly diagnosis: DocDiagnosis }
  | { readonly at: 'ok'; readonly rawText: string | null };

function ViewerGate({ Viewer, client, path, kind, at, onDirty, onOpen, onRepaired, resetKey }: {
  readonly Viewer: DocViewer;
  readonly client: DocsClient;
  readonly path: string;
  readonly kind: DocKind;
  readonly at?: string;
  readonly onDirty: (dirty: boolean) => void;
  readonly onOpen: (path: string, ref?: string) => void;
  readonly onRepaired: () => void;
  readonly resetKey: string;
}) {
  const t = useWords();
  const [gate, setGate] = useState<GateState>(() => (kind === 'pdf' ? { at: 'ok', rawText: null } : { at: 'checking' }));

  useEffect(() => {
    if (kind === 'pdf') { setGate({ at: 'ok', rawText: null }); return; }
    let live = true;
    setGate({ at: 'checking' });
    void read(client, path).then((got) => {
      if (!live) return;
      if (!got.ok) {
        if (got.reason === 'not-a-document') {
          setGate({
            at: 'broken',
            rawText: null,
            version: null,
            diagnosis: { reason: 'This file is not text and cannot be opened here.', line: null, column: null, binary: true, repair: null },
          });
          return;
        }
        setGate({ at: 'ok', rawText: null });
        return;
      }
      const text = got.text ?? null;
      const diagnosis = text !== null ? diagnoseDoc(kind, text) : null;
      if (diagnosis) setGate({ at: 'broken', rawText: text, version: got.version, diagnosis });
      else setGate({ at: 'ok', rawText: text });
    }, () => {
      if (live) setGate({ at: 'ok', rawText: null });
    });
    return () => { live = false; };
  }, [client, kind, path, resetKey]);

  if (gate.at === 'checking') return <p className="p-4 text-sm text-muted-foreground">{t('Opening the file…')}</p>;
  if (gate.at === 'broken') {
    return <BrokenDoc client={client} path={path} kind={kind} rawText={gate.rawText} version={gate.version} diagnosis={gate.diagnosis} onRepaired={onRepaired} />;
  }
  return (
    <ViewerBoundary resetKey={resetKey} fallback={(error) => (
      <BrokenDoc client={client} path={path} kind={kind} rawText={gate.rawText} version={null} diagnosis={diagnoseViewerCrash(kind, gate.rawText, error)} onRepaired={onRepaired} />
    )}>
      <Suspense fallback={<p className="p-4 text-sm text-muted-foreground">{t('Opening the file…')}</p>}>
        <Viewer client={client} path={path} onDirty={onDirty} onOpen={onOpen} {...(at === undefined ? {} : { at })} />
      </Suspense>
    </ViewerBoundary>
  );
}

const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);
const folderOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')));

/** The files of each folder, the newest change first; the folder with the newest change stands first. */
export function byFolder(files: readonly DocRow[]): readonly (readonly [string, readonly DocRow[]])[] {
  const groups = new Map<string, DocRow[]>();
  for (const file of [...files].sort((a, b) => b.changedAt.localeCompare(a.changedAt) || a.path.localeCompare(b.path))) {
    const folder = folderOf(file.path);
    const inside = groups.get(folder);
    if (inside) inside.push(file); else groups.set(folder, [file]);
  }
  return [...groups];
}

function pageAddress(path: string | null): void {
  const here = new URL(window.location.href);
  if (path) here.searchParams.set('path', path); else here.searchParams.delete('path');
  window.history.replaceState(window.history.state, '', here);
}

export function DocTabs({ client, initialPath, renderViewer }: { readonly client: DocsClient; readonly initialPath?: string; readonly renderViewer?: (path: string, open: (path: string) => void) => ReactNode }) {
  const t = useWords();
  const customViewer = useRef(renderViewer); customViewer.current = renderViewer;
  const visiting = client.visiting === true;
  const address = useCallback((path: string | null): void => { if (!visiting && !customViewer.current) pageAddress(path); }, [visiting]);
  const [rows, setRows] = useState<DocList | null>(null);
  const [boards, setBoards] = useState<DesignBoardsList | null>(null);
  const [allRows, setAllRows] = useState<DocList | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const [find, setFind] = useState('');
  const [tabs, setTabs] = useState<readonly Tab[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [right, setRight] = useState<readonly string[]>([]);
  const [rightActive, setRightActive] = useState<string | null>(null);
  const rightRef = useRef(right); rightRef.current = right;
  const [ratio, setRatio] = useState(50); // not-policy: initial equal columns
  const [difference, setDifference] = useState<string | null>(null);
  const [filesOnPhone, setFilesOnPhone] = useState(false);
  const [phoneSelection, setPhoneSelection] = useState<string | null>(null);
  const [dirty, setDirty] = useState<ReadonlySet<string>>(new Set());
  const [closing, setClosing] = useState<string | null>(null);
  const [bar, setBar] = useState<HTMLDivElement | null>(null);
  const [rightBar, setRightBar] = useState<HTMLDivElement | null>(null);
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  // An open document that was written from outside its viewer is opened again.
  const [again, setAgain] = useState<Readonly<Record<string, number>>>({});

  useEffect(() => {
    const refresh = () => setRound((n) => n + 1);
    window.addEventListener('design-docs-state-changed', refresh);
    return () => window.removeEventListener('design-docs-state-changed', refresh);
  }, []);

  // «Project documents» on the Design home goes back to the project looked at last.
  useEffect(() => { const project = pageProjectId(); if (!visiting && project && rows?.files.length) rememberDocsProject(project); }, [rows, visiting]);

  useEffect(() => {
    let live = true;
    setFailed(null);
    void Promise.all([list(client, find), ...(find.trim() ? [list(client)] : [])]).then(([next, all]) => {
      if (live && next) { setRows(next); setAllRows(all ?? next); }
    }, (error: unknown) => { if (live) setFailed(String(error)); });
    return () => { live = false; };
  }, [client, round, find]);

  useEffect(() => {
    let live = true;
    void listDesignBoards(client).then((next) => { if (live) setBoards(next); });
    return () => { live = false; };
  }, [client, round]);

  const open = useCallback((path: string, at?: string): void => {
    if (!docKind(path) && !(path.startsWith('board:') && path.length > 'board:'.length)) return;
    setPhoneSelection(path);
    if (rightRef.current.includes(path)) { setRightActive(path); setFilesOnPhone(false); setClosing(null); return; }
    setTabs((now) => now.some((tab) => tab.path === path)
      ? now.map((tab) => tab.path === path && at !== undefined ? { path, at } : tab)
      : [...now, { path, ...(at === undefined ? {} : { at }) }]);
    setActive(path); setFilesOnPhone(false); setClosing(null);
    address(path);
  }, [address]);

  useEffect(() => {
    const asked = initialPath ?? (visiting ? null : new URLSearchParams(window.location.search).get('path'));
    if (asked) open(asked);
  }, [open, initialPath, visiting]);

  const beside = (path: string): void => {
    if (tabs.length < 2 || !tabs.some((tab) => tab.path !== path && !right.includes(tab.path))) return;
    setRight((now) => now.includes(path) ? now : [...now, path]);
    setRightActive(path); setPhoneSelection(path);
    if (active === path) setActive(tabs.find((tab) => tab.path !== path && !right.includes(tab.path))?.path ?? null);
  };
  const openRight = (path: string, at?: string): void => {
    if (!docKind(path)) return;
    // A file belongs to one column only; never mount competing editors for it.
    if (tabs.some((tab) => tab.path === path && !right.includes(path))) { open(path, at); return; }
    setTabs((now) => now.some((tab) => tab.path === path)
      ? now.map((tab) => tab.path === path && at !== undefined ? { path, at } : tab)
      : [...now, { path, ...(at === undefined ? {} : { at }) }]);
    setRight((now) => now.includes(path) ? now : [...now, path]);
    setRightActive(path); setPhoneSelection(path);
  };

  // Each viewer keeps one `onDirty` for as long as it is open, so it can stand in its effects.
  const marks = useRef(new Map<string, (on: boolean) => void>());
  const onDirty = (path: string): ((on: boolean) => void) => {
    let mark = marks.current.get(path);
    if (!mark) {
      mark = (on) => setDirty((now) => {
        if (now.has(path) === on) return now;
        const next = new Set(now);
        if (on) next.add(path); else next.delete(path);
        return next;
      });
      marks.current.set(path, mark);
    }
    return mark;
  };

  const observingClient = useMemo<DocsClient>(() => ({ ...client, fetchResponse: async (url, init) => {
    const response = await client.fetchResponse(url, init);
    if (init?.method === 'PUT' && response.ok) setRound((n) => n + 1);
    return response;
  } }), [client]);
  const follow = useDocVersions(observingClient, tabs, dirty, onDirty, (path) => {
    setAgain((now) => ({ ...now, [path]: (now[path] ?? 0) + 1 }));
    setRound((n) => n + 1);
  });

  useEffect(() => {
    if (dirty.size === 0) return;
    const ask = (event: BeforeUnloadEvent): void => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [dirty]);

  const remove = (path: string): void => {
    const index = tabs.findIndex((tab) => tab.path === path);
    const rest = tabs.filter((tab) => tab.path !== path);
    setTabs(rest);
    if (phoneSelection === path) setPhoneSelection(rest[0]?.path ?? null);
    if (right.includes(path)) {
      const remaining = right.filter((item) => item !== path);
      setRight(remaining);
      if (rightActive === path) setRightActive(remaining[0] ?? null);
    }
    onDirty(path)(false);
    marks.current.delete(path);
    setClosing(null);
    if (active !== path) return;
    const left = rest.filter((tab) => !right.includes(tab.path));
    const next = left[Math.min(index, left.length - 1)]?.path ?? null;
    if (!next && right.length) { setActive(rightActive); setRight([]); setRightActive(null); address(rightActive); return; }
    setActive(next); address(next);
  };
  const close = (path: string): void => {
    if (dirty.has(path)) { if (right.includes(path)) setRightActive(path); else { setActive(path); address(path); } setClosing(path); return; }
    remove(path);
  };

  const shown = useMemo(() => {
    const word = find.trim().toLowerCase();
    return (rows?.files ?? []).filter((file) => !word || file.path.toLowerCase().includes(word));
  }, [rows, find]);

  const groups = useMemo(() => byFolder(shown), [shown]);
  const fold = (folder: string): void => setFolded((now) => {
    const next = new Set(now);
    if (!next.delete(folder)) next.add(folder);
    return next;
  });
  const searching = find.trim() !== '';

  const changeState = async (file: DocRow, status: 'draft' | 'review' | 'approved') => {
    try {
      const current = await read(client, file.path);
      if (!current.ok) throw new Error(current.reason);
      const result = await setState(client, file.path, status, current.version);
      if (!result.ok) throw new Error(result.reason);
      setFailed(null);
      setRound((n) => n + 1);
      if (!dirty.has(file.path)) setAgain((now) => ({ ...now, [file.path]: (now[file.path] ?? 0) + 1 }));
    } catch { setFailed(t('Document state could not be changed.')); }
  };

  const canPick = (file: DocRow): boolean => !client.lookOnly && file.kind === 'markdown' && file.status !== undefined;
  const row = (file: DocRow) => (
    <li key={file.path} className={`flex flex-wrap items-center justify-end rounded-md pr-2 ${file.path === active ? 'bg-muted' : 'hover:bg-muted'}`}>
      {/* The name has the room; what does not fit beside it goes under it. */}
      <button type="button" data-el="design.docs.file" onClick={() => open(file.path)} title={file.path} aria-current={file.path === active ? 'true' : undefined}
        className="flex h-auto min-h-12 min-w-0 flex-1 basis-36 flex-wrap items-center gap-x-2 border-0 bg-transparent py-1 pl-6 pr-2 text-left sm:min-h-8">
        <FileText aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate">{nameOf(file.path)}</span>
        {file.syncPair && <span className="shrink-0 text-xs">{t('Two sync versions')}</span>}
        {tabs.some((tab) => tab.path === file.path) && <span data-el="design.docs.open-mark" title={t('Open in tabs')} className="size-1.5 shrink-0 rounded-full bg-primary"><span className="sr-only">{t('Open in tabs')}</span></span>}
        {file.status !== undefined && !canPick(file) && file.status !== 'draft' && <StateChip status={file.status} />}
        {file.changed && <span data-el="design.pack.changed" className="shrink-0 rounded-full border border-border px-2 py-0.5 text-xs text-error">{t('Changed file')}</span>}
        {file.asBuilt && <span className="flex basis-full pl-6"><AsBuiltChip build={file.asBuilt} /></span>}
      </button>
      {/* A draft is the ordinary state: its word stands only at the document that is open. */}
      {canPick(file) && (file.status !== 'draft' || file.path === active) && <StateChip status={file.status ?? null} path={file.path} onPick={(status) => void changeState(file, status)} />}
      {(dirty.has(file.path) || (!visiting && hasDraft(file.path))) && <span className="shrink-0 pl-2 text-xs text-muted-foreground">{t('Not saved')}</span>}
      {file.asBuilt?.state === 'changed' && <button type="button" data-el="design.docs.built-diff-button" onClick={() => { open(file.path); setDifference(file.path); }}>{t('Show built difference')}</button>}
    </li>
  );

  const unfolded = (path: string, changed: boolean): void => {
    if (changed) {
      // A viewer with text that is not saved stays; its own save will say that the file changed.
      if (!dirty.has(path)) setAgain((now) => ({ ...now, [path]: (now[path] ?? 0) + 1 }));
      setRound((n) => n + 1);
    }
    open(path);
  };

  const files = (
    <nav data-el="design.docs.files" aria-label={t('Documents')} className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-2 p-2">
        {!client.lookOnly && !client.alone && <Link href={withProject('/design') as never} data-el="design.docs.boards" className="flex min-h-11 shrink-0 items-center gap-1 text-[13px] font-medium sm:min-h-8">
          <ChevronLeft aria-hidden className="size-4" />{t('Boards')}
        </Link>}
        {rows && <FileFilter value={find} onChange={setFind} />}
      </div>
      {rows && <NewDocument client={client} onOpen={(path) => { setRound((n) => n + 1); open(path); }} />}
      <SearchAll client={client} onOpen={open} />
      {!client.lookOnly && !client.alone && rows && <DocumentLinks client={client} files={allRows?.files ?? rows.files} />}
      {!client.lookOnly && !client.alone && rows && rows.files.length > 0 && <UnfoldButton client={client} onMade={unfolded} />}
      <div className="min-h-0 flex-1 overflow-auto px-2 pb-2">
        {boards?.reason && boards.reason !== 'no-directory' && <p role="alert" className="px-1 text-xs">{t('Could not read boards.')}</p>}
        {boards && boards.boards.some((board) => !board.archivedAt && board.title.toLowerCase().includes(find.trim().toLowerCase())) && <section data-el="design.docs.screens">
          <h2 className="px-1 text-xs font-semibold text-muted-foreground">{t('Screens')}</h2>
          <ul>{boards.boards.filter((board) => !board.archivedAt && board.title.toLowerCase().includes(find.trim().toLowerCase())).map((board) => <li key={board.id}>
            <button type="button" onClick={() => open(`board:${board.id}`)} data-el="design.docs.screen" className="flex min-h-12 items-center px-6 text-sm sm:min-h-8">{board.title}</button>
          </li>)}</ul>
        </section>}
        {groups.map(([folder, inside]) => {
          const closed = !searching && folded.has(folder);
          return (
            <section key={folder} data-el="design.docs.folder" data-folder={folder}>
              <button type="button" aria-expanded={!closed} onClick={() => fold(folder)} className="flex h-auto min-h-11 w-full items-center gap-1 rounded-md border-0 bg-transparent px-1 text-left text-xs font-semibold text-muted-foreground hover:bg-muted sm:min-h-8">
                {closed ? <ChevronRight aria-hidden className="size-4 shrink-0" /> : <ChevronDown aria-hidden className="size-4 shrink-0" />}
                <span className="min-w-0 flex-1 truncate">{folder || t('Project folder')}</span>
                <span className="shrink-0 font-normal">{inside.length}</span>
              </button>
              {!closed && <ul>{inside.map(row)}</ul>}
            </section>
          );
        })}
      </div>
      {failed && <p role="alert" className="shrink-0 px-3 pb-2 text-xs text-muted-foreground">{failed === t('Document state could not be changed.') ? failed : t('The documents could not be read. Try again.')}</p>}
      {rows?.more && <p className="shrink-0 px-3 pb-2 text-xs text-muted-foreground">{t('There are more documents than are shown.')}</p>}
    </nav>
  );

  if (failed !== null && !rows) return (
    <div className="space-y-2 p-6">
      <p className="text-sm">{t('The documents could not be read. Try again.')}</p>
      <button type="button" onClick={() => setRound((n) => n + 1)}>{t('Read again')}</button>
      <details className="text-xs text-muted-foreground"><summary>{t('Details')}</summary>{failed}</details>
    </div>
  );
  if (!rows || !boards) return <p className="p-6 text-sm text-muted-foreground">{t('Reading the documents…')}</p>;
  if (rows.files.length === 0 && boards.boards.every((board) => !!board.archivedAt) && !boards.reason && tabs.length === 0 && !find.trim()) return (
    <div className="space-y-3 p-6">
      <p className="text-sm text-muted-foreground">{t(rows.folder === null ? 'No project folder is open here.' : 'There is no document in this project yet.')}</p>
      {!client.lookOnly ? (
        <>
          {rows.folder !== null && <NewDocument client={client} onOpen={(path) => { open(path); setRound((n) => n + 1); }} />}
        </>
      ) : (
        <>
          {rows.folder !== null && <NewDocument client={client} onOpen={(path) => { setRound((n) => n + 1); open(path); }} />}
        </>
      )}
      <button type="button" onClick={() => setRound((n) => n + 1)}>{t('Read again')}</button>
    </div>
  );

  const tabName = (path: string): string => path.startsWith('board:') ? boards.boards.find((board) => `board:${board.id}` === path)?.title ?? path.slice('board:'.length) : nameOf(path);
  const phoneFiles = filesOnPhone || tabs.length === 0;
  return (
    <div data-el="design.docs.page" className="flex h-full min-h-0">
      <aside className="hidden w-60 shrink-0 border-r border-border sm:block">{files}</aside>
      <div className="flex min-w-0 flex-1 flex-col">
        {tabs.length > 0 && <div data-el="design.docs.line" className="flex h-14 shrink-0 items-center gap-2 border-b border-border px-2 sm:h-10">
          <button type="button" data-el="design.docs.files-button" aria-label={t('Document list')} aria-pressed={phoneFiles} onClick={() => setFilesOnPhone(!phoneFiles)} className="flex size-11 shrink-0 items-center justify-center rounded-md sm:hidden">
            <FolderOpen aria-hidden className="size-4" />
          </button>
          <select value={phoneSelection ?? active ?? ''} aria-label={t('Open documents')} onChange={(event) => open(event.target.value)} data-el="design.docs.open-name" className="h-11 min-w-0 flex-1 truncate sm:hidden">
            {tabs.map((tab) => <option key={tab.path} value={tab.path}>{dirty.has(tab.path) ? '• ' : ''}{tabName(tab.path)}</option>)}
          </select>
          <div className="hidden min-w-0 flex-1 items-end self-end sm:flex">
            {([false, true] as const).map((onRight) => {
              if (onRight && right.length === 0) return null;
              const column = tabs.filter((tab) => right.includes(tab.path) === onRight);
              return <div key={String(onRight)} data-el={onRight ? 'design.docs.tabs-right' : 'design.docs.tabs'} role="tablist"
                className="flex min-w-0 items-end gap-1 overflow-x-auto" style={{ width: right.length ? `${onRight ? 100 - ratio : ratio}%` : '100%' }}
                onDragOver={(event) => event.preventDefault()} onDrop={(event) => {
                  event.preventDefault();
                  const path = event.dataTransfer.getData('text/plain');
                  if (!path || !tabs.some((tab) => tab.path === path)) return;
                  if (onRight || !right.length) beside(path);
                  else if (right.includes(path)) {
                    const remaining = right.filter((item) => item !== path);
                    setRight(remaining); setActive(path);
                    if (rightActive === path) setRightActive(remaining[0] ?? null);
                  }
                }}>
                {column.map((tab) => (
                  <div key={tab.path} draggable onDragStart={(event) => event.dataTransfer.setData('text/plain', tab.path)} className={`flex h-8 max-w-56 shrink-0 items-center rounded-t-md border border-b-0 ${tab.path === (onRight ? rightActive : active) ? 'border-border bg-background' : 'border-transparent bg-muted'}`}>
                    <button type="button" role="tab" aria-selected={tab.path === (onRight ? rightActive : active)} title={tab.path} onClick={() => onRight ? setRightActive(tab.path) : open(tab.path)} className="min-w-0 truncate border-0 bg-transparent px-2">
                      {dirty.has(tab.path) && <span aria-label={t('Not saved')}>• </span>}{tabName(tab.path)}
                    </button>
                    {(rows?.files.find((file) => file.path === tab.path)?.asBuilt ?? allRows?.files.find((file) => file.path === tab.path)?.asBuilt) && <AsBuiltChip build={(rows?.files.find((file) => file.path === tab.path)?.asBuilt ?? allRows!.files.find((file) => file.path === tab.path)!.asBuilt)!} />}
                    {!onRight && tabs.length > 1 && <button type="button" data-el="design.docs.beside" onClick={() => beside(tab.path)} className="hidden px-1 sm:block">{t('Beside')}</button>}
                    <button type="button" data-el="design.docs.close" onClick={() => close(tab.path)} aria-label={t('Close {name}', { name: tabName(tab.path) })} className="mr-1 flex size-6 shrink-0 items-center justify-center border-0 bg-transparent p-0">
                      <X aria-hidden className="size-4" />
                    </button>
                  </div>
                ))}
              </div>;
            })}
          </div>
          <div ref={setBar} data-el="design.docs.bar" className="flex shrink-0 items-center gap-2" />
          {right.length > 0 && <div ref={setRightBar} data-el="design.docs.right-bar" className="hidden shrink-0 items-center gap-2 sm:flex" />}
          {(phoneSelection ?? active) && <button type="button" data-el="design.docs.close-phone" onClick={() => close((phoneSelection ?? active)!)} aria-label={t('Close {name}', { name: tabName((phoneSelection ?? active)!) })} className="flex size-11 shrink-0 items-center justify-center sm:hidden">
            <X aria-hidden className="size-4" />
          </button>}
        </div>}
        {closing && <div role="alertdialog" aria-label={t('Close {name}', { name: nameOf(closing) })} data-el="design.docs.closing" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-muted px-3 py-2 text-sm">
          <p className="min-w-0 flex-1 basis-48">{t('«{name}» has text that is not saved.', { name: nameOf(closing) })}</p>
          <button type="button" autoFocus onClick={() => setClosing(null)} className="h-8 shrink-0 rounded-md bg-primary px-3 text-[13px] font-medium text-primary-foreground disabled:opacity-40 max-sm:h-12">{t('Keep it open')}</button>
          <button type="button" data-el="design.docs.discard" onClick={() => { dropDraft(closing); void dropDrawings(closing); remove(closing); }}>{t('Close and drop the text')}</button>
        </div>}
        <div className="relative min-h-0 flex-1">
          {right.length > 0 && <DocSplit project={pageProjectId() ?? rows.folder ?? 'default'} onRatio={setRatio} />}
          {tabs.map((tab) => {
            const board = tab.path.startsWith('board:');
            const kind = docKind(tab.path);
            const Viewer = kind ? viewerFor(kind) : null;
            const resetKey = `${tab.path}:${again[tab.path] ?? 0}`;
            const pair = allRows?.files.find((file) => file.path === tab.path)?.syncPair;
            const isCopy = / \(다른 컴퓨터 [^/()]+\)\.[^/.]+$/u.test(tab.path);
            const original = pair ? (isCopy ? pair : tab.path) : null;
            const other = pair ? (isCopy ? tab.path : pair) : null;
            const onRight = right.includes(tab.path);
            const visible = onRight ? tab.path === rightActive : tab.path === active;
            return (
              <div key={resetKey} role="tabpanel" hidden={!visible} className={`absolute inset-y-0 isolate flex flex-col overflow-auto ${!visible ? 'sm:!hidden' : ''} ${tab.path === (phoneSelection ?? active) ? 'max-sm:!flex max-sm:!left-0 max-sm:!right-0 max-sm:!w-full' : 'max-sm:!hidden'}`} style={right.length ? (onRight ? { left: `${ratio}%`, right: 0 } : { left: 0, width: `${ratio}%` }) : { left: 0, right: 0 }}>
                {follow.notice(tab.path)}
                {difference === tab.path && <AsBuiltDifference client={client} path={tab.path} close={() => setDifference(null)} />}
                {original && other && visible && <BothVersions client={client} original={original} other={other} disabled={dirty.has(original) || dirty.has(other) || hasDraft(original) || hasDraft(other)} done={() => { const unmark = (current: DocList | null): DocList | null => current && ({ ...current, files: current.files.map((file) => file.path === original || file.path === other ? { ...file, syncPair: undefined } : file) }); setRows(unmark); setAllRows(unmark); remove(other); open(original); setAgain((now) => ({ ...now, [original]: (now[original] ?? 0) + 1 })); setRound((n) => n + 1); }} />}
                {(!pair || dirty.has(tab.path)) && <DocBarPlace.Provider value={!pair && visible ? (onRight ? rightBar : bar) : null}>
                  {renderViewer ? renderViewer(tab.path, open) : board ? <BoardDoc client={client} path={tab.path} /> : Viewer && kind && <FingerMark client={follow.client} path={tab.path} kind={kind}>
                    <ViewerGate
                      Viewer={Viewer}
                      client={follow.client}
                      path={tab.path}
                      kind={kind}
                      at={tab.at}
                      onDirty={follow.onDirty(tab.path)}
                      onOpen={right.length && !onRight ? openRight : open}
                      resetKey={resetKey}
                      onRepaired={() => {
                        setAgain((now) => ({ ...now, [tab.path]: (now[tab.path] ?? 0) + 1 }));
                        setRound((n) => n + 1);
                      }}
                    />
                  </FingerMark>}
                </DocBarPlace.Provider>}
              </div>
            );
          })}
          {tabs.length === 0 && <p className="hidden p-6 text-sm text-muted-foreground sm:block">{t('Choose a document at the left.')}</p>}
          {phoneFiles && <div className="absolute inset-0 bg-background sm:hidden">{files}</div>}
        </div>
      </div>
    </div>
  );
}
