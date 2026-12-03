// SUB-ONBOARDING-ZERO-FRICTION (Windows 11 + WSL recording 12-03) — two Codex sign-in frictions, one place:
//   1. the device code expired while the person was still in the browser → the old flow fell into chat signed out
//      («Codex authentication failed»). An expired code now says so and offers a new code.
//   2. on WSL the sign-in page did not open (no DISPLAY → «headless» → URL + code only). WSL opens the Windows browser.
import type { CodexLoginOpts } from './codex.js';
import type { ProviderAuthState } from './store.js';

/** The device code ran out before the person finished (server `expired_token`, or our own wait ran out). */
export class CodexDeviceCodeExpiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CodexDeviceCodeExpiredError';
  }
}

export function isCodexDeviceCodeExpired(error: unknown): boolean {
  if (error instanceof CodexDeviceCodeExpiredError) return true;
  const message = error instanceof Error ? error.message : String(error ?? '');
  return /expired_token|codex login timed out/i.test(message);
}

type CodexLogin = (options: CodexLoginOpts) => Promise<ProviderAuthState>;

/** On WSL, open the code page in the Windows browser as soon as the code exists (the code is still printed). */
export function openCodePageOnWsl(login: CodexLogin, wsl: boolean, open: (url: string) => boolean, print?: (line: string) => void): CodexLogin {
  if (!wsl) return login;
  return (options) => login({
    ...options,
    onProgress: (event) => {
      options.onProgress?.(event);
      if (event.type === 'user_code' && event.loginUrl) {
        let opened = false;
        try { opened = open(event.loginUrl); } catch { /* the URL stays on screen */ }
        if (opened) print?.('Opened the sign-in page in your Windows browser — enter the code shown here.');
      }
    },
  });
}

export const CODEX_CODE_EXPIRED_LINE = 'The sign-in code expired before the sign-in finished.';
export const CODEX_NEW_CODE_QUESTION = 'Get a new code? (Y/n): ';

/** Run one device-code attempt; when its code expires, ask once per expiry for a new code. Other failures pass through. */
export async function withNewCodeOnExpiry<T>(
  attempt: () => Promise<T>,
  ask: ((question: string) => Promise<string>) | undefined,
  print: (line: string) => void,
): Promise<T> {
  for (;;) {
    try {
      return await attempt();
    } catch (error) {
      if (!isCodexDeviceCodeExpired(error) || !ask) throw error;
      print(CODEX_CODE_EXPIRED_LINE);
      const answer = (await ask(CODEX_NEW_CODE_QUESTION)).trim().toLowerCase();
      if (answer !== '' && answer !== 'y' && answer !== 'yes') throw error;
    }
  }
}
