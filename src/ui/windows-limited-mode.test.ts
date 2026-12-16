// WIN-NATIVE-FALLBACK · limited mode: who is in it, which screens need WSL, the words and the guide per reason.
import { expect, test } from 'bun:test';
import { needsWslRoutes, winNativeCaps } from '../platform/win-native-caps.js';
import { limitedModeFromHealth, limitedModeGuide, limitedModeOf, limitedModeText, needsWsl } from './windows-limited-mode.js';

test('only a daemon on Windows itself is in limited mode; the desktop names the reasons (junk dropped, none = native)', () => {
  expect(limitedModeOf('win32', { ELANOUS_WINDOWS_LIMITED_REASONS: 'virtualization,policy,virtualization' })).toEqual({ reasons: ['virtualization', 'policy'] });
  expect(limitedModeOf('win32', {})).toEqual({ reasons: ['native'] });
  expect(limitedModeOf('win32', { ELANOUS_WINDOWS_LIMITED_REASONS: 'Bad Code,$(x)' })).toEqual({ reasons: ['native'] });
  expect(limitedModeOf('linux', { ELANOUS_WINDOWS_LIMITED_REASONS: 'virtualization' })).toBeNull(); // WSL is Linux
  expect(limitedModeOf('darwin', {})).toBeNull();
  expect(limitedModeFromHealth({ ok: true, limitedMode: { reasons: ['build'] } })).toEqual({ reasons: ['build'] });
  expect(limitedModeFromHealth({ ok: true })).toBeNull();
  expect(limitedModeFromHealth(null)).toBeNull();
});

test('the WSL-only screens (bodies inside Ubuntu, a POSIX shell) — chat, home and settings stay open', () => {
  const routes = needsWslRoutes(winNativeCaps());
  expect(routes).toEqual([]);
  for (const p of ['/agents', '/live-run/', '/live-run/adaptive', '/copilot?goal=x', '/chat', '/home', '/settings', '/', '/vault', '/setup', '/term']) {
    expect(needsWsl(p, routes)).toBe(false);
  }
});

test('ko/en words and a guide per reason (Microsoft pages)', () => {
  expect(limitedModeText({ reasons: ['virtualization'] }, 'ko-KR')).toEqual({
    banner: '제한 모드 — WSL 을 켜면 전체 기능', how: '켜는 법', why: 'BIOS/UEFI 에서 CPU 가상화가 꺼져 있습니다.',
    setup: 'WSL 설정 열기', setupHint: '데스크톱 앱에서 File › Linux side (WSL)… 메뉴를 여세요.',
    guide: 'https://support.microsoft.com/windows/enable-virtualization-on-windows-c5578302-6e43-4b4b-a449-8ced115f58e1',
    needsTitle: 'WSL 필요', needsBody: '이 기능은 WSL(Windows 안의 리눅스)에서 돕니다. 나머지 기능은 그대로 쓸 수 있습니다 — Windows 의 Codex·Claude 도요.',
  });
  expect(limitedModeText({ reasons: ['policy'] }, 'en-US').banner).toBe('Limited mode — WSL required for full functionality');
  expect(limitedModeText({ reasons: ['policy'] }, 'fr').why).toBe('A company policy turns WSL off.');
  expect(limitedModeGuide({ reasons: ['policy'] })).toBe('https://learn.microsoft.com/windows/wsl/enterprise');
  expect(limitedModeGuide({ reasons: ['build'] })).toBe('https://support.microsoft.com/windows/update-windows-3c5ae7fc-9fb6-9af1-1984-b5e0412c556a');
  expect(limitedModeGuide({ reasons: ['native'] })).toBe('https://learn.microsoft.com/windows/wsl/install');
  expect(limitedModeText({ reasons: ['unknown-code'] }, 'en').why).toBe('Elanous runs on Windows itself.');
  // a code that names an Object.prototype key falls back to the defaults, never an inherited function (review)
  const proto = limitedModeFromHealth({ ok: true, limitedMode: { reasons: ['constructor', 'tostring'] } })!;
  expect(limitedModeGuide(proto)).toBe('https://learn.microsoft.com/windows/wsl/install');
  expect(limitedModeText(proto, 'en').why).toBe('Elanous runs on Windows itself.');
});

test('reads routes from health and holds pages if the ledger is unavailable', () => {
  const mode = limitedModeFromHealth({ limitedMode: { reasons: ['policy'], needsWslRoutes: ['/synthetic'] } });
  expect(needsWsl('/synthetic', mode?.needsWslRoutes)).toBe(true);
  expect(needsWsl('/term', mode?.needsWslRoutes)).toBe(false);
  const degraded = limitedModeFromHealth({ limitedMode: { reasons: ['policy'], needsWslRoutes: null } });
  expect(needsWsl('/term', degraded?.needsWslRoutes)).toBe(true);
  expect(needsWsl('/synthetic', degraded?.needsWslRoutes)).toBe(true);
});

test('empty capabilities cannot verify that no routes need WSL', () => {
  expect(limitedModeFromHealth({ limitedMode: { reasons: ['native'], needsWslRoutes: [], winNativeCaps: [] } })).not.toBeNull();
});
