import { Home, LayoutDashboard, LayoutGrid, Sparkles } from 'lucide-react';
import type { SidebarNavItem } from './sidebar-nav-menu';

/** DESKTOP-HOME-FIRST-SCREEN — rail items only the desktop window shows (its policy decides · a browser tab never lists them). */
export const DESKTOP_RAIL_EXTRA_ITEMS: readonly SidebarNavItem[] = [
  // DESKTOP-OVERVIEW-GRID — the first screen: every pane and chat across projects (Home stays, behind advanced).
  { group: 'talk', href: '/overview', label: 'Overview', hint: 'Every pane and chat across your projects', icon: LayoutDashboard },
  { group: 'talk', href: '/home', label: 'Home', hint: 'Home', icon: Home },
  // DESKTOP-HITL-CARD — Work on the desktop rail, with the «Needs you» badge (open decisions whose tier earns one).
  { group: 'work', href: '/work', label: 'Work', hint: 'Work', icon: LayoutGrid },
  // DESKTOP-COPILOT-VIEW — one goal and a folder, driven to done by the conductor (COPILOT-GOAL-CONDUCTOR).
  { group: 'work', href: '/copilot', label: 'Copilot', hint: 'Copilot — one goal, driven until every check passes', icon: Sparkles },
];
