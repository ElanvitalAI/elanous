// CHAT-PAGE-OPENS-IN-BROWSER — the page of a card in a browser tab: Elanous's own browser in the desktop app, a new tab on the web.
// Pressing again shows the page as it is now in the same tab.
import { useRef, useState } from 'react';
import { useOptionalDaemon } from '@/components/providers/DaemonProvider';
import { isDesktopUserAgent } from '@/lib/desktop-menu-tree';
import { withOwnFiles } from '@/lib/made-page';
import { openInBrowserHref } from '@/lib/rich-widgets';
import type { OwnFiles } from '@/components/goal/MadeFileView';

export interface PageTab { readonly open: () => Promise<void>; readonly failed: boolean }

/** null: there is no app to hand the page to (a page shown without one keeps «Save as a file»). */
export function useMadePageTab(load: () => Promise<Response>, own?: { page: string; read: OwnFiles }): PageTab | null {
  const daemon = useOptionalDaemon();
  const at = useRef<string | undefined>(undefined);
  const tab = useRef<Window | null>(null);
  const [failed, setFailed] = useState(false);
  if (!daemon) return null;
  const open = async (): Promise<void> => {
    setFailed(false);
    const desktop = isDesktopUserAgent(navigator.userAgent);
    // A browser lets a tab open only while the press is fresh, so on the web it opens first and gets its page after.
    if (!desktop) {
      if (!tab.current || tab.current.closed) { tab.current = window.open('', '_blank'); if (tab.current) tab.current.opener = null; }
      else tab.current.focus();
    }
    try {
      const html = await (await load()).text();
      const answer = await daemon.client.fetchResponse('/v1/made-pages', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ html: own ? await withOwnFiles(html, own.page, own.read) : html, at: at.current }) });
      if (!answer.ok) throw new Error(String(answer.status));
      const { path } = await answer.json() as { path: string };
      const url = new URL(path, answer.url).href;
      at.current = path;
      if (desktop) window.open(`${openInBrowserHref(url, true)}&tab=own`, '_blank');
      else if (tab.current) tab.current.location.replace(url);
      else throw new Error('no-tab');
    } catch {
      if (!desktop && at.current === undefined) { tab.current?.close(); tab.current = null; }
      setFailed(true);
    }
  };
  return { open, failed };
}
