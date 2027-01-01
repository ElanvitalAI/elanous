// WIN-NATIVE-FALLBACK · limited mode (대표 12-14 17:0x «WSL 불가 시 네이티브 = 제한 모드로 진행»).
// S: the standard Windows road is WSL. On a PC where WSL is blocked by an outside cause (CPU virtualization, the Windows
//    edition/build, a company policy) the desktop first run installs Elanous on Windows itself (first-run-win-native.ts).
// C: that daemon runs without the Linux side — some Elanous features need WSL (the bodies the WSL kit installs in Ubuntu,
//    a POSIX shell for the web terminal). Opening them there would end in an error.
// A: the daemon says it runs in limited mode (/v1/health `limitedMode`, the reasons the desktop gave it); every screen shows
//    one banner «Limited mode — WSL required for full functionality · [How]» with a guide for the reason; the WSL-only screens show
//    «WSL required» instead of their content. Everything else — and Codex / Claude on Windows — works as usual.
// Pure table, no import: the daemon (src/nexus/api/health.ts), the desktop and the PWA (static export) share it.

export type LimitedModeLocale = 'en' | 'ko';

/** What the daemon reports: why WSL is not used (check.json `blocked` codes, or `native` when nobody said). */
export interface LimitedMode {
  reasons: string[];
  /** null means the daemon could not verify any route against the ledger. */
  needsWslRoutes?: readonly string[] | null;
  /** Blocked capability IDs from health, including action-only features without a route. */
  needsWslCapabilities?: readonly string[];
}

/** The environment variable the desktop starts the Windows daemon with (comma-separated codes). */
export const WSL_SETUP_URL = 'elanous://wsl-setup';

export const LIMITED_MODE_ENV = 'ELANOUS_WINDOWS_LIMITED_REASONS';

const REASON = /^[a-z][a-z0-9-]{0,31}$/;

/** The daemon's own verdict: a Nexus running on Windows itself (not inside WSL) is the limited mode. */
export function limitedModeOf(platform: string, env: Readonly<Record<string, string | undefined>>): LimitedMode | null {
  if (platform !== 'win32') return null;
  const reasons = (env[LIMITED_MODE_ENV] ?? '').split(',').map((r) => r.trim()).filter((r) => REASON.test(r));
  return { reasons: reasons.length ? [...new Set(reasons)] : ['native'] };
}

/** `limitedMode` of a /v1/health body, or null (an older daemon, macOS, Linux, WSL). */
export function limitedModeFromHealth(body: unknown): LimitedMode | null {
  const lm = (body as { limitedMode?: { reasons?: unknown; needsWslRoutes?: unknown; winNativeCaps?: unknown } } | null)?.limitedMode;
  if (!lm || typeof lm !== 'object' || !Array.isArray(lm.reasons)) return null;
  const reasons = lm.reasons.filter((r): r is string => typeof r === 'string' && REASON.test(r));
  const routes = lm.needsWslRoutes;
  // Only a verified empty set can remove the gate. Keep legacy and unreadable ledgers guarded.
  if (Array.isArray(routes) && !routes.length && Array.isArray(lm.winNativeCaps)
    && lm.winNativeCaps.length > 0 && lm.winNativeCaps.every(row => row?.status === 'ok' || row?.status === 'limited')) return null;
  return {
    reasons: reasons.length ? reasons : ['native'],
    ...(Array.isArray(lm.winNativeCaps) ? {
      needsWslCapabilities: lm.winNativeCaps.flatMap((row: { id?: unknown; status?: unknown } | null) =>
        row?.status === 'needs-wsl' && typeof row.id === 'string' ? [row.id] : []),
    } : {}),
    ...(routes === undefined ? {} : {
      needsWslRoutes: Array.isArray(routes) && routes.every((route) => typeof route === 'string') ? routes : null,
    }),
  };
}

/**
 * The screens that need the Linux side. Agents, live runs and the copilot drive the bodies (codex · agy · Claude Code) the WSL
 * kit installs inside Ubuntu (scripts/windows-setup.ps1 step 5) — the Windows install has none. The web terminal needs a POSIX
 * shell (src/platform/default-shell.ts: Git Bash on Windows). The next track (DESKTOP-WIN-NATIVE) moves screens off this
 * list as they work on Windows itself.
 */
export const WSL_REQUIRED_ROUTES: readonly string[] = ['/agents', '/live-run', '/live-run/adaptive', '/copilot', '/term'];

