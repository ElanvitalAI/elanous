'use client';

// DESKTOP-UTILITIES-MENU — one utility's screen: its first unmet need as a setup step (never an error page), else its
// view. Which utility = ?id= of /utility (the registry entry, graphs/policies/desktop-utilities.yaml).
import { useCallback, useEffect, useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { useDesktopShell } from '@/lib/desktop-menu-tree';
import { DESKTOP_UTILITIES, pickFolderFromShell, useUtilityFolders, writeUtilityFolder } from '@/lib/desktop-utilities';
import { shownUtilities, utilityState, type DesktopUtilities, type UtilityManifest } from '../../../../../src/maturity/desktop-utilities';
import { UTILITY_ICON } from './UtilityIcon';
import { AbsorbUtility } from './AbsorbUtility';
import { NotesUtility } from './NotesUtility';
import { FleetUtility } from './FleetUtility';
import { StockViewLauncher } from '@/components/views/GraphRunView';

type Probe = { daemonUp: boolean; checkOk: boolean } | null;

export function UtilityScreen({ id, registry = DESKTOP_UTILITIES }: { id: string; registry?: DesktopUtilities }) {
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
      <main className="mx-auto max-w-2xl p-6" data-elanous-utility-missing={id}>
        <h1 className="text-lg font-semibold">Utility not found</h1>
        <p className="mt-2 text-sm text-muted-foreground">Pick one from Utilities in the sidebar.</p>
      </main>
    );
  }
  const Icon = UTILITY_ICON[item.icon];
  // The folder a folder-backed view works on = the manifest's (first) folder need.
  const folderKey = item.needs.flatMap((n) => (n.kind === 'folder' ? [n.key] : []))[0] ?? null;
  const state = probe ? utilityState(item, { ...probe, folders }) : null;
  return (
    <main className="mx-auto flex h-full max-w-5xl flex-col gap-4 p-6" data-elanous-utility={item.id}>
      <header className="flex items-start gap-3">
        <Icon className="mt-1 h-5 w-5 text-primary" aria-hidden />
        <div className="min-w-0">
          <h1 className="text-xl font-semibold">{item.title}</h1>
          <p className="text-sm text-muted-foreground">{item.summary}</p>
        </div>
      </header>
      {!state && <p className="text-sm text-muted-foreground" role="status">Checking…</p>}
      {state?.kind === 'setup' && <SetupStep item={item} state={state} desktop={shell.desktop} onDone={recheck} />}
      {state?.kind === 'ready' && 'view' in item.entry && item.entry.view === 'absorb' && <AbsorbUtility />}
      {state?.kind === 'ready' && 'view' in item.entry && item.entry.view === 'fleet' && <FleetUtility />}
      {state?.kind === 'ready' && 'view' in item.entry && item.entry.view === 'stock' && <StockViewLauncher />}
      {state?.kind === 'ready' && 'view' in item.entry && item.entry.view === 'notes' && (
        <NotesUtility folder={folders[folderKey ?? ''] ?? ''} onChangeFolder={() => { if (folderKey) writeUtilityFolder(folderKey, null); recheck(); }} />
      )}
    </main>
  );
}

function SetupStep({ item, state, desktop, onDone }: {
  item: UtilityManifest;
  state: Extract<ReturnType<typeof utilityState>, { kind: 'setup' }>;
  desktop: boolean;
  onDone: () => void;
}) {
  const [path, setPath] = useState('');
  const [note, setNote] = useState('');
  const need = state.need;
  const choose = async () => {
    if (need.kind !== 'folder') { onDone(); return; }
    setNote('');
    const picked = await pickFolderFromShell(need.key);
    if (picked) { writeUtilityFolder(need.key, picked); onDone(); } else setNote('No folder chosen.');
  };
  return (
    <section className="rounded-lg border border-border bg-muted/20 p-5" data-elanous-utility-setup={item.id} aria-label="Setup step">
      <h2 className="font-medium">{state.title}</h2>
      <p className="mt-1 text-sm text-muted-foreground">{state.body}</p>
      {need.kind === 'folder' && !desktop ? (
        <form className="mt-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (path.trim()) { writeUtilityFolder(need.key, path.trim()); onDone(); } }}>
          <input aria-label={`${need.label} path`} value={path} onChange={(e) => setPath(e.target.value)} placeholder="/Users/you/Notes"
            className="min-w-0 flex-1 rounded border border-border bg-background px-2 py-1.5 text-sm" />
          <button type="submit" className="rounded bg-primary px-3 py-1.5 text-sm text-primary-foreground">Use this folder</button>
        </form>
      ) : (
        <button type="button" onClick={() => void choose()} className="mt-3 rounded bg-primary px-3 py-1.5 text-sm text-primary-foreground">{state.action}</button>
      )}
      {note && <p className="mt-2 text-xs text-muted-foreground" role="status">{note}</p>}
    </section>
  );
}
