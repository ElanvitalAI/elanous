import type { DesktopTerminalLiveness } from '../../maturity/desktop-terminal-launchers.js';

/** The desktop panes' shells only: their ids are `split-…` (pane-split-state newSplitTerminalId). */
const PANE_TERMINAL_RE = /^split-[\w.-]{1,120}$/;

export interface DesktopTerminalStatusDeps {
  readonly authorize: (req: Request) => boolean;
  readonly list: () => ReadonlyArray<{ terminalId: string; isAlive: boolean; lastOutputAt: number }>;
}

/** GET /v1/desktop/terminal-status — read-only: which pane shells the daemon holds, alive, and when they last printed. */
export async function handleDesktopTerminalStatus(req: Request, deps: DesktopTerminalStatusDeps): Promise<Response> {
  if (!deps.authorize(req)) return Response.json({ error: 'unauthorized' }, { status: 401 });
  if (req.method !== 'GET') return Response.json({ error: 'method-not-allowed' }, { status: 405 });
  const seen = new Set<string>();
  const terminals: DesktopTerminalLiveness[] = [];
  for (const entry of deps.list()) {
    if (!PANE_TERMINAL_RE.test(entry.terminalId) || seen.has(entry.terminalId)) continue;
    seen.add(entry.terminalId);
    terminals.push({ terminalId: entry.terminalId, alive: entry.isAlive, lastOutputAt: entry.lastOutputAt });
  }
  return Response.json({ terminals }, { headers: { 'cache-control': 'no-store' } });
}
