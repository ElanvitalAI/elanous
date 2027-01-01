'use client';

// DESKTOP-NEW-PROJECT (대표 12-06 16:5x · DESKTOP-SHELL-REDESIGN §5g) — «+ New project»: one control, two ways in.
//   · Open a folder…  — the desktop shell's native picker (an existing folder; the same folder twice = the same project)
//   · Name only       — the daemon makes the folder under the policy's place (graphs/policies/desktop-new-project.yaml)
// Then the page switches to the project with a fresh chat (its New terminal / agent picker is right there).
// Rules: lib/new-project.ts · src/maturity/desktop-new-project.ts.
import { useState } from 'react';
import { FolderOpen, FolderPlus, Plus } from 'lucide-react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { generateSessionId } from '@/lib/daemon-session';
import { useWords } from '@/lib/screen-words';
import { pickFolderFromShell } from '@/lib/desktop-utilities';
import { samePane } from '@/lib/desktop-work-embed';
import {
  createProjectByName,
  DESKTOP_NEW_PROJECT,
  NEW_PROJECT_FOLDER_KEY,
  openFolderAsProject,
  openPickedFolder,
  sayNoProject,
  startInProject,
  type NewProjectOutcome,
} from '@/lib/new-project';

/** `onProject` (COPILOT-ABSORB goal entry) = hand the project back instead of opening its chat. */
export function NewProjectButton({ desktop, variant = 'sidebar', onDone, onProject }: { desktop: boolean; variant?: 'sidebar' | 'inline' | 'icon'; onDone?: () => void; onProject?: (project: { id: string; name: string; primaryFolder?: string }) => void }) {
  const { client } = useDaemon();
  const t = useWords();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; existingPath?: string } | null>(null);

  const finish = async (outcome: NewProjectOutcome) => {
    if (!outcome.ok) { setError({ message: sayNoProject(t, outcome), ...(outcome.existingPath ? { existingPath: outcome.existingPath } : {}) }); return; }
    let storage: Storage | null = null;
    try { storage = window.localStorage; } catch { storage = null; }
    onDone?.();
    if (onProject) { setOpen(false); onProject(outcome.project); return; }
    await startInProject(client, outcome.project, { storage, newSessionId: generateSessionId, go: (url) => window.location.assign(samePane(url)) });
  };
  const run = async (work: () => Promise<NewProjectOutcome | null>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const outcome = await work();
      if (outcome) await finish(outcome); // null = the person cancelled the picker: nothing happens, nothing is said
    } finally { setBusy(false); }
  };
  const pickFolder = () => run(() => openPickedFolder(client, () => pickFolderFromShell(NEW_PROJECT_FOLDER_KEY)));
  const createByName = () => run(() => createProjectByName(client, name));
  const close = () => { setOpen(false); setName(''); setError(null); };

  const trigger = variant === 'inline'
    ? 'inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-2 text-sm font-medium hover:bg-muted'
    : variant === 'icon' ? 'inline-flex h-7 w-7 items-center justify-center rounded-lg border border-border text-foreground hover:bg-muted'
      : 'flex w-full items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm font-medium text-foreground hover:bg-muted';
  return (
    <div className={variant === 'inline' ? 'relative inline-block' : variant === 'icon' ? 'shrink-0' : 'relative'} data-elanous-new-project>
      <button type="button" aria-expanded={open} onClick={() => (open ? close() : setOpen(true))} className={trigger}
        title={t('New project — open a folder, or type a name and Elanous makes the folder')}>
        {variant === 'icon' ? <><FolderPlus className="h-4 w-4" aria-hidden="true" /><span className="sr-only">{t('New project')}</span></> : <><Plus className="h-4 w-4" aria-hidden="true" /> {t('New project')}</>}
      </button>
      {open && (
        <div role="dialog" aria-label={t('New project')} data-elanous-new-project-panel
          className={`z-20 mt-1 space-y-2 rounded-lg border border-border bg-popover p-3 text-sm shadow-md ${variant === 'inline' ? 'absolute left-0 w-80' : variant === 'icon' ? 'absolute inset-x-2 top-full' : ''}`}
          onKeyDown={(event) => { if (event.key === 'Escape' && !event.nativeEvent.isComposing) { event.stopPropagation(); close(); } }}>
          {desktop && (
            <button type="button" disabled={busy} onClick={() => void pickFolder()} data-elanous-new-project-open-folder
              className="flex w-full items-center gap-2 rounded-md border border-border px-2 py-1.5 text-left hover:bg-muted disabled:opacity-50">
              <FolderOpen className="h-4 w-4 shrink-0" aria-hidden="true" /> {t('Open a folder…')}
            </button>
          )}
          {/* Not a <form>: this panel also stands inside the goal card's form, where a nested form's submit reloaded the whole page. */}
          <div className="space-y-1">
            <label className="block text-xs text-muted-foreground" htmlFor="elanous-new-project-name">
              {t(desktop ? 'Or start a new folder — just type a name' : 'Project name')}
            </label>
            <div className="flex gap-1.5">
              <input id="elanous-new-project-name" autoFocus value={name} maxLength={DESKTOP_NEW_PROJECT.nameMax} placeholder={t('e.g. Shop website')}
                onChange={(event) => setName(event.target.value)} data-elanous-new-project-name
                onKeyDown={(event) => {
                  if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
                  event.preventDefault();
                  event.stopPropagation();
                  if (name.trim()) void createByName();
                }}
                className="min-w-0 flex-1 rounded border border-border bg-background px-2 py-1" />
              <button type="button" onClick={() => void createByName()} disabled={busy || !name.trim()} data-elanous-new-project-create
                className="inline-flex items-center gap-1 rounded bg-primary px-2 py-1 text-primary-foreground disabled:opacity-50">
                <FolderPlus className="h-3.5 w-3.5" aria-hidden="true" /> {t('Create')}
              </button>
            </div>
            <p className="text-[11px] text-muted-foreground">{t('Made in the «{folder}» folder of your projects place (your home folder unless set otherwise)', { folder: DESKTOP_NEW_PROJECT.parent.split('/').join(' › ') })}</p>
          </div>
          {error && (
            <div role="alert" className="space-y-1 text-xs text-rose-600" data-elanous-new-project-error>
              <p>{error.message}</p>
              {error.existingPath && (
                <button type="button" disabled={busy} onClick={() => void run(() => openFolderAsProject(client, error.existingPath!))}
                  className="rounded border border-border px-2 py-0.5 text-foreground hover:bg-muted">{t('Open it')}</button>
              )}
            </div>
          )}
          <button type="button" onClick={close} className="text-xs text-muted-foreground hover:text-foreground">{t('Cancel')}</button>
        </div>
      )}
    </div>
  );
}
