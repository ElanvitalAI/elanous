'use client';

import { useEffect, useState } from 'react';
import { CellShell } from '@/components/cells/CellShell';
import { ChatConversationList } from '@/components/chat/ChatConversationList';
import { ChatPanel } from '@/components/chat/ChatPanel';
import { termWorkbenchHref } from './pty-selection-url';

export default function TermPage() {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    window.history.replaceState(window.history.state, '', termWorkbenchHref(window.location.href));
    setReady(true);
  }, []);

  if (!ready) return null;
  return (
    <CellShell desktopSpaces navigation={(mode) => <ChatConversationList desktopMode={mode} />}>
      <div className="h-full overflow-hidden"><ChatPanel /></div>
    </CellShell>
  );
}
