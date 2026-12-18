import { capsRows, detectWinNativeMode, winNativeCaps } from '../platform/win-native-caps.js';
import { detectLocale } from '../expression/locale.js';

const STRINGS = {
  en: {
    backup: 'No vault backup recorded for this version. DPAPI binds the vault to this Windows profile.',
    summary: (count: number) => `${count} capabilities need WSL. Turn on WSL for every feature.`,
    unavailable: 'Windows native capability ledger unavailable',
  },
  ko: {
    backup: '금고 백업 없음(현재 버전 기준) · DPAPI 금고는 이 Windows 프로필에만 묶입니다.',
    summary: (count: number) => `${count}개 기능에 WSL 이 필요합니다. WSL 을 켜면 전체 기능을 쓸 수 있습니다.`,
    unavailable: 'Windows 네이티브 능력 원장을 읽을 수 없습니다',
  },
} as const;

export function doctorWinNativeCaps(options: Parameters<typeof detectWinNativeMode>[0]) {
  if (!detectWinNativeMode(options)) return;
  const env = options?.env ?? process.env;
  const strings = STRINGS[detectLocale(env) === 'ko' ? 'ko' : 'en'];
  try {
    const rows = capsRows(winNativeCaps(options));
    const summary = strings.summary(rows.filter((row) => row.status === 'needs-wsl').length);
    const vault = rows.findIndex(row => row.id === 'vault');
    // The vault backend brings a large dependency graph; only native Windows
    // with a vault row needs to inspect its backup state.
    if (vault < 0) return { rows, line: summary };
    const { needsDpapiBackup } = require('../nexus/config/secrets/file-backend.js') as typeof import('../nexus/config/secrets/file-backend.js');
    if (!needsDpapiBackup()) return { rows, line: summary };
    const command = 'eln secret backup push --url <url> --session-file <session> --identity-file <identity>';
    rows.splice(vault + 1, 0, { id: 'vault-backup', status: 'limited', evidence: strings.backup, unlock: command });
    return { rows, line: [summary, strings.backup + ' ' + command].join('\n') };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { error: detail, line: `${strings.unavailable} (${detail})` };
  }
}
