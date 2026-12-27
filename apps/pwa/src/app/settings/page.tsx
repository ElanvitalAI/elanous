'use client';

import { SettingsPanel } from '@/components/settings/SettingsPanel';
import { DesktopAdvancedCard } from '@/components/settings/DesktopAdvancedCard';
import { ScreenCommandCard } from '@/components/settings/ScreenCommandCard';
import { DesktopAccountCard } from '@/components/settings/DesktopAccountCard';
import { UiScaleCard } from '@/components/settings/UiScaleCard';
import { StageEffectsCard } from '@/components/settings/StageEffectsCard';
import { PwaRolePicker } from '@/components/shell/PwaRolePicker';
import { DesktopViewCard } from '@/components/settings/DesktopViewCard';
import { SkydivePermissionsCard } from '@/components/settings/SkydivePermissionsPage';

export default function SettingsPage() {
  return (
    <>
      <div className="mx-auto max-w-2xl space-y-3 px-6 pt-6"><SkydivePermissionsCard /><DesktopAccountCard /><DesktopViewCard /><UiScaleCard /><DesktopAdvancedCard /><ScreenCommandCard /><StageEffectsCard /><PwaRolePicker /></div>
      <SettingsPanel />
    </>
  );
}
