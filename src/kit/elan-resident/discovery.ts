// kit/elan-resident discovery — workers from the live ledgers (DSP-TO-ELAN ④). A resident Elan counts the workers the world has,
// not the ones one view happened to read.
//
// S: 12-03 the VM hand launcher (vm-hand.sh → bind-row-vm) bound 18 new hands as seat-registry rows (host · target `els:<pane>`
//    · wake els) on two cloud hosts. The pool view finds a pane by its seat field or a `/seats/<SEAT>` cwd only — a pane that
//    carries neither is «no pane», and a host whose panes were not listed at all is indistinguishable from «no hand».
// A: one pure join: registry rows (wake els · target els:<local>) ⊕ the federation pane rows (address `<host>:<local>`) →
//    the state the pane says (IDLE → idle · busy → working · EXITED → gone) for every worker the body does not already see live,
//    and «unobserved» for a row whose host listed no pane at all (counted apart, never as idle and never silently dropped).
export interface RegistryWorkerRow { readonly address: string; readonly host: string; readonly target?: string; readonly wake: string; readonly runtime?: string }
export interface PaneRow { readonly address?: unknown; readonly host?: unknown; readonly status?: unknown; readonly model?: unknown; readonly stalled?: unknown }
export interface DiscoveredWorker {
  readonly seat: string; readonly host: string; readonly state: 'idle' | 'working'; readonly since?: number; readonly runtime?: string;
  /** WORKER-UNIFY-V2: the brain the pane reports (els origin `model` · validated there) — the registry row's runtime is not it. */
  readonly model?: string;
  /** WORKER-UNIFY census: the pane's federation address (`<host>:<local>`). */
  readonly address: string;
  /** WORKER-UNIFY census: the origin server says the pane is stalled (status STALLED or its `stalled` decision) — a VM hand bound
   *  only as a registry row stalls like a local one (12-03: discovery folded STALLED into «working»). */
  readonly stalled?: boolean;
  readonly via: 'registry-target';
}
export interface Discovery { readonly found: readonly DiscoveredWorker[]; readonly unobserved: readonly { readonly seat: string; readonly host: string }[] }

const BUSY = new Set(['WORKING', 'STALLED', 'WAITING_REPLY', 'WAITING_APPROVAL', 'BLOCKED']);
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** Pure. `live` = seats the body already reads with a live pane (they are not re-derived) · `isWorker` = the body's worker rule
 *  (a hand, not a coordinator / judge). `panes` null = the listing itself failed → every candidate is unobserved. */
export function discoverWorkers(input: { readonly registry: readonly RegistryWorkerRow[]; readonly panes: readonly PaneRow[] | null; readonly live: ReadonlySet<string>; isWorker(seat: string): boolean }): Discovery {
  const found: DiscoveredWorker[] = []; const unobserved: Array<{ seat: string; host: string }> = [];
  const hostsListed = new Set((input.panes ?? []).map(p => str(p.host) || str(p.address).split(':')[0]!).filter(Boolean));
  for (const row of input.registry) {
    const seat = row.address.toUpperCase();
    const m = /^els:(.+)$/u.exec(row.target ?? '');
    if (row.wake !== 'els' || !m || input.live.has(seat) || !input.isWorker(seat)) continue;
    const local = m[1]!;
    const pane = (input.panes ?? []).find(p => str(p.address) === `${row.host}:${local}` || (str(p.host) === row.host && str(p.address) === local));
    if (!pane) { if (input.panes === null || !hostsListed.has(row.host)) unobserved.push({ seat, host: row.host }); continue; }
    const st = pane.status as { state?: unknown; since?: unknown } | undefined;
    const state = str(st?.state);
    if (!state || state === 'EXITED') continue;
    found.push({ seat, host: row.host, state: BUSY.has(state) ? 'working' : 'idle', ...(typeof st?.since === 'number' ? { since: st.since } : {}), ...(row.runtime ? { runtime: row.runtime } : {}), ...(str(pane.model) ? { model: str(pane.model) } : {}), address: str(pane.address).includes(':') ? str(pane.address) : `${row.host}:${local}`, ...(state === 'STALLED' || pane.stalled === true ? { stalled: true } : {}), via: 'registry-target' });
  }
  return { found, unobserved };
}

/** Pure: fold discovered workers into a body's worker list — a «no-pane» row of the same seat takes the pane's state (a ledger
 *  cell it owns keeps it working); a seat the list lacks joins. */
export function mergeDiscovered<T extends { readonly seat: string; readonly state: string; readonly cell?: string }>(workers: readonly T[], d: Discovery, make: (w: DiscoveredWorker, prev: T | undefined) => T): T[] {
  const out = [...workers];
  for (const w of d.found) {
    const i = out.findIndex(x => x.seat.toUpperCase() === w.seat);
    if (i >= 0 && out[i]!.state !== 'no-pane') continue;
    const next = make(w, i >= 0 ? out[i] : undefined);
    if (i >= 0) out[i] = next; else out.push(next);
  }
  return out;
}
