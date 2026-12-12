'use client';

// /design-check = the «Check» tab of Design (DESIGN-RAIL-HOME · 대표 12-12) — the rulebook/direction panel behind the tabs.
// It lives inside Design now, so there is no «back to App Studio» line: the tabs are the way back.
import { DesignCheckPanel } from '@/components/design/DesignCheckPanel';
import { DesignTabs } from '@/components/design/DesignTabs';

export default function DesignCheckPage() {
  return (
    <div className="space-y-3">
      <DesignTabs active="check" />
      <DesignCheckPanel />
    </div>
  );
}
