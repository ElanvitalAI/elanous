import { Bookmark, BookOpen, GitBranch, Hash, LayoutGrid, MessageSquare, Palette, Settings, TerminalSquare, type LucideIcon } from 'lucide-react';

export type NavGroupId = 'talk' | 'rooms' | 'work' | 'make' | 'files' | 'settings';
export type NavVisibility = 'public' | 'labs' | 'hidden';

export interface SidebarNavItem {
  href: string;
  group?: NavGroupId;
  label: string;
  hint: string;
  icon: LucideIcon;
  visibility?: NavVisibility;
  activeAlso?: readonly string[];
}

export const NAV_GROUPS: readonly { id: NavGroupId; label: string; icon: LucideIcon; bottomTab: boolean }[] = [
  { id: 'talk', label: 'Chat', icon: MessageSquare, bottomTab: true },
  // ROOMS-PWA-VIEW (12-04 00:06 «네 보이게») — its own tab, so «Chat» stays one tap to Chat.
  { id: 'rooms', label: 'Rooms', icon: Hash, bottomTab: true },
  { id: 'work', label: 'Runs', icon: GitBranch, bottomTab: true },
  { id: 'make', label: 'Build', icon: TerminalSquare, bottomTab: true },
  { id: 'files', label: 'Files', icon: BookOpen, bottomTab: false },
  { id: 'settings', label: 'Settings', icon: Settings, bottomTab: false },
];

export const SIDEBAR_NAV_ITEMS: readonly SidebarNavItem[] = [
  { group: 'talk', href: '/chat', label: 'Chat', hint: 'Chat (streaming · multimodal · mic)', icon: MessageSquare },
  { group: 'rooms', href: '/rooms', label: 'Rooms', hint: 'Rooms — members of your space and invited agents (@codex · @claude)', icon: Hash },
  { group: 'files', href: '/saved', label: 'Saved things', hint: 'Saved — articles, videos, posts, memos and pictures you keep', icon: Bookmark },
  { group: 'work', href: '/live-run', label: 'Run view', hint: 'One harness run as it happens — nodes and edges (live · replay)', icon: GitBranch },
  { group: 'work', href: '/board', label: 'My board', hint: 'Progress and briefings for your own apps', icon: LayoutGrid },
  { group: 'make', href: '/term', label: 'Terminal', hint: 'Terminal + agent dock', icon: TerminalSquare },
  { group: 'make', href: '/editor', label: 'Graphs', hint: 'Write and edit graphs — work nodes · run-step nodes', icon: GitBranch },
  { group: 'make', href: '/apps', label: 'Apps', hint: 'Find and run apps', icon: LayoutGrid },
  { group: 'make', href: '/design', label: 'Design', hint: 'Design — start in words, recent projects, Check', icon: Palette },
  { group: 'files', href: '/vault', label: 'Obsidian notes', hint: 'Vault — Obsidian notes (browse · edit · search · graph)', icon: BookOpen },
  { group: 'files', href: '/voice-notes', label: 'Voice notes', hint: 'Recordings by date · folders · export', icon: BookOpen },
  { group: 'settings', href: '/settings', label: 'Settings', hint: 'Environment + provider + theme', icon: Settings },
  { group: 'settings', href: '/credentials', label: 'Credentials', hint: 'Credential slots in the Nexus vault', icon: Settings },
] as const;
