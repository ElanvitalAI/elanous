// CHAT-PLACE-PANEL — «Folder of this chat»: one closed line at the foot of a project chat. Pressed, it shows the folder's
// address and how many messages there are. A chat without a folder shows nothing at all. The service's `running` only means
// «changed in the last ten minutes», and the chat above shows an answer being written: neither is repeated here.
'use client';

import { useEffect, useState } from 'react';
import { SessionsStoreApi, type ChatPlaceView } from '@/lib/sessions-store-api';
import type { DaemonClient } from '@/lib/daemon-client';
import { samePane } from '@/lib/desktop-work-embed';
import { useWords } from '@/lib/screen-words';

export interface ChatPlacePanelProps {
  sessionId: string | null;
  client: DaemonClient;
  projectId?: string | null;
  /** Asked again whenever this changes: a new chat has its record only after the first message. */
  turn?: boolean;
  onOpenFolder?: () => void;
}

const nameOf = (folder: string) => folder.split(/[\\/]/u).filter(Boolean).at(-1) ?? folder;

export function ChatPlacePanel({ sessionId, client, projectId, turn = false, onOpenFolder }: ChatPlacePanelProps) {
  const t = useWords();
  const [place, setPlace] = useState<{ session: string; view: ChatPlaceView } | null>(null);

  useEffect(() => {
    if (!sessionId) return;
    let live = true;
    const show = (view: ChatPlaceView | null) => { if (live) setPlace(view ? { session: sessionId, view } : null); };
    void new SessionsStoreApi(client).place(sessionId)
      .then((r) => show(r.ok && r.place ? r.place : null))
      .catch(() => show(null));
    return () => { live = false; };
  }, [client, sessionId, turn]);

  const view = place && place.session === sessionId ? place.view : null;
  if (!view?.folder) return null;

  const openFolder = () => {
    if (onOpenFolder) { onOpenFolder(); return; }
    if (projectId && typeof window !== 'undefined') window.location.assign(samePane(`/app/project/?id=${encodeURIComponent(projectId)}`));
  };

  return (
    <details data-place-panel="1" className="w-full shrink-0 border-t border-border bg-muted/20 px-3 py-1 text-xs text-muted-foreground">
      <summary className="cursor-pointer truncate">{t('Folder of this chat')} · {nameOf(view.folder)}</summary>
      <div className="space-y-0.5 py-1 pl-4">
        <button type="button" data-place-line="folder" title={t('Open the project')} onClick={openFolder}
          className="block max-w-full truncate rounded text-left font-mono hover:underline">{view.folder}</button>
        <p data-place-line="messages">{t('{count} messages', { count: view.results })}</p>
      </div>
    </details>
  );
}
