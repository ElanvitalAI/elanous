import { DESKTOP_MODE_QUERY } from '../../lib/desktop-space';

const PTY_QUERY_KEY = 'pty';

export function termWorkbenchHref(currentHref: string): string {
  const url = new URL(currentHref);
  url.searchParams.delete('new-chat');
  url.searchParams.set(DESKTOP_MODE_QUERY, 'terminal');
  return `${url.pathname}${url.search}${url.hash}`;
}

export function termPtySelectionHref(currentHref: string, terminalId: string): string | null {
  const url = new URL(currentHref);
  if (url.searchParams.get(PTY_QUERY_KEY) === terminalId) return null;
  url.searchParams.set(PTY_QUERY_KEY, terminalId);
  return `${url.pathname}${url.search}${url.hash}`;
}
