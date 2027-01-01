'use client';

// /design-check = the rulebook/direction panel for people who build Elanous. No tab leads here (the CEO 12-28).
import { DesignCheckPanel } from '@/components/design/DesignCheckPanel';

export default function DesignCheckPage() {
  return (
    <div className="space-y-3">
      <DesignCheckPanel />
    </div>
  );
}
