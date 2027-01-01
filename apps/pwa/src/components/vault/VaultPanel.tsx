'use client';

// ── Obsidian Vault 브라우저 (OP1 · 2026-07-09) ────────────────────────────
//
// iPad Obsidian 브라우저를 PWA에 이식. 좌측 폴더 트리/목록(breadcrumb 네비) + 우측
// 파일 프리뷰(markdown/이미지/텍스트) + 전문검색. 백엔드 /v1/vault/* (VaultApi).

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import Link from 'next/link';
import { PageFrame } from '@/components/shell/PageFrame';
import { PlainError } from '@/components/shell/PlainError';
import { Button, buttonVariants } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { File, FileText, Folder, Image as ImageIcon } from 'lucide-react';
import { useWords } from '@/lib/screen-words';
import { MarkdownView, type MarkdownPorts } from '@/components/markdown/MarkdownView';
import { DESKTOP_UTILITIES } from '@/lib/desktop-utilities';
import { noteBodyForView } from '@/lib/note-view';
import { vaultPorts } from '@/lib/vault-markdown';
import { VaultTagsPanel } from '@/components/vault/VaultTagsPanel';
import { VaultGraph } from '@/components/vault/VaultGraph';
import { NewNoteDialog } from '@/components/vault/NewNoteDialog';
import { VaultApi, fileKind, splitFrontmatter, type VaultEntry, type VaultInfo, type VaultReadResult, type SearchMatch } from '@/lib/vault-api';
import { collapseTreeOnOpen, readVaultTreeOpen, writeVaultTreeOpen } from '@/lib/vault-tree';

function parentPath(rel: string): string {
  const parts = rel.split('/').filter(Boolean);
  parts.pop();
  return parts.join('/');
}

