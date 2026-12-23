export type MissionDoor = 'native' | 'relay' | 'none';

export interface MissionDoorDecision {
  door: MissionDoor;
  why: string;
}

export function missionDoorFor(facts: {
  nativeLogin: boolean;
  relayCli: boolean;
  relayUrl: string | null;
  relayEnabled: boolean;
  /** why `relayCli` is false: which fact is missing */ relayWhy?: string;
}): MissionDoorDecision {
  if (facts.nativeLogin) return { door: 'native', why: 'Codex and GitHub authenticated' };
  if (!facts.relayEnabled) return { door: 'none', why: 'mission relay disabled by policy' };
  if (!facts.relayCli) return { door: 'none', why: facts.relayWhy ?? 'HQ relay check did not pass on this host' };
  if (!facts.relayUrl) return { door: 'none', why: 'HQ relay is not serving' };
  return { door: 'relay', why: 'worker supports HQ relay and HQ is serving' };
}

export type MissionLaunch = { agent: string; /** the codex login the mission must run on */ account?: string } | { agent: 'acp-hq-relay'; relayUrl: string; /** hq_relay backend drawn on HQ */ backend?: string };
export type RelayPreparation = { ok: true; url: string } | { ok: false; why: string };

/** The HQ ledger row of a static lease, as much as the relay door reads (src/secret/static-lease.ts StaticLeaseRecord · no value). */
export interface RelayLeaseRow { id: string; target: string; expiresAt: string; revokedAt?: string; revokePending?: boolean }

/** Pure: does this host hold a lease of `item` that lasts at least `needMs` more? */
export function relayLeaseLive(f: { leases: readonly RelayLeaseRow[]; item: string; host: string; nowMs: number; needMs: number }): boolean {
  const host = f.host.toLowerCase();
  return f.leases.some(l => l.id === f.item && l.target.toLowerCase() === host && !l.revokedAt && !l.revokePending
    && Date.parse(l.expiresAt) - f.nowMs >= f.needMs);
}

/** BRAIN-RELAY-SOURCE-MISSING (pure): may a relay mission start on `host`? The renewal CLI is the writer; when it refuses (a spot
 *  host is never in the static allow-list — its relay token is the guardian's onboarding lease, `relay_leases`), an active lease of
 *  the same item for this host that outlives the mission deadline is enough. Anything else = the capsule path, with the reason. */
export function relayPreparationFor(f: {
  url: string | null; renewed: boolean; leases: readonly RelayLeaseRow[]; item: string; host: string; nowMs: number; needMs: number;
}): RelayPreparation {
  if (!f.url) return { ok: false, why: 'HQ relay is not serving' };
  if (f.renewed) return { ok: true, url: f.url };
  return relayLeaseLive(f) ? { ok: true, url: f.url } : { ok: false, why: 'HQ relay lease renewal failed' };
}

const renewing = new Map<string, Promise<boolean>>();
/** What came within `waitMs`, else `late`. The question goes on. */
export async function inTime<T, L>(ask: Promise<T>, waitMs: number | undefined, late: L): Promise<T | L> {
  if (waitMs === undefined) return ask;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // waits no longer than one silent host may cost a pass; the question itself goes on
  try { return await Promise.race([ask, new Promise<L>(done => { timer = setTimeout(() => done(late), waitMs); })]); } finally { clearTimeout(timer); }
}
/** RELAY-KEY-STILL-LASTS (12-23 11:21Z: two renewals took 77 of the 150 s of a pass that placed one goal). A renewal is a command of its own and all of them
 *  wait at one lock, so a host whose key still lasts is not asked. A ledger that cannot be read says nothing: that host is asked. ROUND-ASKS-TOGETHER:
 *  a renewal under way is not started twice, and after `waitMs` a host without one is judged by the key it has while its renewal goes on. */
export async function relayKeys(hosts: readonly string[], side: number, ask: {
  lasts(host: string): boolean | Promise<boolean>; renew(host: string): Promise<boolean>; answer(host: string, renewed: boolean): RelayPreparation;
}, waitMs?: number): Promise<Map<string, RelayPreparation>> {
  const out = new Map<string, RelayPreparation>();
  const lasts = async (host: string): Promise<boolean> => { try { return await ask.lasts(host); } catch { return false; } };
  const renew = (host: string): Promise<boolean> => {
    const under = renewing.get(host);
    if (under) return under;
    const mine = (async () => { try { return await ask.renew(host); } finally { renewing.delete(host); } })();
    renewing.set(host, mine);
    return mine;
  };
  const say = (h: string, renewed: boolean): void => { try { out.set(h, ask.answer(h, renewed)); } catch { out.set(h, { ok: false, why: 'HQ relay preparation failed' }); } };
  const each = (todo: string[], run: (host: string) => Promise<void>): Promise<unknown> => Promise.all(Array.from({ length: Math.min(side, todo.length) }, async () => {
    for (let h = todo.shift(); h !== undefined; h = todo.shift()) await run(h);
  }));
  await inTime((async () => {
    const due: string[] = [];   // the keys that last are known first, so no renewal holds them up
    await each([...hosts], async h => { if (await lasts(h)) say(h, true); else due.push(h); });
    await each(due, async h => { let ok = false; try { ok = await renew(h); } catch { out.set(h, { ok: false, why: 'HQ relay preparation failed' }); return; } say(h, ok); });
  })(), waitMs, undefined);
  const said = new Map(out);
  for (const h of hosts) if (!said.has(h)) { say(h, false); said.set(h, out.get(h)!); }
  return said;
}
