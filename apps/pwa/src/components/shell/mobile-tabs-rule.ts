// CUSTOMER-A-REHEARSAL-1208 — when the phone bottom tab bar (Chat · Rooms · Runs · Build · More) is drawn. Compact width alone is not
// a phone: inside the desktop app the chat cell narrows when the Elan stage or the right panel opens, and the desktop has its
// own left rail — the phone tabs there were a second, wrong navigation on camera (mbpo rehearsal 2).
import { isDesktopUserAgent } from '@/lib/desktop-menu-tree';

export function showMobileBottomTabs(o: { compact: boolean; bareWebChat: boolean; userAgent: string }): boolean {
  return o.compact && !o.bareWebChat && !isDesktopUserAgent(o.userAgent);
}
