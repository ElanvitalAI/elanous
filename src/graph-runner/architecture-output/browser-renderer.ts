import { accessSync, constants, existsSync, readdirSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PDFParse } from 'pdf-parse';
import { chromium } from 'playwright-core';

export interface LocalChromiumProbe {
  env?: NodeJS.ProcessEnv;
  which?: (name: string) => string | null;
  exists?: (path: string) => boolean;
  isExecutable?: (path: string) => boolean;
  playwrightExecutablePath?: () => string | null;
  homeDir?: string;
  platform?: NodeJS.Platform;
}

function defaultIsExecutable(path: string, platform: NodeJS.Platform): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    if (platform !== 'win32') accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function msPlaywrightCacheDirs(homeDir: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string[] {
  const dirs: string[] = [];
  if (env.PLAYWRIGHT_BROWSERS_PATH && env.PLAYWRIGHT_BROWSERS_PATH !== '0') dirs.push(env.PLAYWRIGHT_BROWSERS_PATH);
  if (platform === 'darwin') dirs.push(join(homeDir, 'Library', 'Caches', 'ms-playwright'));
  else if (platform === 'win32' && env.LOCALAPPDATA) dirs.push(join(env.LOCALAPPDATA, 'ms-playwright'));
  else dirs.push(join(homeDir, '.cache', 'ms-playwright'));
  return dirs;
}

function cachedChromiumCandidates(cacheDir: string, platform: NodeJS.Platform): string[] {
  let entries: string[];
  try {
    entries = readdirSync(cacheDir);
  } catch {
    return [];
  }
  const revisions = entries
    .map(name => ({ name, rev: /^chromium-(\d+)$/u.exec(name)?.[1] }))
    .filter((entry): entry is { name: string; rev: string } => Boolean(entry.rev))
    .sort((a, b) => Number(b.rev) - Number(a.rev));
  const relativePaths = platform === 'darwin'
    ? [
      'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
      'chrome-mac-arm64/Chromium.app/Contents/MacOS/Chromium',
      'chrome-mac/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
      'chrome-mac/Chromium.app/Contents/MacOS/Chromium',
    ]
    : platform === 'win32'
      ? ['chrome-win64/chrome.exe', 'chrome-win/chrome.exe']
      : ['chrome-linux64/chrome', 'chrome-linux/chrome'];
  return revisions.flatMap(entry => relativePaths.map(rel => join(cacheDir, entry.name, rel)));
}

/** Find an installed Chromium/Chrome binary usable by playwright-core without requiring uv/python. */
export function findLocalChromium(probe: LocalChromiumProbe = {}): string | null {
  const env = probe.env ?? process.env;
  const platform = probe.platform ?? process.platform;
  const exists = probe.exists ?? existsSync;
  const isExecutable = probe.isExecutable ?? (probe.exists ? exists : (path: string) => defaultIsExecutable(path, platform));
  const which = probe.which ?? ((name: string) => Bun.which(name));
  const homeDir = probe.homeDir ?? homedir();
  const playwrightExecutablePath = probe.playwrightExecutablePath ?? (() => {
    try { return chromium.executablePath(); } catch { return null; }
  });

  const candidates: Array<string | null | undefined> = [
    env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?.trim() || null,
    playwrightExecutablePath(),
    which('chromium'),
    which('chromium-browser'),
    which('google-chrome'),
    which('google-chrome-stable'),
  ];
  for (const cacheDir of msPlaywrightCacheDirs(homeDir, env, platform)) {
    if (exists(cacheDir)) candidates.push(...cachedChromiumCandidates(cacheDir, platform));
  }
  if (platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    );
  }
  for (const candidate of candidates) {
    if (candidate && exists(candidate) && isExecutable(candidate)) return candidate;
  }
  return null;
}

/** Keep Chromium's SingletonSocket path under the 108-byte POSIX AF_UNIX limit when outer TMPDIR is deep. */
export function browserLaunchEnv(
  env: NodeJS.ProcessEnv = process.env,
  currentTmpdir: string = tmpdir(),
  platform: NodeJS.Platform = process.platform,
  exists: (path: string) => boolean = existsSync,
): NodeJS.ProcessEnv {
  if (platform !== 'win32' && currentTmpdir.length > 48 && exists('/tmp')) {
    return { ...env, TMPDIR: '/tmp' };
  }
  return env;
}

export async function renderDiagramPngWithChromium(svg: string, pngPath: string, executablePath: string): Promise<void> {
  const browser = await chromium.launch({ executablePath, env: browserLaunchEnv() });
  try {
    const page = await browser.newPage({ viewport: { width: 1500, height: 1400 }, deviceScaleFactor: 2 });
    await page.setContent(`<!DOCTYPE html><html><body style="margin:0;background:#ffffff">${svg}</body></html>`, { waitUntil: 'load' });
    const svgEl = await page.$('svg');
    if (!svgEl) throw new Error('diagram SVG element missing');
    await svgEl.screenshot({ path: pngPath });
  } finally {
    await browser.close();
  }
}

export async function renderHtmlPdfWithChromium(htmlPath: string, pdfPath: string, executablePath: string): Promise<void> {
  const browser = await chromium.launch({ executablePath, env: browserLaunchEnv() });
  try {
    const page = await browser.newPage();
    await page.goto(pathToFileURL(resolve(htmlPath)).href, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts?.ready);
    await page.pdf({
      path: pdfPath,
      format: 'A4',
      preferCSSPageSize: true,
      margin: { top: '15mm', bottom: '15mm', left: '15mm', right: '15mm' },
      printBackground: true,
    });
  } finally {
    await browser.close();
  }
}

export async function inspectPdfWithParse(pdfBytes: Buffer): Promise<{ pages: number; text: string }> {
  const parser = new PDFParse({ data: pdfBytes });
  try {
    const result = await parser.getText();
    if (!Number.isFinite(result.total) || result.total <= 0) throw new Error('PDF contains no readable pages');
    const text = result.pages.filter(page => page.num >= 2).map(page => page.text).join('\n');
    return { pages: result.total, text };
  } finally {
    await parser.destroy();
  }
}
