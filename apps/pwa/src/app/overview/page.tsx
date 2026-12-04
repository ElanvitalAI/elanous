'use client';

// DESKTOP-OVERVIEW-GRID — the desktop window opens here (graphs/policies/desktop-menu-tree.yaml default_route): every terminal
// pane and chat across projects, a «Needs you» strip on top, the Elans after.
import { DesktopOverview } from '@/components/overview/DesktopOverview';

export default function OverviewPage() {
  return <DesktopOverview />;
}
