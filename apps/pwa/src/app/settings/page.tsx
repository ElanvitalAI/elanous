'use client';

import { SettingsPanel } from '@/components/settings/SettingsPanel';
import { DesktopAdvancedCard } from '@/components/settings/DesktopAdvancedCard';
import { StageEffectsCard } from '@/components/settings/StageEffectsCard';
import { PwaRolePicker } from '@/components/shell/PwaRolePicker';

export default function SettingsPage() {
  return (
    <>
      <div className="mx-auto max-w-2xl space-y-3 px-6 pt-6"><DesktopAdvancedCard /><StageEffectsCard /><PwaRolePicker /></div>
      <SettingsPanel />
    </>
  );
}
