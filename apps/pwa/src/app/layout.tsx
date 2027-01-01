import type { Metadata, Viewport } from 'next';
import './pretendard.css';
import './globals.css';
import './phone-chat.css';
import { DaemonProvider } from '@/components/providers/DaemonProvider';
import { OperatorRoleDefault } from '@/components/providers/OperatorRoleDefault';
import { NexusClientProvider } from '@/components/providers/NexusClientProvider';
import { ThemeProvider } from '@/components/providers/ThemeProvider';
import { ToastProvider } from '@/components/providers/ToastProvider';
import { TooltipProvider } from '@/components/ui/tooltip';
import { AppShell } from '@/components/shell/AppShell';
import { TypedTextWatch } from '@/lib/unsaved-edit';
import { DeviceConnectGate } from '@/components/shell/DeviceConnectGate';
import { MaturityBanner } from '@/components/shell/MaturityBanner';
import { LimitedModeBanner, WslRequiredGate } from '@/components/shell/LimitedModeBanner';
import { ServiceWorkerRegister } from '@/components/providers/ServiceWorkerRegister';
import { PhoneFont } from '@/components/providers/PhoneFont';
import { NewBuildBanner } from '@/components/providers/NewBuildBanner';
import { BOOT_WATCH_SCRIPT } from '@/lib/boot-watch';
import { OUTSIDE_STORAGE_SCRIPT } from '@/lib/outside-storage';
import { PHONE_FONT_BOOT_SCRIPT } from '@/lib/phone-font';
import { UiScaleBoot } from '@/components/providers/UiScaleBoot';
import { FolderList } from '@/components/shell/FolderList';
import { RelayTrafficNotice } from '@/components/shell/RelayTrafficNotice';
import { PhoneDiaryWatch } from '@/components/diary/PhoneDiaryWatch';
import { PublicStudioBoundary } from '@/components/shell/PublicStudioBoundary';

// Paint the saved theme before React hydrates (DESKTOP-THEME-BRAND-POLISH) — unset (or the legacy daemon default) is the
// light theme; `elanous` («Match system») follows the OS. Mirrors resolveThemeAttribute in ThemeProvider.
const THEME_BOOT_SCRIPT = `try{var t=localStorage.getItem('elanous.pwa.theme');if(!t||(t==='catppuccin-mocha'&&localStorage.getItem('elanous.pwa.theme.explicit')!==t)){t='elanous-light'}else if(t==='selected:catppuccin-mocha'){t='catppuccin-mocha'}else if(t==='elanous'){t=matchMedia('(prefers-color-scheme: dark)').matches?'elanous-dark':'elanous-light'}document.documentElement.dataset.theme=t}catch(e){}`;

export const metadata: Metadata = {
  title: 'elanous',
  description: 'elanous — terminal · chat · live run · vault · settings · graph editor.',
  manifest: '/app/manifest.webmanifest',
  applicationName: 'elanous',
  // 대표 확정 아이콘 V6 «엘랑 소용돌이» — 원천 docs/brand/icon/ (2026-09-30)
  icons: {
    icon: [
      { url: '/app/icons/elanous-32.png', sizes: '32x32', type: 'image/png' },
      { url: '/app/icons/elanous-16.png', sizes: '16x16', type: 'image/png' },
    ],
    apple: [{ url: '/app/icons/elanous-180.png', sizes: '180x180', type: 'image/png' }],
  },
};

export const viewport: Viewport = {
  themeColor: '#fbfbfd',
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="ko" className="font-sans" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: OUTSIDE_STORAGE_SCRIPT }} />
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />
        <script dangerouslySetInnerHTML={{ __html: PHONE_FONT_BOOT_SCRIPT }} />
        <script dangerouslySetInnerHTML={{ __html: BOOT_WATCH_SCRIPT }} />
      </head>
      <body className="min-h-dvh bg-background text-foreground antialiased">
        <ServiceWorkerRegister />
        <NewBuildBanner />
        <PhoneFont />
        <UiScaleBoot />
        <TypedTextWatch />
        <PublicStudioBoundary app={<DaemonProvider>
          <PhoneDiaryWatch />
          {/* WEB-FIRST-CONNECT-ONBOARDING: nothing below asks the Nexus until this device is known to be connected. */}
          <DeviceConnectGate>
            <OperatorRoleDefault />
            <NexusClientProvider>
              <ThemeProvider>
                <TooltipProvider>
                  <ToastProvider>
                    <FolderList /><AppShell><RelayTrafficNotice /><LimitedModeBanner /><MaturityBanner /><WslRequiredGate>{children}</WslRequiredGate></AppShell>
                  </ToastProvider>
                </TooltipProvider>
              </ThemeProvider>
            </NexusClientProvider>
          </DeviceConnectGate>
        </DaemonProvider>}>
          {children}
        </PublicStudioBoundary>
      </body>
    </html>
  );
}
