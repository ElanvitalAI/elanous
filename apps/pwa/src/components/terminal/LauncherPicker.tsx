'use client';

import { useEffect, useRef } from 'react';
import { launcherFixLine, launcherForKey, type DesktopTerminalLauncherStatus } from '@/lib/terminal-pane-tree';

export function launcherLabel(launchers: readonly DesktopTerminalLauncherStatus[], id: string | null): string {
  if (!id) return 'New pane';
  return launchers.find((launcher) => launcher.id === id)?.label ?? id;
}

export function LauncherPicker({ launchers, onPick, autoFocus, defaultId = null }: {
  launchers: readonly DesktopTerminalLauncherStatus[];
  defaultId?: string | null;
  onPick: (id: string) => void;
  autoFocus?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (autoFocus) ref.current?.focus?.(); }, [autoFocus]);
  return (
    <div
      ref={ref}
      role="dialog"
      aria-label="Open in new pane"
      data-terminal-picker
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.metaKey || event.ctrlKey || event.altKey) return;
        const id = event.key === 'Enter' ? defaultId : launcherForKey(launchers, event.key);
        if (!id) return;
        event.preventDefault();
        onPick(id);
      }}
      className="absolute inset-0 flex items-center justify-center overflow-auto p-3 outline-none"
    >
      <div className="w-full max-w-xs space-y-1">
        <p className="mb-2 text-center text-xs font-medium text-muted-foreground">Open in new pane</p>
        {launchers.map((launcher) => (
          <button
            key={launcher.id}
            type="button"
            disabled={!launcher.installed}
            onClick={() => onPick(launcher.id)}
            data-terminal-launcher-option={launcher.id}
            data-terminal-launcher-default={launcher.id === defaultId ? 'true' : undefined}
            title={launcherFixLine(launcher) ?? `Run ${launcher.command || 'a shell'} here`}
            className={`flex w-full items-center gap-2 rounded-md border px-3 py-1.5 text-left text-sm hover:bg-muted ${launcher.id === defaultId ? 'border-primary/60 bg-primary/5' : 'border-border bg-background'} disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-background`}
          >
            <kbd className="rounded border border-border px-1 font-mono text-[10px] text-muted-foreground">{launcher.key}</kbd>
            <span className="font-medium">{launcher.label}</span>
            {launcher.command && <span className="font-mono text-xs text-muted-foreground">{launcher.command}</span>}
            {launcher.id === defaultId && <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">⏎ default</span>}
            {!launcher.installed && <span className="ml-auto truncate text-[11px] text-muted-foreground">Not installed</span>}
            {launcher.installed && launcher.signedIn === false && (
              <span className="ml-auto truncate text-[11px] text-amber-600" data-terminal-launcher-signed-out>{launcherFixLine(launcher)}</span>
            )}
          </button>
        ))}
        {launchers.some((launcher) => !launcher.installed) && (
          <ul className="mt-2 space-y-0.5 text-[11px] text-muted-foreground" data-terminal-install-hints>
            {launchers.filter((launcher) => !launcher.installed).map((launcher) => (
              <li key={launcher.id} className="truncate" title={launcher.install}>
                Install {launcher.label}: <code className="font-mono">{launcher.install}</code>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
