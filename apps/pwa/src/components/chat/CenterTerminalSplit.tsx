'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { ChatConversationList } from './ChatConversationList';
import { CellShell } from '@/components/cells/CellShell';
import { isDesktopUserAgent } from '@/lib/desktop-menu-tree';

export function CenterTerminalSplit({ desktopChat, webChat }: { desktopChat: ReactNode; webChat: ReactNode }) {
  const [desktop, setDesktop] = useState(false);
  useEffect(() => { setDesktop(typeof navigator !== 'undefined' && isDesktopUserAgent(navigator.userAgent)); }, []);
  if (!desktop) return <>{webChat}</>;
  return <CellShell desktopSpaces navigation={(mode) => <ChatConversationList desktopMode={mode} />}>{desktopChat}</CellShell>;
}
