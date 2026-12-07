import { tmpdir } from 'node:os';
import { stripVTControlCharacters } from 'node:util';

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
): Promise<number | null> {
  const decoder = new TextDecoder();
  const openedUrls = new Set<string>();
  let pending = '';
  let pendingInspection: ReturnType<typeof setTimeout> | undefined;
  let googleSelected = false;
  let exitRequested = false;
  let timedOut = false;
  function inspect(line: string, terminal: Bun.Terminal) {
    const text = stripVTControlCharacters(line).trim();
    // A clean Antigravity profile starts with Google OAuth highlighted.
    if (!googleSelected && /^>\s*1\. Google OAuth$/i.test(text)) {
      googleSelected = true;
      terminal.write('\r');
    }
    const url = googleOAuthUrl(text);
    if (url && !openedUrls.has(url)) {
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
        cols: 160,
        rows: 30,
        name: 'xterm-256color',
        data(terminal, chunk) {
          clearTimeout(pendingInspection);
          const lines = (pending + decoder.decode(chunk, { stream: true })).split(/[\r\n]+/);
          pending = lines.pop()!.slice(-16384);
          for (const line of lines) inspect(line, terminal);
          if (pending) {
            // A PTY draw can end without a newline or split a URL across reads.
            // Keep the tail for the next read and inspect it after output settles.
            pendingInspection = setTimeout(() => inspect(pending, terminal), ptyOutputSettleMs);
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
