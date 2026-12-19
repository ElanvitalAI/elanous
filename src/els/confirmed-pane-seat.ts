// The els server-confirmed seat of the calling pane — one lookup for every door that must not trust a typed identity
// (ELANOUS_TRACK / --by are exported by anyone). Same lookup as release-checklist-set-cli (CHECKLIST-GREEN-SIGNER-GUARD #134310 ·
// its copy folds into this one after SEAT-RENAME-DIRECTOR #48126 lands — not touched here to keep that PR conflict-free)
// so the host registry proposal door (GUARDIAN-DIRECTOR-PRIORITY) reads the same answer. undefined = not confirmable (no els
// context · server unreachable · no pane row · empty seat) — callers fail closed. Lazy imports keep the socket stack off the CLI graph.
import { parseElsLs } from './els-self-context.js';

export async function resolveServerConfirmedSeat(env: NodeJS.ProcessEnv = process.env): Promise<string | undefined> {
  const ws = env.ELANOUS_ELS_WS;
  const pane = env.ELANOUS_ELS_PANE;
  const socketPath = env.ELANOUS_ELS_SOCKET;
  if (!(ws && pane && socketPath)) return undefined;
  const { requestEls } = await import('./client.js');
  const ls = parseElsLs(await requestEls(socketPath, { op: 'ls' }));
  if (ls === null) return undefined;
  const samePane = (row: { pane?: string; address?: string }): boolean => row.pane === pane || row.address === pane;
  const mine = (ls.panes ?? []).find((row) => samePane(row) && row.workspace === ws) ?? (ls.panes ?? []).find(samePane) ?? null;
  const seat = typeof mine?.seat === 'string' ? mine.seat.trim() : '';
  return seat === '' ? undefined : seat;
}