/** Does this page need WSL (trailing slash and query ignored)? */
export function needsWsl(pathname: string, routes: readonly string[] | null = WSL_REQUIRED_ROUTES): boolean {
  const path = (pathname.split(/[?#]/, 1)[0] ?? '').replace(/\/+$/, '') || '/';
  return routes === null || routes.includes(path);
}

/** How to turn WSL on, by reason (Microsoft's own pages — they follow the reader's language). */
const GUIDE: Readonly<Record<string, string>> = {
  virtualization: 'https://support.microsoft.com/windows/enable-virtualization-on-windows-c5578302-6e43-4b4b-a449-8ced115f58e1',
  build: 'https://support.microsoft.com/windows/update-windows-3c5ae7fc-9fb6-9af1-1984-b5e0412c556a',
  policy: 'https://learn.microsoft.com/windows/wsl/enterprise',
};
const GUIDE_DEFAULT = 'https://learn.microsoft.com/windows/wsl/install';

/** Own keys only: a reason such as `constructor` passes the code pattern but must never reach Object.prototype (review). */
const own = <T>(table: Readonly<Record<string, T>>, key: string): T | undefined =>
  Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined;

/** The guide for the first reason that has one (else Microsoft's «Install WSL»). */
export function limitedModeGuide(mode: LimitedMode): string {
  for (const r of mode.reasons) { const g = own(GUIDE, r); if (g) return g; }
  return GUIDE_DEFAULT;
}

const STRINGS = {
  en: {
    banner: 'Limited mode — WSL required for full functionality',
    how: 'How to turn it on',
    setup: 'Open WSL settings',
    setupHint: 'In the desktop app, open File › Linux side (WSL)…',
    needsTitle: 'WSL required',
    needsBody: 'This part of Elanous runs in WSL (Linux on Windows). Everything else works as usual — Codex and Claude on Windows too.',
    reason: {
      virtualization: 'CPU virtualization is off in the BIOS/UEFI.',
      build: 'This Windows is too old for WSL 2.',
      policy: 'A company policy turns WSL off.',
      native: 'Elanous runs on Windows itself.',
    },
  },
  ko: {
    banner: '제한 모드 — WSL 을 켜면 전체 기능',
    how: '켜는 법',
    setup: 'WSL 설정 열기',
    setupHint: '데스크톱 앱에서 File › Linux side (WSL)… 메뉴를 여세요.',
    needsTitle: 'WSL 필요',
    needsBody: '이 기능은 WSL(Windows 안의 리눅스)에서 돕니다. 나머지 기능은 그대로 쓸 수 있습니다 — Windows 의 Codex·Claude 도요.',
    reason: {
      virtualization: 'BIOS/UEFI 에서 CPU 가상화가 꺼져 있습니다.',
      build: '이 Windows 는 WSL 2 를 쓰기에 오래된 버전입니다.',
      policy: '회사 정책이 WSL 을 막고 있습니다.',
      native: '엘라누스가 Windows 위에서 직접 돌고 있습니다.',
    },
  },
} as const;

/** ko for a Korean locale tag, else en. */
export function limitedModeLocale(tag: string | null | undefined): LimitedModeLocale {
  return (tag ?? '').trim().toLowerCase().split(/[-_]/u)[0] === 'ko' ? 'ko' : 'en';
}

/** The words of the banner and the «WSL required» card for this mode and locale. */
export function limitedModeText(mode: LimitedMode, locale: string | null | undefined) {
  const t = STRINGS[limitedModeLocale(locale)];
  const reasons = t.reason as Readonly<Record<string, string>>;
  const why = mode.reasons.map((r) => own(reasons, r)).filter((w): w is string => typeof w === 'string')[0] ?? reasons.native!;
  return { banner: t.banner, how: t.how, setup: t.setup, setupHint: t.setupHint, why, guide: limitedModeGuide(mode), needsTitle: t.needsTitle, needsBody: t.needsBody };
}

/** A WSL-only screen while the daemon does not answer (its limited mode unknown): held, with [Try again]. */
export function limitedModeUnreachableText(locale: string | null | undefined): { body: string; retry: string } {
  return limitedModeLocale(locale) === 'ko'
    ? { body: '엘라누스가 응답하지 않아 이 화면을 열 수 있는지 아직 모릅니다.', retry: '다시 시도' }
    : { body: 'Elanous is not answering, so it is not known yet whether this screen can open.', retry: 'Try again' };
}

const WINDOWS_SETUP = {
  en: {
    incomplete: 'WSL setup is incomplete.', resume: 'Continue WSL setup',
    install: 'Install Elanous on Windows', ready: 'Ready on Windows', optional: 'WSL is optional',
    message: 'This feature requires WSL.', detail: 'Installation is optional. Windows may ask for administrator approval and restart. Other features will keep working.',
    accept: 'Set up WSL', decline: 'Not now',
    diskFull: 'There is not enough room on this PC\'s disk. Free a few gigabytes, then try again. Your chats and files are unchanged.',
  },
  ko: {
    incomplete: 'WSL 설치가 끝나지 않았습니다.', resume: 'WSL 설치 이어서',
    install: 'Windows에 엘라누스 설치', ready: 'Windows에서 사용 준비 완료', optional: 'WSL은 선택 사항입니다',
    message: '이 기능은 WSL이 필요합니다.', detail: '설치는 선택 사항입니다. 관리자 승인과 재부팅이 필요할 수 있습니다. 나머지 기능은 계속 사용할 수 있습니다.',
    accept: 'WSL 설치 설정', decline: '나중에',
    diskFull: '이 PC의 디스크 공간이 부족합니다. 몇 GB를 비운 뒤 다시 시도하세요. 대화와 파일은 그대로 있습니다.',
  },
};

export function windowsSetupText(locale?: string) {
  return WINDOWS_SETUP[limitedModeLocale(locale)];
}

export async function chooseIncompleteWslSetup(locale: string | undefined, ask: (options: {
  type: 'info'; title: string; message: string; detail: string; buttons: string[]; defaultId: number; cancelId: number;
}) => Promise<{ response: number }>) {
  const t = windowsSetupText(locale);
  const { response } = await ask({
    type: 'info', title: 'Elanous', message: t.incomplete, detail: t.optional,
    buttons: [t.resume, t.install, t.decline], defaultId: 0, cancelId: 2,
  });
  return response === 0 ? 'resume' : response === 1 ? 'native' : 'later';
}

export type WindowsSetupDialog = Parameters<typeof chooseIncompleteWslSetup>[1];

export async function offerWslAddition(text: { title: string; detail: string; now: string; later: string }, ask: WindowsSetupDialog) {
  const { response } = await ask({
    type: 'info', title: 'Elanous', message: text.title, detail: text.detail,
    buttons: [text.now, text.later], defaultId: 1, cancelId: 1,
  });
  return response === 0;
}
