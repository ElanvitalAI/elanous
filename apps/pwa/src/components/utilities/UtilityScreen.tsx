'use client';

// DESKTOP-UTILITIES-MENU — one utility's screen: its first unmet need as a setup step (never an error page), else its
// view. Which utility = ?id= of /utility (the registry entry, graphs/policies/desktop-utilities.yaml).
import { useCallback, useEffect, useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { useDesktopShell } from '@/lib/desktop-menu-tree';
import { DESKTOP_UTILITIES, pickFolderFromShell, useUtilityFolders, writeUtilityFolder } from '@/lib/desktop-utilities';
import { shownUtilities, utilityState, type DesktopUtilities, type UtilityManifest } from '../../../../../src/maturity/desktop-utilities';
import { PageFrame } from '@/components/shell/PageFrame';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useWords } from '@/lib/screen-words';
import { AbsorbUtility } from './AbsorbUtility';
import { NotesUtility } from './NotesUtility';
import { FleetUtility } from './FleetUtility';
import { StockViewLauncher } from '@/components/views/GraphRunView';

type Probe = { daemonUp: boolean; checkOk: boolean } | null;

export function UtilityScreen({ id, registry = DESKTOP_UTILITIES }: { id: string; registry?: DesktopUtilities }) {
  const t = useWords();
  const { client } = useDaemon();
  const shell = useDesktopShell();
  const folders = useUtilityFolders(registry);
  const item = shownUtilities(registry, shell).find((u) => u.id === id) ?? null;
  const [probe, setProbe] = useState<Probe>(null);
  const [tick, setTick] = useState(0);
  const recheck = useCallback(() => setTick((n) => n + 1), []);

  useEffect(() => {
    if (!item) return undefined;
    let alive = true;
    void (async () => {
      let daemonUp = false;
      let checkOk = false;
      try { await client.fetchJson('/v1/health'); daemonUp = true; } catch { daemonUp = false; }
      if (daemonUp && item.check) {
        try { await client.fetchJson(item.check); checkOk = true; } catch { checkOk = false; }
      }
      if (alive) setProbe({ daemonUp, checkOk: item.check ? checkOk : true });
    })();
    return () => { alive = false; };
  }, [client, item, tick]);

  if (!item) {
    return (
      <main data-elanous-utility-missing={id}>
        <PageFrame title={t('This tool is not here')} lead={t('Pick one from Utilities in the sidebar.')}>{null}</PageFrame>
      </main>
    );
  }
  // The folder a folder-backed view works on = the manifest's (first) folder need.
  const folderKey = item.needs.flatMap((n) => (n.kind === 'folder' ? [n.key] : []))[0] ?? null;
  const state = probe ? utilityState(item, { ...probe, folders }) : null;
  const wait = !state && <p className="text-sm text-muted-foreground" role="status">{t('Checking…')}</p>;
  // Notes fills the window: its list and its note scroll on their own. The others are read from top to bottom.
  if (state?.kind === 'ready' && 'view' in item.entry && item.entry.view === 'notes') {
    return (
      <main className="mx-auto flex h-full max-w-5xl flex-col gap-4 px-6 py-6" data-elanous-utility={item.id}>
        <header>
          <h1 className="text-xl font-semibold">{t(item.title)}</h1>
          <p className="mt-0.5 text-sm text-muted-foreground">{t(item.summary)}</p>
        </header>
        <NotesUtility folder={folders[folderKey ?? ''] ?? ''} onChangeFolder={() => { if (folderKey) writeUtilityFolder(folderKey, null); recheck(); }} />
      </main>
    );
  }
  return (
    <main data-elanous-utility={item.id}>
      <PageFrame title={t(item.title)} lead={t(item.summary)} width={'view' in item.entry && item.entry.view === 'fleet' ? 'wide' : 'reading'}>
        {wait}
        {state?.kind === 'setup' && <SetupStep item={item} state={state} desktop={shell.desktop} onDone={recheck} />}
        {state?.kind === 'ready' && 'view' in item.entry && item.entry.view === 'absorb' && <AbsorbUtility />}
        {state?.kind === 'ready' && 'view' in item.entry && item.entry.view === 'fleet' && <FleetUtility />}
        {state?.kind === 'ready' && 'view' in item.entry && item.entry.view === 'stock' && <StockViewLauncher />}
      </PageFrame>
    </main>
  );
}

function SetupStep({ item, state, desktop, onDone }: {
  item: UtilityManifest;
  state: Extract<ReturnType<typeof utilityState>, { kind: 'setup' }>;
  desktop: boolean;
  onDone: () => void;
}) {
  const t = useWords();
  const [path, setPath] = useState('');
  const [note, setNote] = useState('');
  const need = state.need;
  const choose = async () => {
    if (need.kind !== 'folder') { onDone(); return; }
    setNote('');
    const picked = await pickFolderFromShell(need.key);
    if (picked) { writeUtilityFolder(need.key, picked); onDone(); } else setNote(t('No folder chosen.'));
  };
  // The registry writes these sentences with the tool's name inside; the name is translated on its own.
  const name = t(item.title);
  const title = state.title === `${item.title} is not available yet` ? t('{name} is not available yet', { name }) : t(state.title);
  const body = state.body === `${item.title} needs Elanous running on this computer.` ? t('{name} needs Elanous running on this computer.', { name })
    : state.body === `This Elanous does not offer ${item.title} yet. Update Elanous, then check again.` ? t('This Elanous does not offer {name} yet. Update Elanous, then check again.', { name })
      : t(state.body);
  return (
    <section className="rounded-lg border border-border bg-card p-4" data-elanous-utility-setup={item.id} aria-label={t('Setup step')}>
      <h2 className="text-sm font-semibold">{title}</h2>
      <p className="mt-1 text-sm text-muted-foreground">{body}</p>
      {need.kind === 'folder' && !desktop ? (
        <form className="mt-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (path.trim()) { writeUtilityFolder(need.key, path.trim()); onDone(); } }}>
          <Input aria-label={t('{name} path', { name: t(need.label) })} value={path} onChange={(e) => setPath(e.target.value)} placeholder="/Users/you/Notes" className="flex-1" />
          <Button type="submit">{t('Use this folder')}</Button>
        </form>
      ) : (
        <Button type="button" onClick={() => void choose()} className="mt-3">{t(state.action)}</Button>
      )}
      {note && <p className="mt-2 text-xs text-muted-foreground" role="status">{note}</p>}
    </section>
  );
}
