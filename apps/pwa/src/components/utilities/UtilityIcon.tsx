import { FileText, Folder, Globe, Inbox, Mic, NotebookPen, Sparkles, Wrench, type LucideIcon } from 'lucide-react';
import type { UtilityIcon as UtilityIconWord } from '../../../../../src/maturity/desktop-utilities';

/** One icon per registry icon word (src/maturity/desktop-utilities.ts UTILITY_ICONS). */
export const UTILITY_ICON: Record<UtilityIconWord, LucideIcon> = {
  inbox: Inbox,
  notebook: NotebookPen,
  folder: Folder,
  globe: Globe,
  sparkles: Sparkles,
  wrench: Wrench,
  'file-text': FileText,
  mic: Mic,
};
