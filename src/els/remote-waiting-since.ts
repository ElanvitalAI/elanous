// REMOTE-WAITING-FOREVER-NO-INCIDENT (12-17 · FU of UPDATE-ALL-REMOTE-WAITING-NOT-FAILED #47270): a remote tab answering `waiting`
// (turn boundary requested · the next wave verifies) is progress — but one that never moves must not hide. This ledger keeps, ACROSS
// waves, when each remote tab first answered waiting for a desired build; update-all's report turns «waiting longer than
// update-all.yaml build_lag.incident_threshold_min» into the existing remote-build-lag:<tab> incident (owner GUARDIAN via liaison).
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface WaitingSince { readonly since: string; readonly desired: string }
export type WaitingSinceMap = Record<string, WaitingSince>;

/** r1 m1: `problem` = the ledger exists but could not be read — its bytes were moved aside (never overwritten) and the caller must say so. */
export interface WaitingSinceRead { readonly map: WaitingSinceMap; readonly problem?: string }

export interface WaitingSinceIo {
  read(): WaitingSinceRead;
  write(map: WaitingSinceMap): void;
}

export function waitingSincePath(stateRoot: string): string { return join(stateRoot, 'els', 'update-all', 'remote-waiting-since.json'); }

export function fileWaitingSinceIo(stateRoot: string, now: () => Date = () => new Date()): WaitingSinceIo {
  const path = waitingSincePath(stateRoot);
  // r1 m1: an unreadable ledger is never silently «empty» — its bytes go to `<path>.corrupt-<ts>` (kept for the autopsy) before the
  // next write, and the read says why. Only an ABSENT file is a normal empty ledger.
  const setAside = (why: string): WaitingSinceRead => {
    const aside = `${path}.corrupt-${now().toISOString().replace(/[:.]/g, '-')}`;
    let kept = '';
    try { copyFileSync(path, aside); kept = ` · bytes kept at ${aside}`; } catch (e) { kept = ` · could not keep the bytes (${e instanceof Error ? e.message : String(e)})`; }
    return { map: {}, problem: `${why}${kept}` };
  };
  return {
    read: () => {
      if (!existsSync(path)) return { map: {} };
      let raw: unknown;
      try { raw = JSON.parse(readFileSync(path, 'utf8')) as unknown; }
      catch (e) { return setAside(`unreadable: ${e instanceof Error ? e.message : String(e)}`.slice(0, 200)); }
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return setAside('not a JSON object');
      const out: WaitingSinceMap = {};
      for (const [tab, v] of Object.entries(raw as Record<string, unknown>)) {
        const r = v as Partial<WaitingSince> | null;
        if (r && typeof r.since === 'string' && typeof r.desired === 'string' && !Number.isNaN(Date.parse(r.since))) out[tab] = { since: r.since, desired: r.desired };
      }
      return { map: out };
    },
    write: map => {
      mkdirSync(dirname(path), { recursive: true });
      const tmp = `${path}.tmp-${process.pid}`;
      writeFileSync(tmp, `${JSON.stringify(map)}\n`);
      renameSync(tmp, path);
    },
  };
}
