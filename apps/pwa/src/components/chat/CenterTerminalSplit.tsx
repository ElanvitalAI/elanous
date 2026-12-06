'use client';

// DESKTOP-PANELS-LAYOUT (대표 12-03 23:52) → DESKTOP-CHAT-AS-CELL (대표 12-06 12:5x · DESKTOP-SHELL-REDESIGN §4e ②) — the desktop
// window's centre. It used to be «the chat, with a terminal split below or beside it»; it is now cells: the chat is a cell
// like every terminal (components/cells/CellShell.tsx ← graphs/policies/desktop-layout.yaml). The old split's memory moves
// over on first load. A browser tab renders the chat unchanged.

import { useEffect, useState, type ReactNode } from 'react';
import { CellShell } from '@/components/cells/CellShell';
import { isDesktopUserAgent } from '@/lib/desktop-menu-tree';

export function CenterTerminalSplit({ children }: { children: ReactNode }) {
  const [desktop, setDesktop] = useState(false);
  useEffect(() => { setDesktop(typeof navigator !== 'undefined' && isDesktopUserAgent(navigator.userAgent)); }, []);
  if (!desktop) return <>{children}</>;
  return <CellShell>{children}</CellShell>;
}
