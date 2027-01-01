'use client';

// DESKTOP-MENU-TREE-V1 — Settings → Advanced (desktop window only): brings back what the desktop hides from a normal user
// (Terminal, Graph, Runs and the other rail items · the live-session strip · camera · microphone · the approvals bar ·
// operational sessions in Chats). The list is graphs/policies/desktop-menu-tree.yaml (every entry with visible: false).
import { useWords } from '@/lib/screen-words';
import { SettingsCard } from './SettingsCard';
import { useDesktopShell, writeDesktopAdvanced } from '@/lib/desktop-menu-tree';

export function DesktopAdvancedCard() {
  const shell = useDesktopShell();
  const t = useWords();
  if (!shell.desktop) return null;
  return (
    <SettingsCard title={t('Hidden tools')} aria-label={t('Advanced')} data-elanous-desktop-advanced>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" checked={shell.advanced} onChange={(event) => writeDesktopAdvanced(event.target.checked)} />
        <span>
          {t('Show advanced and admin tools')}
          <span className="mt-0.5 block text-xs text-muted-foreground">
            {t('Terminal, graphs, runs, live sessions, camera, microphone, pending approvals and operational sessions. Some of these are still being verified on desktop.')}
          </span>
        </span>
      </label>
    </SettingsCard>
  );
}
