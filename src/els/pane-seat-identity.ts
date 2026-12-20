import type { ElsResult } from './core.js';
import { kindOfCommand } from './foreground.js';
import type { Pane } from './space.js';

/** Inputs used to infer seat identity when opening a pane. */
export interface NewPaneSeatIdentity {
  readonly cwd: string;
  readonly command: readonly string[];
  /** Persistent display identity, not an authorization principal. */
  readonly seatIdentity?: string;
  /** DEMO-FANOUT-LIVE-OP-SEAT: the verified caller pane that opened this one through the tool door — a worker child. */
  readonly parentPane?: string;
}

/** Return an existing seat pane or a refusal before opening a unique seat in the owner process. */
export function checkUniqueSeat(core: { list(): ElsResult }, seat: string, cwd: string): ElsResult | undefined {
  if (!/^[A-Z][A-Z0-9_-]{0,63}$/.test(seat) || !cwd.endsWith(`/seats/${seat}`)) {
    return { exitCode: 2, message: 'els seat: invalid unique seat' };
  }
  const listed = core.list();
  if (listed.exitCode !== 0) return listed;
  const panes = (JSON.parse(listed.message) as { panes: { seat: string | null; state: string; ptyId: string; pane: string; address: string }[] }).panes;
  const existing = panes.filter(p => p.seat === seat && p.state !== 'exited' && p.ptyId && p.pane);
  if (existing.length && /^HAND[-_]/i.test(seat)) return { exitCode: 1, message: `Seat ${seat} is already running at ${existing[0]!.address}` };
  if (existing.length > 1) return { exitCode: 1, message: `els seat: multiple live tabs for ${seat}; choose one explicitly` };
  if (existing.length === 1) return { exitCode: 0, message: JSON.stringify({ pane: existing[0]!.pane, address: existing[0]!.address, existing: true }) };
}

/** ELS-NEW-SEAT-MAIL-ROUTE-FU: infer only agent panes in a seat directory; shells and worker children are never seats. */
export function inferredNewPaneSeat(input: NewPaneSeatIdentity): string | undefined {
  if (input.seatIdentity) return input.seatIdentity.toUpperCase();
  if (input.parentPane) return undefined;
  const kind = kindOfCommand(input.command);
  if (!['eln', 'codex', 'claude', 'grok'].includes(kind) && !shellExecsAgent(input.command)) return undefined;
  const candidate = seatOf(input.cwd);
  if (!candidate) return undefined;
  const seat = candidate.toUpperCase();
  return /^[A-Z][A-Z0-9_-]{0,63}$/u.test(seat) ? seat : undefined;
}

/** Observers share a seat's cwd, but are not the seat and must not receive its badges or coordinator role. */
export function paneSeat(pane: Pane): string | null {
  if (pane.kind !== 'pty' || pane.parentPane) return null;
  const args = pane.command;
  if (pane.title.startsWith('▦ ') || args.some(arg => /(?:^|\/)fed-board\.sh$/.test(arg)) ||
      args.some((arg, i) => arg === 'release' && args[i + 1] === 'graph' && args[i + 2] === 'board') ||
      args.some((arg, i) => arg === 'side' && args[i + 1] === 'channel' && args[i + 2] === 'view') ||
      args.some((arg, i) => arg === 'side' && args[i + 1] === 'element' && args[i + 2] === 'host')) return null;
  if (pane.seatIdentity) return pane.seatIdentity;
  // Legacy seat tabs lack explicit identity. Hands run `…/bin/elanous --resume <id>`, `…/bun …/elanous.mjs …` or
  // `codex -p seat`, so any agent command in a seat directory is that seat — only a plain shell there is not.
  const executable = (args[0] ?? '').split('/').pop() ?? '';
  return PLAIN_SHELLS.has(executable) && !shellExecsAgent(args) ? null : seatOf(pane.cwd);
}

/** Interactive shells opened in a seat directory are terminals, not the seat (`-zsh`/`login` = login-shell argv0). */
const PLAIN_SHELLS: ReadonlySet<string> = new Set(['sh', 'zsh', '-zsh', 'bash', 'fish', 'login']);

/**
 * REMOTE-HAND-HND-POOL (CEO 11-30 09:4x): a shell that only runs a script which ends by `exec`-ing an agent is that agent, not an
 * interactive terminal. The remote hand door (kit/remote-hand · `zsh -lc 'export PATH=… ELANOUS_TRACK=HAND-21 …; exec eln'`)
 * opens every remote hand this way, so its pane listed `seat: null` and HQ saw 14 hands as «no pane» (fed snapshot · hand tab
 * health). Only `<shell> -c|-lc <script>` with a trailing `exec <eln|elanous|codex|claude|grok>` counts — a bare `zsh` stays a terminal.
 */
export function shellExecsAgent(args: readonly string[]): boolean {
  if (args.length !== 3 || !/^-[a-z]*c[a-z]*$/u.test(args[1] ?? '')) return false;
  return /(?:^|[;&|\n]\s*)exec\s+(?:\S*\/)?(?:eln|elanous|codex|claude|grok)(?:\s[^;&|\n]*)?\s*$/u.test((args[2] ?? '').trim());
}

/** The seat a pane belongs to by its cwd (`…/seats/<SEAT>/…`), or null when the pane has no seat folder — the OP seat-mail badge (#22 주소록 cwd 규약). */
export function seatOf(cwd: string): string | null {
  const i = cwd.lastIndexOf('/seats/');
  if (i < 0) return null;
  const seat = cwd.slice(i + '/seats/'.length).split('/')[0] ?? '';
  return seat.length > 0 ? seat : null;
}
