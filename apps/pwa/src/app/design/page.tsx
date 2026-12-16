'use client';

// DESIGN-RAIL-HOME — rail 🎨 Design → the Design home (ED1 · Figma xq2JyLt9 24:2). Check is the next tab (/design-check).
import { DesignHome } from '@/components/design/DesignHome';
import { DesignTabs } from '@/components/design/DesignTabs';

export default function DesignPage() {
  return (
    <div>
      <DesignTabs active="canvas" />
      <DesignHome />
    </div>
  );
}
