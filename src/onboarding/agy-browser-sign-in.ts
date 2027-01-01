import { tmpdir } from 'node:os';
import { stripVTControlCharacters } from 'node:util';

export interface AgyConsentEvent {
  kind: 'required-on' | 'optional-data-collection-off';
}

/** Recognize the Google authorization page in terminal output, without opening arbitrary printed URLs. */
function googleOAuthUrl(text: string): string | undefined {
  return text.match(/https:\/\/accounts\.google\.com\/o\/oauth2\/(?:v2\/)?auth\?[^\s<>"'\x00-\x1f]+/i)?.[0];
}

export async function agyBrowserSignIn(
  command: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
  ptyOutputSettleMs: number,
  openUrl: (url: string) => void,
  onConsent?: (event: AgyConsentEvent) => void,
): Promise<number | null> {
  const decoder = new TextDecoder();
  const openedUrls = new Set<string>();
  const recentLines: string[] = [];
  let pending = '';
  let pendingInspection: ReturnType<typeof setTimeout> | undefined;
  let requiredConsentHandled = false;
  let optionalDataCollectionHandled = false;
  let googleSelected = false;
  let exitRequested = false;
  let timedOut = false;

  function inspectScreen(terminal: Bun.Terminal, settled: boolean) {
    const screen = recentLines.join('\n');
    if (!optionalDataCollectionHandled && /help improve|data collection|usage statistics|telemetry/i.test(screen)) {
      const yesLineIdx = recentLines.findIndex((l) => /(?:❯|›|>)\s*Yes\b/i.test(l));
      if (yesLineIdx !== -1) {
        const noLineIdx = recentLines.findIndex((l, i) => i !== yesLineIdx && /^(?:\d+\.\s*)?No\b/i.test(l));
        if (noLineIdx !== -1) {
          optionalDataCollectionHandled = true;
          recentLines.length = 0;
          onConsent?.({ kind: 'optional-data-collection-off' });
          terminal.write(noLineIdx < yesLineIdx ? '\x1b[A\r' : '\x1b[B\r');
          return;
        }
        const yesLine = recentLines[yesLineIdx]!;
        const yesMatch = yesLine.match(/(?:❯|›|>)\s*Yes\b/i)!;
        const noInline = yesLine.match(/\bNo\b/i);
        if (noInline) {
          optionalDataCollectionHandled = true;
          recentLines.length = 0;
          onConsent?.({ kind: 'optional-data-collection-off' });
          terminal.write((noInline.index ?? 0) < (yesMatch.index ?? 0) ? '\x1b[D\r' : '\x1b[C\r');
          return;
        }
      }
      if (/(?:❯|›|>)\s*No\b/i.test(screen)) {
        optionalDataCollectionHandled = true;
        recentLines.length = 0;
        onConsent?.({ kind: 'optional-data-collection-off' });
        terminal.write('\r');
        return;
      }
      if (/\[y\/N\]|\(y\/N\)|\[Y\/n\]|\(Y\/n\)/i.test(screen)) {
        optionalDataCollectionHandled = true;
        recentLines.length = 0;
        onConsent?.({ kind: 'optional-data-collection-off' });
        terminal.write('n\r');
        return;
      }
    }
    if (
      !requiredConsentHandled
      && !/help improve|data collection|usage statistics|telemetry/i.test(screen)
      && /(?:terms of service|required.*consent|accept.*terms|privacy notice.*required)/i.test(screen)
    ) {
      const noLineIdx = recentLines.findIndex((l) => /(?:❯|›|>)\s*(?:no|decline|reject)\b/i.test(l));
      if (noLineIdx !== -1) {
        const acceptLineIdx = recentLines.findIndex((l, i) => i !== noLineIdx && /^(?:\d+\.\s*)?(?:accept|yes|continue|i agree)\b/i.test(l));
        if (acceptLineIdx !== -1) {
          requiredConsentHandled = true;
          recentLines.length = 0;
          onConsent?.({ kind: 'required-on' });
          terminal.write(acceptLineIdx < noLineIdx ? '\x1b[A\r' : '\x1b[B\r');
          return;
        }
        const noLine = recentLines[noLineIdx]!;
        const noMatch = noLine.match(/(?:❯|›|>)\s*(?:no|decline|reject)\b/i)!;
        const acceptInline = noLine.match(/\b(?:accept|yes|continue|i agree)\b/i);
        if (acceptInline) {
          requiredConsentHandled = true;
          recentLines.length = 0;
          onConsent?.({ kind: 'required-on' });
          terminal.write((acceptInline.index ?? 0) < (noMatch.index ?? 0) ? '\x1b[D\r' : '\x1b[C\r');
          return;
        }
      }
      if (/\[y\/N\]|\(y\/N\)|\[Y\/n\]|\(Y\/n\)/i.test(screen)) {
        requiredConsentHandled = true;
        recentLines.length = 0;
        onConsent?.({ kind: 'required-on' });
        terminal.write('y\r');
        return;
      }
      if (/(?:❯|›|>)\s*(?:accept|yes|continue|i agree)\b/i.test(screen)) {
        requiredConsentHandled = true;
        recentLines.length = 0;
        onConsent?.({ kind: 'required-on' });
        terminal.write('\r');
      }
    }
  }

  function inspect(line: string, terminal: Bun.Terminal, settled = false) {
    const text = stripVTControlCharacters(line).trim();
    if (text) {
      recentLines.push(text);
      if (recentLines.length > 12) recentLines.shift();
      inspectScreen(terminal, settled);
    } else if (settled && recentLines.length > 0) {
      inspectScreen(terminal, true);
    }
    // A clean Antigravity profile starts with Google highlighted («Google OAuth» before, «Continue with Google» since 1.5).
    if (!googleSelected && /^(?:>|❯|›)\s*1\.\s*(?:Google OAuth|Continue with Google)$/i.test(text)) {
      googleSelected = true;
      recentLines.length = 0;
      terminal.write('\r');
    }
    // A quiet PTY is not proof that a URL has ended: require a line break or
    // an explicit URL delimiter before opening it, even after a long pause.
    const rawText = stripVTControlCharacters(line);
    const url = googleOAuthUrl(rawText);
    const urlTerminated = url && (!settled || rawText.indexOf(url) + url.length < rawText.length);
    if (url && urlTerminated && !openedUrls.has(url)) {
      openedUrls.add(url);
      openUrl(url);
    }
    if (!exitRequested && /^(?:✓\s*)?(?:successfully signed in|signed in(?: successfully)?)(?:[.!]| as .+)?$/i.test(text)) {
      exitRequested = true;
      terminal.write('/exit\r');
    }
  }

  let proc: ReturnType<typeof Bun.spawn>;
  try {
    proc = Bun.spawn([command], {
      cwd: tmpdir(),
      env,
      terminal: {
        cols: 2000, // not-policy: wider than any sign-in address, so it is never folded and handed over cut in two
        rows: 30,
        name: 'xterm-256color',
        data(terminal, chunk) {
          clearTimeout(pendingInspection);
          const lines = (pending + decoder.decode(chunk, { stream: true })).split(/[\r\n]+/);
          pending = lines.pop()!.slice(-16384);
          for (const line of lines) inspect(line, terminal, false);
          if (pending || recentLines.length > 0) {
            // A PTY draw can end without a newline or split a URL/prompt across reads.
            // Keep the tail for the next read and inspect after output settles.
            pendingInspection = setTimeout(() => {
              inspect(pending, terminal, true);
            }, googleOAuthUrl(pending) ? Math.max(ptyOutputSettleMs, 250) : ptyOutputSettleMs);
          }
        },
      },
    });
  } catch {
    return null;
  }
  const timer = setTimeout(() => {
    timedOut = true;
    proc.kill('SIGKILL');
  }, timeoutMs);
  try {
    const status = await proc.exited;
    return timedOut ? null : status;
  } finally {
    clearTimeout(timer);
    clearTimeout(pendingInspection);
    proc.terminal?.close();
  }
}
