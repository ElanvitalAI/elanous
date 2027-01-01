import { describe, expect, test } from 'bun:test';
import { readdirSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { FEATURE_MATURITY, maturityOn, visibleOn } from './feature-maturity';
import { ROUTE_MATURITY, type RouteMaturity } from '../../apps/pwa/src/lib/route-maturity';

const app = resolve(import.meta.dir, '../../apps/pwa/src/app');

function builtPages(directory: string): string[] {
  const pages: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const file = join(dir, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (entry.isFile() && /^page\.(?:tsx?|jsx?)$/.test(entry.name)) {
        const segments = relative(directory, dir).split(sep).filter((part) => part && !/^\(.+\)$/.test(part));
        pages.push(segments.length ? `/${segments.join('/')}` : '/');
      }
    }
  };
  walk(directory);
  return [...pages, '/404'];
}

const retainedRoutes = ['/', '/404', '/agents', '/apps', '/apps/app', '/apps/report', '/apps/run', '/automations', '/board', '/bots', '/bots/detail', '/chat', '/copilot', '/credentials', '/credentials/register', '/credentials/register/claim', '/design', '/design-check', '/design/board', '/design/canvas', '/design/docs', '/design/link', '/design/open', '/design/studio', '/diary', '/editor', '/finance', '/headquarters', '/home', '/hq', '/intake', '/live-run', '/live-run/adaptive', '/member/invite', '/note-view', '/ops/release', '/overview', '/project', '/quick', '/quick/what', '/rooms', '/saved', '/scraps', '/settings', '/skydive-permissions', '/setup', '/setup/done', '/share/received', '/signup', '/signup/complete', '/space', '/space/market/publish', '/space/market', '/space/admin', '/space/bucket', '/studios/[id]', '/term', '/utility', '/vault', '/voice-notes', '/outside', '/waiting', '/work'];

describe('feature maturity across surfaces', () => {
  test('each existing PWA page has exactly one PWA grade', () => {
    const pages = builtPages(app);
    expect(new Set(pages).size).toBe(pages.length);
    expect(Object.keys(FEATURE_MATURITY.pwaRoute).sort()).toEqual([...pages].sort());
    expect(Object.keys(FEATURE_MATURITY.pwaRoute).sort()).toEqual(retainedRoutes.sort());
    const routeMaturity: Record<string, RouteMaturity> = Object.fromEntries(
      Object.entries(FEATURE_MATURITY.pwaRoute).map(([route, grade]) => [route, grade.pwa] as const),
    );
    expect(routeMaturity).toEqual(ROUTE_MATURITY);
    for (const [route, grade] of Object.entries(FEATURE_MATURITY.pwaRoute)) {
      expect(maturityOn(route, 'pwa')).toBe(grade.pwa);
    }
    expect(maturityOn('/chat', 'pwa')).toBe('stable');
    for (const route of ['/chat', '/term', '/editor']) {
      expect(maturityOn(route, 'pwa')).toBe('stable');
    }
    for (const route of ['/agents', '/live-run', '/live-run/adaptive', '/settings', '/skydive-permissions', '/vault', '/apps']) {
      expect(maturityOn(route, 'pwa')).toBe('beta');
    }
    expect(maturityOn('/design-check', 'pwa')).toBe('tool');
    expect(maturityOn('/ops/release', 'pwa')).toBe('ops');
    expect(visibleOn('/ops/release', 'pwa', 'owner')).toBe(true);
    expect(visibleOn('/ops/release', 'pwa', 'contributor')).toBe(false);
    expect(visibleOn('/ops/release', 'pwa', 'general')).toBe(false);
    expect(maturityOn('/autopilot', 'pwa')).toBeUndefined();
    expect(maturityOn('/missions/[id]', 'pwa')).toBeUndefined();
    expect(maturityOn('/approvals', 'pwa')).toBeUndefined();
  });

  test('bot home and detail are visible on PWA and desktop', () => {
    for (const route of ['/bots', '/bots/detail']) {
      expect(maturityOn(route, 'pwa')).toBe('stable');
      expect(maturityOn(route, 'desktop')).toBe('stable');
      expect(visibleOn(route, 'pwa', 'general')).toBe(true);
      expect(visibleOn(route, 'desktop', 'general')).toBe(true);
    }
  });

  test('desktop applies explicit grades and otherwise falls back to PWA exposure', () => {
    for (const [route, grade] of Object.entries(FEATURE_MATURITY.pwaRoute)) {
      expect(maturityOn(route, 'desktop')).toBe('desktop' in grade ? grade.desktop : grade.pwa);
      if ('desktop' in grade) continue;
      for (const role of ['owner', 'contributor', 'general'] as const) {
        expect(visibleOn(route, 'desktop', role)).toBe(visibleOn(route, 'pwa', role));
      }
    }
    expect(maturityOn('/chat', 'desktop')).toBe('stable');
    expect(visibleOn('/space', 'desktop', 'general')).toBe(true);
    expect(visibleOn('/chat', 'pwa', 'general')).toBe(true);
    expect(visibleOn('/chat', 'desktop', 'general')).toBe(true);
    expect(visibleOn('/settings', 'desktop', 'general')).toBe(true);
    expect(visibleOn('/approvals', 'desktop', 'general')).toBe(false);
    expect(visibleOn('/approvals', 'desktop', 'owner')).toBe(false);
  });

  test('absent surfaces and routes are neither graded nor visible even to owners', () => {
    for (const surface of ['ios', 'android', 'tui', 'cli', 'telegram', 'discord', 'acp'] as const) {
      expect(maturityOn('/chat', surface)).toBeUndefined();
      expect(visibleOn('/chat', surface, 'owner')).toBe(false);
      expect(visibleOn('/settings', surface, 'general')).toBe(false);
    }
    for (const surface of ['pwa', 'desktop', 'ios', 'android', 'tui', 'cli', 'telegram', 'discord', 'acp'] as const) {
      expect(maturityOn('/nonexistent', surface)).toBeUndefined();
      expect(visibleOn('/nonexistent', surface, 'owner')).toBe(false);
    }
  });
});