export function VaultPanel({ onEdit }: { onEdit?: (path: string) => void }) {
  const t = useWords();
  const { client } = useDaemon();
  const api = useMemo(() => new VaultApi(client), [client]);
  const [info, setInfo] = useState<VaultInfo | null>(null);
  const [cwd, setCwd] = useState('');
  const [entries, setEntries] = useState<VaultEntry[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [preview, setPreview] = useState<VaultReadResult | null>(null);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchMatch[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [missing, setMissing] = useState<string | null>(null);
  const [previewMode, setPreviewMode] = useState<'view' | 'raw'>('view');
  const [panelMode, setPanelMode] = useState<'files' | 'tags' | 'graph'>('files');
  const [newNote, setNewNote] = useState(false);
  const [changes, setChanges] = useState(0);
  // 폴더 트리 접기 — 기기마다 기억 · 좁은 화면에서 노트를 열면 접힌다(대표 10-02 «본문을 크게»).
  const [treeOpen, setTreeOpen] = useState(true);
  useEffect(() => { setTreeOpen(readVaultTreeOpen(typeof window === 'undefined' ? null : window.localStorage)); }, []);
  const toggleTree = useCallback(() => {
    setTreeOpen((open) => { const next = !open; writeVaultTreeOpen(typeof window === 'undefined' ? null : window.localStorage, next); return next; });
  }, []);

  // 외부 변경 감지(poll-changes·30s). vault가 외부(Obsidian 앱·sync)에서 바뀌면 배지.
  useEffect(() => {
    const since = Date.now();
    const h = setInterval(() => { void api.pollChanges(since).then((r) => setChanges(r.count ?? 0)).catch(() => {}); }, 30000);
    return () => clearInterval(h);
  }, [api]);

  const searchTag = useCallback((tag: string) => { setQuery(`#${tag}`); setPanelMode('files'); void (async () => {
    setLoading(true); try { const r = await api.search(`#${tag}`, 50); setResults(r.matches ?? []); } catch { setResults([]); } finally { setLoading(false); }
  })(); }, [api]);

  const loadDir = useCallback(async (dir: string) => {
    setLoading(true); setResults(null);
    try {
      const r = await api.list(dir || undefined);
      if (!r.error) { setEntries(r.entries); setCwd(r.cwd); }
    } catch { /* fail-soft */ } finally { setLoading(false); }
  }, [api]);

  useEffect(() => {
    let alive = true;
    void api.info().then((i) => { if (alive) { setInfo(i); if (i.available) void loadDir(''); } }).catch(() => {});
    return () => { alive = false; };
  }, [api, loadDir]);

  const openFile = useCallback(async (relPath: string) => {
    setSelected(relPath); setPreview(null); setMissing(null);
    if (typeof window !== 'undefined' && collapseTreeOnOpen(window.innerWidth)) setTreeOpen(false);
    try { setPreview(await api.read(relPath)); } catch { /* */ }
  }, [api]);

  const ports = useMemo(() => vaultPorts(api, selected ?? '', { open: (path) => { void openFile(path); }, missing: setMissing }), [api, selected, openFile]);

  const runSearch = useCallback(async () => {
    const q = query.trim();
    if (!q) { setResults(null); return; }
    setLoading(true);
    try { const r = await api.search(q, 50); setResults(r.matches ?? []); } catch { setResults([]); } finally { setLoading(false); }
  }, [api, query]);

  const crumbs = cwd && info?.root ? cwd.replace(info.root, '').split('/').filter(Boolean) : [];
  const relCwd = info?.root ? cwd.replace(info.root, '').replace(/^\//, '') : '';

  if (info && !info.available) {
    return <PageFrame title={t('Notes')} lead={t('No Obsidian vault is connected. Notes in Utilities reads any folder you choose.')} actions={<Link href="/utility?id=notes" className={buttonVariants()}>{t('Choose a folder')}</Link>}>
      <details className="text-xs text-muted-foreground"><summary>{t('For the person who set up this computer')}</summary><code className="font-mono">obsidian.vault · ~/.elanous/config.json · {info.source}</code></details>
    </PageFrame>;
  }

  return (
    <div className="mx-auto flex h-[calc(100vh-3rem)] gap-3 px-3 py-3">
      {newNote && <NewNoteDialog onClose={() => setNewNote(false)} onCreated={(p) => { setNewNote(false); void loadDir(''); onEdit?.(p); }} />}
      {/* 좌: 브라우저 */}
      <div data-testid="vault-tree" className={[treeOpen ? 'flex' : 'hidden', 'w-full shrink-0 flex-col rounded-lg border border-border bg-card md:w-64 lg:w-72'].join(' ')}>
        <div className="flex items-center gap-1 border-b border-border px-2 py-1.5">
          {(['files', 'tags', 'graph'] as const).map((m) => (
            <button key={m} onClick={() => setPanelMode(m)} className={['rounded-lg px-2 py-1 text-xs', panelMode === m ? 'bg-muted font-medium text-foreground' : 'text-muted-foreground'].join(' ')}>
              {{ files: t('Files'), tags: t('Tags'), graph: t('Graph') }[m]}
            </button>
          ))}
          {changes > 0 && <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[11px] text-amber-700 dark:text-amber-300" title={t('Changed outside Elanous')}>{t('{count} changed', { count: changes })}</span>}
          <Button variant="outline" size="sm" className="ml-auto" onClick={() => setNewNote(true)}>{t('New note')}</Button>
        </div>
        {panelMode === 'graph' ? (
          <VaultGraph onOpen={(id) => { setPanelMode('files'); void openFile(`${id}.md`); }} />
        ) : panelMode === 'tags' ? (
          <VaultTagsPanel onPickTag={searchTag} />
        ) : (
        <>
        <div className="border-b border-border p-2">
          <div className="flex items-center gap-2">
            <Input
              aria-label={t('Search notes')}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void runSearch(); }}
              placeholder={t('Search notes')}
              className="flex-1"
            />
            <Button variant="outline" onClick={() => void runSearch()}>{t('Search')}</Button>
          </div>
          {!results && (
            <div className="mt-1.5 flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
              <button className="hover:text-foreground" onClick={() => void loadDir('')}>{t('Top folder')}</button>
              {crumbs.map((c, i) => (
                <span key={i}>/ <button className="hover:text-foreground" onClick={() => void loadDir(`${info!.root}/${crumbs.slice(0, i + 1).join('/')}`)}>{c}</button></span>
              ))}
            </div>
          )}
        </div>
        <div className="flex-1 overflow-auto p-1">
          {loading && <p className="p-2 text-xs text-muted-foreground">{t('Loading…')}</p>}
          {results ? (
            results.length === 0 ? <p className="p-2 text-xs text-muted-foreground">{t('Nothing found.')}</p> : (
              <ul className="space-y-1">
                {results.map((m, i) => (
                  <li key={i}>
                    <button className="w-full rounded px-2 py-1.5 text-left text-xs hover:bg-muted" onClick={() => void openFile(m.path)}>
                      <span className="font-medium">{m.path.split('/').pop()}</span> <span className="text-muted-foreground">:{m.lineNumber}</span>
                      <div className="truncate text-muted-foreground">{m.snippet}</div>
                    </button>
                  </li>
                ))}
              </ul>
            )
          ) : (
            <ul>
              {relCwd && <li><button className="w-full rounded px-2 py-1.5 text-left text-sm text-muted-foreground hover:bg-muted" onClick={() => void loadDir(`${info!.root}/${parentPath(relCwd)}`)} aria-label={t('Up one folder')}>..</button></li>}
              {entries.map((e) => (
                <li key={e.relPath}>
                  <button
                    className={['flex w-full items-center gap-1.5 rounded px-2 py-1.5 text-left text-sm hover:bg-muted', selected === `${relCwd ? relCwd + '/' : ''}${e.name}` ? 'bg-muted' : ''].join(' ')}
                    onClick={() => e.isDir ? void loadDir(`${cwd}/${e.name}`) : void openFile(`${relCwd ? relCwd + '/' : ''}${e.name}`)}
                  >
                    <EntryIcon name={e.name} isDir={e.isDir} />
                    <span className="truncate">{e.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        </>
        )}
      </div>

      {/* 우: 프리뷰 */}
      <div className={[treeOpen ? 'hidden md:flex' : 'flex', 'min-w-0 flex-1 flex-col rounded-lg border border-border bg-card'].join(' ')}>
        <div className="flex items-center justify-between border-b border-border px-3 py-2">
          <div className="flex min-w-0 items-center gap-2">
            <button type="button" onClick={toggleTree} aria-expanded={treeOpen} aria-label={treeOpen ? t('Hide folders') : t('Show folders')} title={treeOpen ? t('Hide folders') : t('Show folders')} className="shrink-0 rounded px-1.5 py-0.5 text-xs text-muted-foreground ring-1 ring-border hover:text-foreground">
              {treeOpen ? t('Hide folders') : t('Show folders')}
            </button>
            <span className="truncate text-sm font-medium">{selected ?? t('No note chosen')}</span>
          </div>
          <div className="flex items-center gap-1">
            {selected && fileKind(selected) === 'markdown' && (
              <div className="flex items-center gap-0.5 rounded ring-1 ring-border">
                {(['view', 'raw'] as const).map((m) => (
                  <button key={m} onClick={() => setPreviewMode(m)} className={['px-2 py-0.5 text-xs', previewMode === m ? 'bg-muted font-medium text-foreground' : 'text-muted-foreground'].join(' ')}>
                    {m === 'view' ? t('Read') : t('Text')}
                  </button>
                ))}
              </div>
            )}
            {selected && fileKind(selected) === 'markdown' && onEdit && (
              <Button variant="outline" size="sm" onClick={() => onEdit(selected)}>{t('Edit')}</Button>
            )}
          </div>
        </div>
        <div className="flex-1 overflow-auto p-4">
          {!preview ? <p className="text-sm text-muted-foreground">{selected ? t('Loading…') : t('Choose a note on the left to read it here.')}</p> : <PreviewBody preview={preview} selected={selected!} mode={previewMode} ports={ports} missing={missing} />}
        </div>
      </div>
    </div>
  );
}

function EntryIcon({ name, isDir }: { name: string; isDir: boolean }) {
  const Icon = isDir ? Folder : fileKind(name) === 'markdown' ? FileText : fileKind(name) === 'image' ? ImageIcon : File;
  return <Icon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />;
}

function PreviewBody({ preview, selected, mode, ports, missing }: { preview: VaultReadResult; selected: string; mode: 'view' | 'raw'; ports: MarkdownPorts; missing: string | null }) {
  const t = useWords();
  if (preview.error) return <PlainError raw={preview.error}>{t('This note could not be read. Choose it again.')}</PlainError>;
  const kind = fileKind(selected);
  if (kind === 'image' && preview.bytes) return <img src={`data:${preview.mime};base64,${preview.bytes}`} alt={selected} className="max-w-full rounded" />;
  if (kind === 'markdown' && preview.content != null) {
    const { frontmatter } = splitFrontmatter(preview.content.replace(/\r\n/g, '\n'));
    if (mode === 'raw') return <pre className="whitespace-pre-wrap font-mono text-xs leading-relaxed">{preview.content}</pre>;
    return (
      <div>
        {frontmatter && <pre className="mb-3 rounded bg-muted/40 p-2 text-[11px] text-muted-foreground">{frontmatter}</pre>}
        {missing && <p role="status" className="mb-2 text-xs text-muted-foreground">{t('No note is named «{name}».', { name: missing })}</p>}
        <MarkdownView markdown={noteBodyForView(preview.content, DESKTOP_UTILITIES.notes.assetExtensions)} {...ports} />
        {preview.truncated && <p className="mt-2 text-xs text-amber-700 dark:text-amber-400">{t('Only the first part is shown ({size} KB in all).', { size: (preview.size / 1024).toFixed(0) })}</p>}
      </div>
    );
  }
  if (preview.content != null) return <pre className="whitespace-pre-wrap text-sm">{preview.content}</pre>;
  return <p className="text-sm text-muted-foreground">{t('This kind of file cannot be shown here.')} ({preview.mime})</p>;
}
