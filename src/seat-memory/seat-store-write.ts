/** Named seat writes use the store's normal index, audit and refusal paths. */
import { DIRECTOR_SEAT, OP_ORGAN } from '../seat/director-seat.js';
import { PROXY_PRINCIPAL } from '../proxy/proxy-principal.js';
import { normalizeSeat, saveSeatMemory, seatMemoryDir, type SeatMemorySaveResult } from './seat-memory.js';

export const PROXY_SEAT = PROXY_PRINCIPAL;
export const PROXY_TARGET_SEAT = OP_ORGAN; // Default daily summary destination.

export type SeatWriteAuthority =
  | { readonly ok: true; readonly seat: string; readonly via: 'own' | 'proxy' }
  | { readonly ok: false; readonly line: string };

export function seatWriteAuthority(input: { readonly target: string; readonly caller: string | null | undefined }): SeatWriteAuthority {
  const raw = input.target ?? '';
  const seat = normalizeSeat(raw);
  if (!seat || seat !== raw.toUpperCase() || seat.startsWith('_')) return { ok: false, line: `memory: invalid --seat ${JSON.stringify(raw)} (a seat id: A-Z first, then A-Z 0-9 _ -)` };
  const caller = normalizeSeat(input.caller ?? '');
  if (!caller) return { ok: false, line: `memory: --seat ${seat} needs a caller seat (ELANOUS_TRACK, --from, or a seats/<SEAT> directory)` };
  if (caller === DIRECTOR_SEAT || caller === PROXY_SEAT) return { ok: true, seat, via: 'proxy' };
  if (caller === seat) return { ok: true, seat, via: 'own' };
  return { ok: false, line: `memory: ${caller} may not write the ${seat} seat store (own seat only)` };
}

/** `proxy-session-YYYY-MM-DD` in the host's local calendar day. */
export function proxySessionName(now: Date): string {
  const p = (n: number): string => String(n).padStart(2, '0');
  return `proxy-session-${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

/** The one daily proxy session entry: same name each day → the second sync of a day updates the first. */
export function syncProxySession(input: {
  readonly seat?: string; readonly caller?: string; readonly sourceEventId?: string;
  readonly body: string; readonly now?: Date; readonly dir?: string; readonly base?: string;
}): SeatMemorySaveResult {
  const now = input.now ?? new Date();
  const name = proxySessionName(now);
  const { seat = PROXY_TARGET_SEAT, caller = PROXY_SEAT, sourceEventId } = input;
  const auth = seatWriteAuthority({ target: seat, caller });
  if (!auth.ok) return { ok: false, error: auth.line };
  if (auth.via !== 'proxy') return { ok: false, error: 'Session summaries require a CEO proxy.' };
  const description = `Proxy session summary ${name.slice('proxy-session-'.length)} (source ${caller})`;
  return saveSeatMemory({ name, description, type: 'project', body: input.body, source: caller },
    input.dir ?? seatMemoryDir(auth.seat, input.base), auth.seat, {
      origin: 'memory-cli.sync-proxy',
      ...(sourceEventId ? { meta: { kind: '교정', scope: 'seat', sourceEventId, reason: description } } : {}),
    });
}
