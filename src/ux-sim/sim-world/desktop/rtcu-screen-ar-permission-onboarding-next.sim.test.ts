import { desktopPermissions } from '../../../../apps/desktop/src/health-doctor.js';
import { settingsLinks } from '../../../../apps/desktop/src/os-permissions.js';
import { expect, test } from 'bun:test';
import { simWorldScenarios } from './rtcu-screen-ar-permission-onboarding-next.js';
import type { SimWorldScenarioContext } from '../types.js';

test('permission card retry recovers and permits one screen capture', async () => {
  expect(await simWorldScenarios[0]!.run({} as SimWorldScenarioContext)).toEqual({ ok: true });
});

test('retry is single-flight and falls back to settings when the AR helper is absent', async () => {
  const os = { getMediaAccessStatus: () => 'denied', isTrustedAccessibilityClient: () => false,
    askForMediaAccess: async () => false };
  const opened: string[] = [];
  const deps = { os, desktopCapturer: { getSources: async () => [] }, version: 'test',
    load: () => undefined, save() {}, adHoc: () => false, open: (url: string) => { opened.push(url); }, log() {} };
  let finish!: (done: boolean) => void;
  let runs = 0;
  const doctor = desktopPermissions({ ...deps, guide: async () => {
    runs++;
    return new Promise<boolean>(resolve => { finish = resolve; });
  } });
  const enabling = doctor.navigate('enable', () => {});
  await doctor.navigate('retry', () => {});
  expect(runs).toBe(1);
  finish(false);
  await enabling;
  const retrying = doctor.navigate('retry', () => {});
  expect(runs).toBe(2);
  finish(true);
  await retrying;
  const fallback = desktopPermissions(deps);
  await fallback.navigate('enable', () => {});
  opened.length = 0;
  await fallback.navigate('retry', () => {});
  expect(opened).toContain(settingsLinks.screen);
});
