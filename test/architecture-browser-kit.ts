import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { findLocalChromium } from '../src/graph-runner/architecture-output/browser-renderer.js';

// Check the same project environment and executable Playwright uses at render time.
// Do not run uv sync or install here: a failed install is not evidence of a missing kit.
export function browserKitMissing(
  uv: string | null,
  python: string,
  browserAvailable: (python: string) => boolean,
  localChromium: string | null = null,
): string | undefined {
  if (localChromium && existsSync(localChromium)) return undefined;
  if (!uv) return 'requires uv/python and Playwright Chromium (uv not found)';
  if (!existsSync(python)) return 'requires uv/python and Playwright Chromium (project Python environment not prepared)';
  if (!browserAvailable(python)) return 'requires uv/python and Playwright Chromium (Playwright Chromium not available)';
  return undefined;
}

const python = join(import.meta.dir, '../skills/diagram-master/references/.venv/bin/python');
const hasPythonPlaywright = (executable: string): boolean => {
  const result = Bun.spawnSync([executable, '-c',
    'import os; from playwright.sync_api import sync_playwright; p=sync_playwright().start(); ok=os.path.exists(p.chromium.executable_path); p.stop(); raise SystemExit(0 if ok else 1)'],
    { stdout: 'ignore', stderr: 'ignore' });
  return result.exitCode === 0;
};
export const missingBrowserKit = browserKitMissing(Bun.which('uv'), python, hasPythonPlaywright);
export const missingRenderBrowser = browserKitMissing(Bun.which('uv'), python, hasPythonPlaywright, findLocalChromium());

// Bun prints skipped test names, so include the actionable reason in each name.
export function browserKitTestName(name: string): string {
  return missingBrowserKit ? `${name} [skipped: ${missingBrowserKit}]` : name;
}

export function renderBrowserTestName(name: string): string {
  return missingRenderBrowser ? `${name} [skipped: ${missingRenderBrowser}]` : name;
}
