'use client';

import { useEffect, useRef, useState } from 'react';
import { launcherLine, useWords } from '@/lib/screen-words';
import { sshLauncher, sshLauncherLabel, sshPickerHosts, type SshHost } from '../../../../../src/maturity/ssh-launchers';
import { launcherForKey, numberedLaunchers, type DesktopTerminalLauncherStatus } from '@/lib/terminal-pane-tree';

export function launcherLabel(launchers: readonly DesktopTerminalLauncherStatus[], id: string | null): string {
  if (!id) return 'New pane';
  const remote = sshLauncher(id);
  if (remote) return sshLauncherLabel(remote.kind, remote.host);
  return launchers.find((launcher) => launcher.id === id)?.label ?? id;
}

/** One card, one row per choice (DESIGN.md «Components · list»). */
const LIST = 'divide-y divide-border overflow-hidden rounded-lg border border-border bg-card';

/** Rows shown before a search is needed; the list scrolls with the picker. */
const SSH_ROWS = 6;

/** SSH-TERMINAL-ONE-PRESS — the person's other computers, each with els and a shell. */
function SshRows({ hosts, recent, defaultId, onPick }: { hosts: readonly SshHost[]; recent: readonly string[]; defaultId: string | null; onPick: (id: string) => void }) {
  const t = useWords();
  const [query, setQuery] = useState('');
  const found = sshPickerHosts(hosts, recent, query);
  const shown = found.slice(0, SSH_ROWS);
  const first = shown[0];
  return (
    <div data-ssh-hosts={hosts.length}>
      <p className="mb-1 text-center text-xs font-medium text-muted-foreground">{t('Another computer')}</p>
      {hosts.length > SSH_ROWS && (
        <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t('Find a computer ({count})', { count: hosts.length })} aria-label={t('Find a computer')}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key !== 'Enter' || event.nativeEvent.isComposing || !first) return;
            event.preventDefault();
            onPick(recent.find((id) => sshLauncher(id)?.host === first.name) ?? `els:${first.name}`);
          }}
          className="mb-2 h-8 w-full rounded-md border border-input bg-card px-3 text-sm outline-none focus:border-ring/60" />
      )}
      {shown.length > 0 && <div className={LIST}>{shown.map((host) => (
        <div key={host.name} data-ssh-host={host.name} onKeyDown={(event) => { if (event.key === 'Enter') event.stopPropagation(); /* Enter presses the button it stands on, not the default */ }} className="flex h-9 items-center gap-2 px-3 text-sm">
          <span aria-hidden="true" className={`h-1.5 w-1.5 shrink-0 rounded-full ${host.online === null ? 'bg-muted-foreground/40' : host.online ? 'bg-emerald-500' : 'bg-red-400'}`} />
          <span className="min-w-0 flex-1 truncate font-medium" title={host.online === false ? t('This computer is off') : undefined}>{host.name}</span>
          {(['els', 'ssh'] as const).map((kind) => {
            const id = `${kind}:${host.name}`;
            return (
              <button key={kind} type="button" onClick={() => onPick(id)} data-terminal-launcher-option={id} data-terminal-launcher-default={id === defaultId ? 'true' : undefined}
                title={kind === 'els' ? t('Open the sessions on {name} (els)', { name: host.name }) : t('Open a shell on {name}', { name: host.name })}
                className={`shrink-0 h-6 rounded-md border px-2 text-xs hover:bg-muted ${id === defaultId ? 'border-primary/60 bg-primary/5' : 'border-border'}`}>
                {kind === 'els' ? 'els' : t('shell')}{id === defaultId && ' ⏎'}
              </button>
            );
          })}
        </div>
      ))}</div>}
      {shown.length === 0 && <p className="text-center text-[11px] text-muted-foreground">{t('No computer by that name')}</p>}
    </div>
  );
}

