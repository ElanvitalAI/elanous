'use client';

// T1.B — Advanced setup map (NEXUS native vs wizard 분업 안내).
//
// NEXUS path 사용자가 wizard 영역 존재 + 셋업 위치를 한눈에 파악하도록
// SettingsPanel 하단에 read-only table. Hard-coded snapshot — v2 (ROADMAP
// §9.1) 에서 dynamic detection (실제 cfg/NEXUS state read) 으로 ✓/◯
// 반응형 전환.
//
// 이 카드는 PR T1.A 의 WelcomeCard hint 다음 layer — welcome 1회 dismiss
// 이후에도 영구 reference 로 살아남음.

import { useWords } from '@/lib/screen-words';
import { SettingsCard } from './SettingsCard';

interface SetupRow {
  area: string;
  status: string;
  location: string;
  cmd?: string;
}

const ROWS: ReadonlyArray<SetupRow> = [
  { area: 'Chat AI', status: 'Here', location: 'Settings → AI' },
  { area: 'Telegram bot token', status: 'Here', location: 'Settings → Connections' },
  { area: 'Discord bot token', status: 'Here', location: 'Settings → Connections' },
  { area: 'Telegram allowlist', status: 'In the terminal', location: 'Setup', cmd: 'elanous legacy → /setup' },
  { area: 'Discord guild · voice', status: 'In the terminal', location: 'Setup', cmd: 'elanous legacy → /setup' },
  { area: 'Start with the computer', status: 'In the terminal', location: 'Command', cmd: 'elanous nexus install --launchd' },
];

export function AdvancedSetupMap() {
  const t = useWords();
  return (
    <SettingsCard data-testid="advanced-setup-map" title={t('Where each thing is set up')} lead={t('Most of it is on this page. A few things are still set up in the terminal.')}>
      <table className="w-full text-left text-xs">
        <thead>
          <tr className="border-b border-border text-muted-foreground">
            <th className="py-1 pr-2 font-medium">{t('What')}</th>
            <th className="py-1 pr-2 font-medium">{t('Where')}</th>
            <th className="py-1 font-medium">{t('How')}</th>
          </tr>
        </thead>
        <tbody>
          {ROWS.map((row) => (
            <tr
              key={row.area}
              data-testid={`advanced-setup-row-${row.area}`}
              className="border-b border-border/50 last:border-0"
            >
              <td className="py-1.5 pr-2 font-medium">{t(row.area)}</td>
              <td className="py-1.5 pr-2">{t(row.status)}</td>
              <td className="py-1.5 text-muted-foreground">
                {row.cmd ? <code className="rounded bg-muted px-1 py-0.5 font-mono text-[11px]">{row.cmd}</code> : t(row.location)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </SettingsCard>
  );
}
