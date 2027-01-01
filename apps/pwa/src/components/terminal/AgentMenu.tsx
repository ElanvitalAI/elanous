'use client';

// DESKTOP-AGENT-DROPDOWN (대표 12-06 16:1x «새 터미널을 띄울 때 아이콘이 있는 드롭다운 메뉴가 클릭하자마자 보이고 고르면 바로 뜨게») —
// the agent menu under «New terminal»: open on the first click (the policy's launchers at once; the daemon's installed /
// signed-in answer fills in when it arrives), one click / 1–5 / ⏎ (the last pick) starts that agent in a new pane, Esc or a
// click outside closes. Not installed = greyed with one «Install …» line. t3 code's own pickers (ProviderModelPicker ·
// RightPanelTabs «Open a surface» · OpenInPicker) were the reference — see DESKTOP-SHELL-REDESIGN §5e.
import { useEffect, useRef } from 'react';
import { LauncherIcon } from '@/components/terminal/LauncherIcon';
import { launcherLine, useWords } from '@/lib/screen-words';
import { sshLauncher } from '../../../../../src/maturity/ssh-launchers';
import { menuKeyPick, numberedLaunchers, type DesktopTerminalLauncherStatus } from '@/lib/terminal-pane-tree';

export function AgentMenu({ launchers: all, defaultId, onPick, onClose, label = 'New terminal with' }: {
  launchers: readonly DesktopTerminalLauncherStatus[];
  defaultId: string | null;
  onPick: (id: string) => void;
  onClose: () => void;
  label?: string;
}) {
  const t = useWords();
  // The other computers are in the new pane's own list; here only the one Enter would open.
  const local = numberedLaunchers(all.filter((launcher) => !sshLauncher(launcher.id)));
  const launchers = [...local, ...all.filter((launcher) => sshLauncher(launcher.id)).map((launcher) => ({ ...launcher, key: '' }))];
  const shown = launchers.filter((launcher) => !sshLauncher(launcher.id) || launcher.id === defaultId);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { ref.current?.focus?.(); }, []);
  useEffect(() => {
    if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return undefined;
    // The menu's wrapper holds its trigger button too: a press there is the trigger's own toggle, not «outside».
    const outside = (event: MouseEvent): void => {
      const holder = ref.current?.parentElement ?? ref.current;
      if (holder && !holder.contains(event.target as Node)) onClose();
    };
    document.addEventListener('mousedown', outside);
    return () => document.removeEventListener('mousedown', outside);
  }, [onClose]);
  return (
    <div
      ref={ref}
      role="menu"
      aria-label={t(label)}
      tabIndex={-1}
      data-agent-menu
      onKeyDown={(event) => {
        if (event.key === 'Escape') { event.preventDefault(); onClose(); return; }
        if (event.metaKey || event.ctrlKey || event.altKey) return;
        const id = menuKeyPick(launchers, event.key, defaultId);
        if (!id) return;
        event.preventDefault();
        onPick(id);
      }}
      className="absolute left-0 right-0 top-full z-40 mt-1 rounded-lg border border-border bg-background p-1 shadow-lg outline-none"
    >
      {shown.map((launcher) => (
        <button
          key={launcher.id}
          type="button"
          role="menuitem"
          disabled={!launcher.installed}
          onClick={() => onPick(launcher.id)}
          data-agent-menu-item={launcher.id}
          data-agent-menu-default={launcher.id === defaultId ? 'true' : undefined}
          title={launcherLine(launcher, t) ?? t('Run {name} in a new pane', { name: launcher.command || t('a shell') })}
          className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted disabled:cursor-not-allowed disabled:opacity-45 ${launcher.id === defaultId ? 'bg-primary/5' : ''}`}
        >
          <LauncherIcon name={launcher.icon} />
          <span className="font-medium">{launcher.label}</span>
          {!launcher.installed && <span className="truncate text-[11px] text-muted-foreground" title={launcher.install}>{t('Install: {line}', { line: launcher.install ?? '' })}</span>}
          {launcher.installed && launcher.signedIn === false && <span className="truncate text-[11px] text-amber-600">{launcherLine(launcher, t)}</span>}
          <span className="ml-auto flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground">
            {launcher.id === defaultId && <span>⏎</span>}
            {launcher.key && <kbd className="rounded border border-border px-1 font-mono">{launcher.key}</kbd>}
          </span>
        </button>
      ))}
    </div>
  );
}