export function LauncherPicker({ launchers: all, sshHosts = [], recentSsh = [], onPick, autoFocus, defaultId = null, empty = false }: {
  /** Nothing is open yet: this is the middle of the Terminal, not a new pane. */
  empty?: boolean;
  sshHosts?: readonly SshHost[];
  recentSsh?: readonly string[];
  launchers: readonly DesktopTerminalLauncherStatus[];
  defaultId?: string | null;
  onPick: (id: string) => void;
  autoFocus?: boolean;
}) {
  const t = useWords();
  const launchers = numberedLaunchers(all.filter((launcher) => !sshLauncher(launcher.id)));
  const installed = launchers.filter((launcher) => launcher.installed);
  const missing = launchers.filter((launcher) => !launcher.installed);
  const row = (launcher: DesktopTerminalLauncherStatus) => (
      <button
        key={launcher.id}
        type="button"
        disabled={!launcher.installed}
        onClick={() => onPick(launcher.id)}
        data-terminal-launcher-option={launcher.id}
        data-terminal-launcher-default={launcher.id === defaultId ? 'true' : undefined}
        title={launcherLine(launcher, t) ?? t('Run {name} here', { name: launcher.command || t('a shell') })}
        className={`flex h-9 w-full items-center gap-2 px-3 text-left text-sm hover:bg-muted ${launcher.id === defaultId ? 'bg-primary/5' : ''} disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent`}
      >
        {launcher.key && <kbd className="rounded border border-border px-1 font-mono text-[11px] text-muted-foreground">{launcher.key}</kbd>}
        <span className="font-medium">{launcher.command ? launcher.label : t(launcher.label)}</span>
        {launcher.command && <span className="font-mono text-xs text-muted-foreground">{launcher.command}</span>}
        {launcher.id === defaultId && <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">⏎ {t('default')}</span>}
        {launcher.installed && launcher.signedIn === false && (
          <span className="ml-auto truncate text-[11px] text-amber-600" data-terminal-launcher-signed-out>{launcherLine(launcher, t)}</span>
        )}
      </button>
  );
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (autoFocus) ref.current?.focus?.(); }, [autoFocus]);
  return (
    <div
      ref={ref}
      role="dialog"
      aria-label={t(empty ? 'What would you like to open?' : 'Open in new pane')}
      data-terminal-picker
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.metaKey || event.ctrlKey || event.altKey) return;
        const id = event.key === 'Enter' ? defaultId : launcherForKey(launchers, event.key);
        if (!id) return;
        event.preventDefault();
        onPick(id);
      }}
      className="absolute inset-0 flex overflow-auto p-3 outline-none"
    >
      <div className="m-auto w-full max-w-sm space-y-3">
        <p className="mb-2 text-center text-xs font-medium text-muted-foreground">{t(empty ? 'What would you like to open?' : 'Open in new pane')}</p>
        <div className={LIST}>{installed.map(row)}</div>
        {sshHosts.length > 0 && <SshRows hosts={sshHosts} recent={recentSsh} defaultId={defaultId} onPick={onPick} />}
        {missing.length > 0 && (
          <details className="text-xs text-muted-foreground" data-terminal-install-hints>
            <summary className="cursor-pointer select-none">{t('Not installed ({count})', { count: missing.length })}</summary>
            <div className={`mt-2 ${LIST}`}>{missing.map((launcher) => (
              <div key={launcher.id}>
                {row(launcher)}
                <p className="truncate px-3 pb-2 text-[11px]" title={launcher.install}>{t('Install {name}:', { name: launcher.label })} <code className="font-mono">{launcher.install}</code></p>
              </div>
            ))}</div>
          </details>
        )}
      </div>
    </div>
  );
}

/** EMPTY-TERMINAL-IS-THE-PICKER — Terminal with nothing open shows the kinds of terminal in its middle.
 *  It takes the keys (Enter, 1…9) when it appears, except from a field the person is typing in. */
export function EmptyTerminalPicker(props: Omit<Parameters<typeof LauncherPicker>[0], 'autoFocus' | 'empty'>) {
  const [takesKeys] = useState(() => typeof document === 'undefined' || !document.activeElement?.matches?.('input, textarea, [contenteditable="true"]'));
  return <LauncherPicker {...props} autoFocus={takesKeys} empty />;
}
