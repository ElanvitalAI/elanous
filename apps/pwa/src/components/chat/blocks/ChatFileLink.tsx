'use client';

import { useState, type ReactNode } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { canShow, MadeFileView } from '@/components/goal/MadeFileView';
import { chatFileAddress, chatFileName, saveChatFile } from '@/lib/chat-file';
import { useWords } from '@/lib/screen-words';

/** CHAT-FILE-OPENS — a file of this chat: pressed, it is shown over the window with «save»; what cannot be shown is saved. */
export function ChatFileLink({ place, children }: { place: string; children?: ReactNode }) {
  const t = useWords();
  const { client, sessionId } = useDaemon();
  const [shown, setShown] = useState<Blob | null>(null);
  const [no, setNo] = useState('');
  const [busy, setBusy] = useState(false);
  const name = chatFileName(place);
  const open = async (): Promise<void> => {
    setBusy(true); setNo('');
    try {
      const answer = await client.fetchResponse(chatFileAddress(sessionId ?? '', place));
      if (!answer.ok) { setNo(t(answer.status === 403 ? 'This file is not one of this chat, so it opens only on the computer: {place}' : 'This file is no longer on the computer.', { place })); return; }
      const blob = await answer.blob();
      if (canShow(name, blob.type)) setShown(blob); else await saveChatFile(name, blob);
    } catch { setNo(t('That did not work. Try again in a moment.')); } finally { setBusy(false); }
  };
  return <>
    <button type="button" data-elanous-chat-file={name} disabled={busy} onClick={() => void open()} className="break-all text-left font-medium text-link hover:underline disabled:opacity-50">{children ?? name}</button>
    {no && <span role="alert" className="ml-2 break-all text-xs text-muted-foreground">{no}</span>}
    {shown && <MadeFileView name={name} load={async () => new Response(shown, { headers: { 'content-type': shown.type } })} onSave={() => void saveChatFile(name, shown)} onClose={() => setShown(null)} />}
  </>;
}
