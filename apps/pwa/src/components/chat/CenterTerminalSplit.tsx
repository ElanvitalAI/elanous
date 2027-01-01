'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { ChatConversationList } from './ChatConversationList';
import { CellShell } from '@/components/cells/CellShell';
import { useIsDesktopEmbed } from '@/components/work/DesktopArtifactActions';
import { isDesktopUserAgent } from '@/lib/desktop-menu-tree';

export function CenterTerminalSplit({ desktopChat, webChat }: { desktopChat: ReactNode; webChat: ReactNode }) {
  const [desktop, setDesktop] = useState(false);
  useEffect(() => { setDesktop(typeof navigator !== 'undefined' && isDesktopUserAgent(navigator.userAgent)); }, []);
  const embedded = useIsDesktopEmbed();
  if (!desktop) return <>{webChat}</>; // a phone's app too: it shows its list behind a door
  // A chat of this computer in a window of the desktop app of another one, beside that one's menu: the lists are there.
  if (embedded) return <>{desktopChat}</>;
  return <CellShell desktopSpaces navigation={(mode) => <ChatConversationList desktopMode={mode} />}>{desktopChat}</CellShell>;
}
