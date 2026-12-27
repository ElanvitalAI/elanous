'use client';

import { useEffect, useRef, useState } from 'react';
import { launcherLine, useWords } from '@/lib/screen-words';
import { sshLauncher, sshLauncherLabel, sshPickerHosts, type SshHost } from '../../../../../src/maturity/ssh-launchers';
import { launcherForKey, type DesktopTerminalLauncherStatus } from '@/lib/terminal-pane-tree';

export function launcherLabel(launchers: readonly DesktopTerminalLauncherStatus[], id: string | null): string {
  if (!id) return 'New pane';
  const remote = sshLauncher(id);
  if (remote) return sshLauncherLabel(remote.kind, remote.host);
  return launchers.find((launcher) => launcher.id === id)?.label ?? id;
}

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
    <div className="pt-2" data-ssh-hosts={hosts.length}>
      <p className="mb-1 text-center text-xs font-medium text-muted-foreground">{t('Another computer')}</p>
      {hosts.length > SSH_ROWS && (
        <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t('Find a computer ({count})', { count: hosts.length })} aria-label={t('Find a computer')}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key !== 'Enter' || event.nativeEvent.isComposing || !first) return;
            event.preventDefault();
            onPick(recent.find((id) => sshLauncher(id)?.host === first.name) ?? `els:${first.name}`);
          }}
          className="mb-1 w-full rounded-md border border-border bg-background px-3 py-1 text-sm outline-none focus:border-primary/60" />
      )}
      {shown.map((host) => (
        <div key={host.name} data-ssh-host={host.name} onKeyDown={(event) => { if (event.key === 'Enter') event.stopPropagation(); /* Enter presses the button it stands on, not the default */ }} className="mb-1 flex items-center gap-2 rounded-md border border-border bg-background px-3 py-1 text-sm">
          <span aria-hidden="true" className={`h-1.5 w-1.5 shrink-0 rounded-full ${host.online === null ? 'bg-muted-foreground/40' : host.online ? 'bg-emerald-500' : 'bg-red-400'}`} />
          <span className="min-w-0 flex-1 truncate font-medium" title={host.online === false ? t('This computer is off') : undefined}>{host.name}</span>
          {(['els', 'ssh'] as const).map((kind) => {
            const id = `${kind}:${host.name}`;
            return (
              <button key={kind} type="button" onClick={() => onPick(id)} data-terminal-launcher-option={id} data-terminal-launcher-default={id === defaultId ? 'true' : undefined}
                title={kind === 'els' ? t('Open the sessions on {name} (els)', { name: host.name }) : t('Open a shell on {name}', { name: host.name })}
                className={`shrink-0 rounded border px-2 py-0.5 text-xs hover:bg-muted ${id === defaultId ? 'border-primary/60 bg-primary/5' : 'border-border'}`}>
                {kind === 'els' ? 'els' : t('shell')}{id === defaultId && ' ⏎'}
              </button>
            );
          })}
        </div>
      ))}
      {shown.length === 0 && <p className="text-center text-[11px] text-muted-foreground">{t('No computer by that name')}</p>}
    </div>
  );
}

export function LauncherPicker({ launchers: all, sshHosts = [], recentSsh = [], onPick, autoFocus, defaultId = null }: {
  sshHosts?: readonly SshHost[];
  recentSsh?: readonly string[];
  launchers: readonly DesktopTerminalLauncherStatus[];
  defaultId?: string | null;
  onPick: (id: string) => void;
  autoFocus?: boolean;
}) {
  const t = useWords();
  const launchers = all.filter((launcher) => !sshLauncher(launcher.id));
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (autoFocus) ref.current?.focus?.(); }, [autoFocus]);
  return (
    <div
      ref={ref}
      role="dialog"
      aria-label={t('Open in new pane')}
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
      <div className="m-auto w-full max-w-xs space-y-1">
        <p className="mb-2 text-center text-xs font-medium text-muted-foreground">{t('Open in new pane')}</p>
        {launchers.map((launcher) => (
          <button
            key={launcher.id}
            type="button"
            disabled={!launcher.installed}
            onClick={() => onPick(launcher.id)}
            data-terminal-launcher-option={launcher.id}
            data-terminal-launcher-default={launcher.id === defaultId ? 'true' : undefined}
            title={launcherLine(launcher, t) ?? t('Run {name} here', { name: launcher.command || t('a shell') })}
            className={`flex w-full items-center gap-2 rounded-md border px-3 py-1.5 text-left text-sm hover:bg-muted ${launcher.id === defaultId ? 'border-primary/60 bg-primary/5' : 'border-border bg-background'} disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-background`}
          >
            <kbd className="rounded border border-border px-1 font-mono text-[10px] text-muted-foreground">{launcher.key}</kbd>
            <span className="font-medium">{launcher.label}</span>
            {launcher.command && <span className="font-mono text-xs text-muted-foreground">{launcher.command}</span>}
            {launcher.id === defaultId && <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">⏎ {t('default')}</span>}
            {!launcher.installed && <span className="ml-auto truncate text-[11px] text-muted-foreground">{t('Not installed')}</span>}
            {launcher.installed && launcher.signedIn === false && (
              <span className="ml-auto truncate text-[11px] text-amber-600" data-terminal-launcher-signed-out>{launcherLine(launcher, t)}</span>
            )}
          </button>
        ))}
        {sshHosts.length > 0 && <SshRows hosts={sshHosts} recent={recentSsh} defaultId={defaultId} onPick={onPick} />}
        {launchers.some((launcher) => !launcher.installed) && (
          <ul className="mt-2 space-y-0.5 text-[11px] text-muted-foreground" data-terminal-install-hints>
            {launchers.filter((launcher) => !launcher.installed).map((launcher) => (
              <li key={launcher.id} className="truncate" title={launcher.install}>
                {t('Install {name}:', { name: launcher.label })} <code className="font-mono">{launcher.install}</code>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
