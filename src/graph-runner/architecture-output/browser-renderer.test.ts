import { expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { browserLaunchEnv, findLocalChromium, inspectPdfWithParse } from './browser-renderer.js';

test('findLocalChromium checks env, playwright executable, PATH, and newest ms-playwright revision', () => {
  const root = mkdtempSync(join(tmpdir(), 'arch-browser-probe-'));
  try {
    const missingEnv = { PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH: join(root, 'missing-chrome') };
    expect(findLocalChromium({
      env: missingEnv,
      which: () => null,
      playwrightExecutablePath: () => null,
      homeDir: root,
      platform: 'linux',
    })).toBeNull();

    const cache = join(root, '.cache', 'ms-playwright');
    const rev999 = join(cache, 'chromium-999', 'chrome-linux64', 'chrome');
    const rev1260 = join(cache, 'chromium-1260', 'chrome-linux64', 'chrome');
    mkdirSync(join(cache, 'chromium-999', 'chrome-linux64'), { recursive: true });
    mkdirSync(join(cache, 'chromium-1260', 'chrome-linux64'), { recursive: true });
    writeFileSync(rev999, '#!/bin/sh\n');
    writeFileSync(rev1260, '#!/bin/sh\n');
    chmodSync(rev999, 0o755);
    chmodSync(rev1260, 0o755);
    expect(findLocalChromium({
      env: {},
      which: () => null,
      playwrightExecutablePath: () => null,
      homeDir: root,
      platform: 'linux',
    })).toBe(rev1260);

    // Non-executable file on POSIX is rejected rather than returned as a valid browser.
    const nonExec = join(root, 'not-executable');
    writeFileSync(nonExec, 'plain file');
    chmodSync(nonExec, 0o644);
    expect(findLocalChromium({
      env: { PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH: nonExec },
      which: () => null,
      playwrightExecutablePath: () => null,
      homeDir: join(root, 'empty-home'),
      platform: 'linux',
    })).toBeNull();

    chmodSync(nonExec, 0o755);
    expect(findLocalChromium({
      env: { PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH: nonExec },
      which: () => null,
      playwrightExecutablePath: () => null,
      homeDir: join(root, 'empty-home'),
      platform: 'linux',
    })).toBe(nonExec);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('browserLaunchEnv shortens deep POSIX TMPDIR without mutating caller env or Windows', () => {
  const deep = '/home/user/.elanous/elans/runs/mission-12345678/bodies/12345678/tmp';
  const baseEnv: NodeJS.ProcessEnv = { PATH: '/usr/bin', TMPDIR: deep };
  const shortened = browserLaunchEnv(baseEnv, deep, 'linux', p => p === '/tmp');
  expect(shortened.TMPDIR).toBe('/tmp');
  expect(baseEnv.TMPDIR).toBe(deep);

  expect(browserLaunchEnv(baseEnv, '/tmp/short', 'linux', () => true)).toBe(baseEnv);
  expect(browserLaunchEnv(baseEnv, deep, 'win32', () => true)).toBe(baseEnv);
  expect(browserLaunchEnv(baseEnv, deep, 'linux', () => false)).toBe(baseEnv);
});

test('inspectPdfWithParse extracts pages and body text and rejects corrupt PDFs', async () => {
  const samplePdf = join(import.meta.dir, '../../../docs/samples/architecture-deliverables/cloud-sim/architecture.pdf');
  const inspected = await inspectPdfWithParse(readFileSync(samplePdf));
  expect(inspected.pages).toBe(7);
  expect(inspected.text).toContain('배경');
  expect(inspected.text).toContain('목차');
  expect(inspected.text).toContain('부록');

  await expect(inspectPdfWithParse(Buffer.from('not a pdf'))).rejects.toThrow();
  await expect(inspectPdfWithParse(Buffer.alloc(0))).rejects.toThrow();
});
