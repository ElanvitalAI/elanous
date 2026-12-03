'use client';

// DESKTOP-MENU-TREE-V1 — Settings → Advanced (desktop window only): brings back what the desktop hides from a normal user
// (Terminal, Graph, Runs and the other rail items · the live-session strip · camera · microphone · the approvals bar ·
// operational sessions in Chats). The list is graphs/policies/desktop-menu-tree.yaml (every entry with visible: false).
import { useDesktopShell, writeDesktopAdvanced } from '@/lib/desktop-menu-tree';

export function DesktopAdvancedCard() {
  const shell = useDesktopShell();
  if (!shell.desktop) return null;
  return (
    <section aria-label="Advanced" data-elanous-desktop-advanced className="rounded border border-border bg-card p-4">
      <h2 className="text-sm font-semibold">Advanced</h2>
      <label className="mt-2 flex items-start gap-2 text-sm">
        <input type="checkbox" checked={shell.advanced} onChange={(event) => writeDesktopAdvanced(event.target.checked)} className="mt-1" />
        <span>
          Show advanced and admin tools
          <span className="mt-0.5 block text-xs text-muted-foreground">
            Terminal, graphs, runs, live sessions, camera, microphone, pending approvals and operational sessions. Some of these are still being verified on desktop.
          </span>
        </span>
      </label>
    </section>
  );
}
