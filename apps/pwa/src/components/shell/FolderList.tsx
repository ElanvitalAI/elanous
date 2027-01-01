'use client';

// «Open a folder…» while the page shows another computer: a list of the folders THERE. Two presses for a folder one sees, a word to find one.
import { useEffect, useRef, useState } from 'react';
import { ArrowUp, Folder } from 'lucide-react';
import { toast } from 'sonner';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import type { DaemonClient } from '@/lib/daemon-client';
import { generateSessionId } from '@/lib/daemon-session';
import { folderListIsHere, foldersLike, listFolders, OPEN_FOLDER_THERE_EVENT, readFolders, type FolderPage } from '@/lib/folder-list';
import { openPickedFolder, startInProject } from '@/lib/new-project';
import { useWords } from '@/lib/screen-words';

export function FolderList() { return <FolderListFor client={useDaemon().client} />; }

export function FolderListFor({ client }: { readonly client: Pick<DaemonClient, 'fetchResponse'> }) {
  const t = useWords();
  const [answer, setAnswer] = useState<{ readonly give: (path: string | null) => void } | null>(null);
  const [page, setPage] = useState<FolderPage | null>(null);
  const [away, setAway] = useState(false);
  const [typed, setTyped] = useState('');
  /** Only the last press counts: a slow folder must not take the place of the next one. */
  const turn = useRef(0);

  const go = async (path?: string): Promise<void> => {
    const mine = ++turn.current;
    const next = await readFolders(client, path);
    if (mine !== turn.current) return;
    setAway(next === null);
    if (next) { setPage(next); setTyped(''); }
  };
  const close = (path: string | null): void => { turn.current++; answer?.give(path); setAnswer(null); setPage(null); setAway(false); setTyped(''); };

  const open = useRef<(give: (path: string | null) => void) => void>(() => undefined);
  open.current = (give) => { answer?.give(null); setAnswer({ give }); void go(); };
  useEffect(() => folderListIsHere((give) => open.current(give)), []);
  useEffect(() => {
    // The menu of the window: File › Open Folder as Project…
    const menu = (event: Event): void => {
      event.preventDefault();
      void openPickedFolder(client, listFolders).then(async (outcome) => {
        if (!outcome) return;
        if (!outcome.ok) { toast.error(outcome.message); return; }
        let storage: Storage | null = null;
        try { storage = window.localStorage; } catch { storage = null; }
        await startInProject(client, outcome.project, { storage, newSessionId: generateSessionId, go: (url) => window.location.assign(url) });
      });
    };
    window.addEventListener(OPEN_FOLDER_THERE_EVENT, menu);
    return () => window.removeEventListener(OPEN_FOLDER_THERE_EVENT, menu);
  }, [client]);

  if (!answer) return null;
  const rows = page ? foldersLike(page, typed) : [];
  return (
    <Dialog open onOpenChange={(now) => { if (!now) close(null); }}>
      <DialogContent className="sm:max-w-md" data-el="folder-list">
        <DialogTitle>{t('Open a folder of the computer you work on')}</DialogTitle>
        <div className="flex items-center gap-2">
          <Button type="button" variant="outline" size="icon-sm" disabled={!page?.parent} aria-label={t('One folder up')} title={t('One folder up')} onClick={() => void go(page!.parent!)}><ArrowUp aria-hidden="true" /></Button>
          <p className="min-w-0 flex-1 truncate text-[13px] text-muted-foreground" dir="ltr" title={page?.path}>{page?.path ?? ''}</p>
        </div>
        <Input aria-label={t('Find a folder here')} placeholder={t('Find a folder here')} value={typed} onChange={(event) => setTyped(event.target.value)} />
        {away && <p role="alert" className="text-[13px]">{t('This folder could not be read. Look at the connection, then press again.')} <button type="button" className="underline" onClick={() => void go(page?.path)}>{t('Try again')}</button></p>}
        <ul className="h-64 overflow-y-auto rounded-lg border border-border p-1" aria-busy={!page && !away}>
          {rows.map((folder) => (
            <li key={folder.path}><button type="button" className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-[13px] hover:bg-muted" onClick={() => void go(folder.path)}>
              <Folder aria-hidden="true" className="h-4 w-4 shrink-0 text-muted-foreground" /><span className="truncate">{folder.name}</span>
            </button></li>
          ))}
          {page && rows.length === 0 && <li className="px-2 py-1 text-[13px] text-muted-foreground">{t(typed.trim() ? 'No folder of that name here.' : 'No folder in this one.')}</li>}
        </ul>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={() => close(null)}>{t('Cancel')}</Button>
          <Button type="button" disabled={!page || away} onClick={() => close(page!.path)}>{t('Open this folder')}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
