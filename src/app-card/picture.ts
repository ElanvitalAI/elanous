import { discoverChromeBinary } from '../browser-cdp/client.js';
import { createReadStream, createWriteStream, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { createBrotliDecompress } from 'node:zlib';
import { pipeline } from 'node:stream/promises';

let bundledBrowser: Promise<string> | undefined;

function bundledBrowserPath(): Promise<string> {
  if (bundledBrowser) return bundledBrowser;
  const task = (async () => {
    const entry = createRequire(import.meta.url).resolve('@sparticuz/chromium');
    const archive = join(dirname(entry), '..', 'bin', 'chromium.br');
    const directory = mkdtempSync(join(tmpdir(), 'elanous-picture-browser-'));
    const executable = join(directory, 'chromium');
    try {
      await pipeline(createReadStream(archive), createBrotliDecompress(), createWriteStream(executable, { mode: 0o700, flags: 'wx' }));
      process.once('exit', () => { rmSync(directory, { recursive: true, force: true }); });
      return executable;
    } catch (error) {
      rmSync(directory, { recursive: true, force: true });
      throw error;
    }
  })();
  bundledBrowser = task;
  void task.catch(() => { if (bundledBrowser === task) bundledBrowser = undefined; });
  return task;
}

export type PictureSize = 'wide' | 'phone';
export interface PreviewPicture {
  readonly bytes: Uint8Array;
  readonly takenWhileLoading: boolean;
}

/** Visit a preview in a fresh, unauthenticated browser context and close it afterwards. */
export async function capturePreviewPictures(address: string, options: {
  readonly timeoutMs: number;
  readonly maxBytes: number;
  readonly executablePath?: string;
  /** The caller obtained this capability URL from the local version-preview manager. */
  readonly versionPreviewBootstrap?: boolean;
}): Promise<Record<PictureSize, PreviewPicture>> {
  const origin = new URL(address);
  if (!['http:', 'https:'].includes(origin.protocol) || origin.username || origin.password) throw new Error('invalid preview address');
  if (options.versionPreviewBootstrap && (origin.protocol !== 'http:' || origin.hostname !== '127.0.0.1' || !/^\/[A-Za-z0-9_-]{43}$/.test(origin.pathname) || origin.search || origin.hash)) throw new Error('invalid version preview capability address');
  if (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0 || !Number.isSafeInteger(options.maxBytes) || options.maxBytes <= 0) throw new Error('invalid picture limits');
  let executablePath = options.executablePath ?? discoverChromeBinary() ?? Bun.which('chromium');
  if (!executablePath && process.platform === 'linux' && process.arch === 'x64') {
    // Each process shares its own private extraction, never /tmp/chromium.
    executablePath = await bundledBrowserPath();
  }
  if (!executablePath) throw new Error('preview picture browser unavailable');
  // Keep Playwright's optional browser backends out of the release bundle.
  const { chromium, errors } = await import(['playwright', 'core'].join('-')) as typeof import('playwright-core');
  const browser = await chromium.launch({ executablePath, headless: true, chromiumSandbox: true });
  try {
    const result = {} as Record<PictureSize, PreviewPicture>;
    for (const [size, width, height] of [['wide', 1280, 800], ['phone', 390, 844]] as const) {
      const context = await browser.newContext({ viewport: { width, height }, acceptDownloads: false, serviceWorkers: 'block' });
      try {
        let allowBootstrapLanding = options.versionPreviewBootstrap === true;
        await context.route('**/*', async route => {
          const request = route.request();
          let allowed = false;
          try {
            const url = new URL(request.url());
            const bootstrapLanding = allowBootstrapLanding && request.isNavigationRequest() && url.origin === origin.origin && url.pathname === '/' && !url.search;
            const firstPage = !request.isNavigationRequest() || request.redirectedFrom() !== null || url.href === origin.href || bootstrapLanding;
            allowed = firstPage && url.origin === origin.origin && ['GET', 'HEAD'].includes(request.method());
            if (allowed && bootstrapLanding) allowBootstrapLanding = false;
          } catch { /* deny */ }
          if (allowed) await route.continue();
          else await route.abort();
        });
        const page = await context.newPage();
        const response = await page.goto(address, { waitUntil: 'commit', timeout: options.timeoutMs });
        if (!response?.ok()) throw new Error(`preview returned HTTP ${response?.status() ?? 'no response'}`);
        if (options.versionPreviewBootstrap) await page.waitForURL(new URL('/', origin).href, { waitUntil: 'commit', timeout: options.timeoutMs });
        let loading = false;
        try {
          await page.waitForLoadState('load', { timeout: options.timeoutMs });
        } catch (error) {
          if (!(error instanceof errors.TimeoutError)) throw error;
          loading = true;
        }
        if (loading) await page.evaluate(() => {
          const mark = document.createElement('div');
          mark.textContent = '불러오는 중에 찍음';
          Object.assign(mark.style, { position: 'fixed', bottom: '0', right: '0', background: '#fff', color: '#000', zIndex: '2147483647', padding: '8px' });
          document.documentElement.append(mark);
        });
        const session = await context.newCDPSession(page);
        let timer: ReturnType<typeof setTimeout> | undefined;
        let bytes: Buffer;
        try {
          const screenshot = await Promise.race([
            session.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width, height, scale: 1 } }),
            // Bound a stalled browser screenshot so the preview visit can close.
            new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('preview picture capture timed out')), options.timeoutMs); }),
          ]);
          bytes = Buffer.from(screenshot.data, 'base64');
        } finally {
          if (timer) clearTimeout(timer);
          await session.detach().catch(() => {});
        }
        if (bytes.byteLength > options.maxBytes) throw new Error(`preview picture exceeds ${options.maxBytes} bytes`);
        result[size] = { bytes, takenWhileLoading: loading };
      } finally { await context.close(); }
    }
    return result;
  } finally { await browser.close(); }
}
