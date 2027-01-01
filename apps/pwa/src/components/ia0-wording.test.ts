import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'bun:test';

const HERE = dirname(fileURLToPath(import.meta.url));
const files = {
  'shell/sidebar-nav-menu.ts': ["href: '/chat', label: 'Chat'", "hint: 'Chat (streaming · multimodal · mic)'"],
  'shell/MobileBottomTabs.tsx': ["aria-label={t('Bottom tabs')}", "aria-label={t('More')}"],
  '../lib/chat-meta-commands.ts': ["description: '현재 대화 ID 보기'", "description: '현재 대화를 복사해 새 대화로 분기'"],
  'chat/ChatLayout.tsx': ["words('An answer is being written in this conversation')", "aria-label={words('Dismiss')}"],
  'settings/SettingsPanel.tsx': ["t('Daemon connection')", "t('Bindings (token → conversation)')"],
  'voice/TailscaleSecurityBanner.tsx': ['title="이 창을 닫을 때까지 숨기기"'],
} as const;

const sources = Object.entries(files).map(([path, expected]) => ({
  path,
  expected,
  source: readFileSync(join(HERE, path), 'utf8'),
}));

const oldWordings = [
  "label: 'Sessions'",
  '세션 카드 데크',
  '활성 세션 없음',
  '현재 세션 ID 보기',
  '새 세션 ID 만들기',
  'This session is busy',
  'Dismiss busy-session notice',
  'refresh sessions',
  'include stale sessions',
  'session card deck',
  '>Session<',
  'Bindings (token → session)',
  '이 세션 동안 숨기기',
  '{sessions.length} 세션',
] as const;

test('IA0: old visible wording is absent from all targeted PWA sources', () => {
  for (const { path, source } of sources) {
    for (const old of oldWordings) {
      expect(source, `${path}: ${old}`).not.toContain(old);
    }
    expect(source, path).not.toMatch(/>Session<\/h2>/);
  }
});

test('IA0: each targeted source contains its replacement wording', () => {
  for (const { path, expected, source } of sources) {
    for (const wording of expected) {
      expect(source, `${path}: ${wording}`).toContain(wording);
    }
  }
});

test('IA0: the retained conversation route is /chat', () => {
  const sidebar = sources.find(({ path }) => path === 'shell/sidebar-nav-menu.ts');
  expect(sidebar?.source).toContain("href: '/chat', label: 'Chat'");
});
