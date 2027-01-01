'use client';

// SIGNUP-ONE-LOOK — Settings, first card (desktop window only): the account, the keys and My info live in the app's settings
// window, which only the File menu opened. The shell answers `elanous://settings/<section>` (apps/desktop/src/shell/app-window.ts).
import { useKorean } from '@/lib/screen-words';
import { useDesktopShell } from '@/lib/desktop-menu-tree';
import { SettingsCard } from './SettingsCard';

const TEXT = {
  en: { title: 'You', account: 'Account', accountWhat: 'Sign-in, my address, company', vault: 'Vault', vaultWhat: 'Keys and their backup', browser: 'My info', browserWhat: 'Name and address for forms', phone: 'Phone', phoneWhat: 'Connect a phone with a QR', updates: 'Updates', updatesWhat: 'Ask first or right away' },
  ko: { title: '내 것', account: '계정', accountWhat: '로그인, 내 주소, 회사', vault: '금고', vaultWhat: '키와 백업', browser: '내 정보', browserWhat: '양식에 채울 이름과 주소', phone: '휴대폰', phoneWhat: 'QR로 휴대폰 연결', updates: '업데이트', updatesWhat: '물어보기 또는 바로 하기' },
} as const;

export function DesktopAccountCard() {
  const shell = useDesktopShell();
  const locale = useKorean() ? 'ko' : 'en';
  if (!shell.desktop) return null;
  const t = TEXT[locale];
  return (
    <SettingsCard title={t.title} aria-label={t.title} data-el="desktop-account-card">
      <div className="grid gap-2 sm:grid-cols-2">
        {(['account', 'phone', 'vault', 'browser', 'updates'] as const).map((section) => (
          <button key={section} type="button" data-settings-section={section} onClick={() => { window.open(`elanous://settings/${section}`); }}
            className="rounded-lg border border-border px-3 py-2 text-left hover:bg-muted">
            <span className="block text-sm font-medium">{t[section]}</span>
            <span className="block text-xs text-muted-foreground">{t[`${section}What`]}</span>
          </button>
        ))}
      </div>
    </SettingsCard>
  );
}
