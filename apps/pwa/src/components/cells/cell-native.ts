import type { BrowserOpenHost } from '@/lib/desktop-sides';
import { browserOpenConsoleLines, type BrowserOpenMain } from '../../../../../src/maturity/desktop-browser-rail';

/** One line to the desktop main (apps/desktop/src/cell-host.ts reads the app page's console). */
export function nativeLine(body: string): void {
  // eslint-disable-next-line no-console -- the console is the wire to the desktop main process
  console.info(`elanous-cells ${body}`);
}

/**
 * DESKTOP-BROWSER-SKEW — open the browser on whichever wire this desktop main speaks (browserOpenConsoleLines) · in a cell,
 * or the right side place (DESKTOP-TERMINAL-MODE-BROWSER-SIDE).
 */
export function openBrowserLine(mainSpeaksCells: boolean, host: BrowserOpenHost = 'cell', main: BrowserOpenMain = {}): void {
  // eslint-disable-next-line no-console -- the console is the wire to the desktop main process
  for (const line of browserOpenConsoleLines(mainSpeaksCells, host, main)) console.info(line);
}
