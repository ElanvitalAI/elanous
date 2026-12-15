// WIN-NATIVE-FALLBACK · limited mode scenes (대표 12-14 17:0x): a WSL-blocked PC (a daemon on Windows itself) → the banner on every
// screen + the practice path (chat, home, settings) as usual + «WSL 필요» on the WSL-only screens; a WSL PC → no banner, nothing
// gated. The views are rendered as the layout renders them; the hook reads /v1/health `limitedMode` (shared table).
import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { LimitedModeBannerView, WslRequiredView } from './LimitedModeBanner';
import { limitedModeFromHealth } from '../../../../../src/ui/windows-limited-mode';

const page = (path: string) => <main data-page={path}>page</main>;

test('scene · WSL blocked (virtualization) → the banner with the reason and its guide; chat/home/settings open; agents/copilot/term say «WSL 필요»', () => {
  const mode = limitedModeFromHealth({ ok: true, nexusVersion: '0.4.16', limitedMode: { reasons: ['virtualization'] } });
  const banner = renderToStaticMarkup(<LimitedModeBannerView mode={mode} locale="ko-KR" />);
  expect(banner).toContain('제한 모드 — WSL 을 켜면 전체 기능');
  expect(banner).toContain('BIOS/UEFI 에서 CPU 가상화가 꺼져 있습니다.');
  expect(banner).toContain('href="https://support.microsoft.com/windows/enable-virtualization-on-windows-c5578302-6e43-4b4b-a449-8ced115f58e1"');
  expect(banner).toContain('>켜는 법<');
  for (const path of ['/chat', '/home', '/settings', '/vault']) {
    expect(renderToStaticMarkup(<WslRequiredView mode={mode} locale="ko" pathname={path}>{page(path)}</WslRequiredView>)).toBe(`<main data-page="${path}">page</main>`);
  }
  for (const path of ['/agents', '/copilot/', '/term']) {
    const html = renderToStaticMarkup(<WslRequiredView mode={mode} locale="ko" pathname={path}>{page(path)}</WslRequiredView>);
    expect(html).toContain('WSL 필요');
    expect(html).not.toContain('data-page');
  }
});

test('scene · English reader, company policy → the English banner and the enterprise WSL guide', () => {
  const mode = { reasons: ['policy'] };
  const banner = renderToStaticMarkup(<LimitedModeBannerView mode={mode} locale="en-US" />);
  expect(banner).toContain('Limited mode — WSL required for full functionality');
  expect(banner).toContain('A company policy turns WSL off.');
  expect(banner).toContain('href="https://learn.microsoft.com/windows/wsl/enterprise"');
  expect(renderToStaticMarkup(<WslRequiredView mode={mode} locale="en" pathname="/live-run">{page('/live-run')}</WslRequiredView>)).toContain('WSL required');
});

test('scene · a WSL PC (or macOS, or an older daemon) → no banner and every screen as it is', () => {
  const mode = limitedModeFromHealth({ ok: true, nexusVersion: '0.4.16' });
  expect(mode).toBeNull();
  expect(renderToStaticMarkup(<LimitedModeBannerView mode={mode} locale="ko" />)).toBe('');
  for (const path of ['/agents', '/term', '/chat']) {
    expect(renderToStaticMarkup(<WslRequiredView mode={mode} locale="ko" pathname={path}>{page(path)}</WslRequiredView>)).toBe(`<main data-page="${path}">page</main>`);
  }
});

test('a WSL-only page is mounted only once the daemon answered (review): held while pending, [Try again] while unreachable', () => {
  const held = renderToStaticMarkup(<WslRequiredView mode={null} state="pending" locale="ko" pathname="/term">{page('/term')}</WslRequiredView>);
  expect(held).toContain('aria-busy="true"');
  expect(held).not.toContain('data-page');
  const down = renderToStaticMarkup(<WslRequiredView mode={null} state="unreachable" locale="ko" pathname="/agents">{page('/agents')}</WslRequiredView>);
  expect(down).toContain('엘라누스가 응답하지 않아 이 화면을 열 수 있는지 아직 모릅니다.');
  expect(down).toContain('>다시 시도<');
  expect(down).not.toContain('data-page');
  expect(renderToStaticMarkup(<WslRequiredView mode={null} state="unreachable" locale="en" pathname="/copilot">{page('/copilot')}</WslRequiredView>)).toContain('Try again');
  // every other page renders at once, whatever the state
  for (const state of ['pending', 'unreachable'] as const) {
    expect(renderToStaticMarkup(<WslRequiredView mode={null} state={state} locale="ko" pathname="/chat">{page('/chat')}</WslRequiredView>)).toBe('<main data-page="/chat">page</main>');
  }
});

test('updated native health opens a screen whose capability is now available', () => {
  const mode = limitedModeFromHealth({ limitedMode: { reasons: ['native'], needsWslRoutes: ['/agents'] } });
  expect(renderToStaticMarkup(<WslRequiredView mode={mode} locale="en" pathname="/term">{page('/term')}</WslRequiredView>)).toBe('<main data-page="/term">page</main>');
  expect(renderToStaticMarkup(<LimitedModeBannerView mode={mode} locale="en" />)).toContain('File › Linux side (WSL)…');
});
