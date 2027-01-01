// RAIL-PLACE-ON-LAST-GOOD-VERSION — which installation a new batch runs on. Work goes to the newest version that has finished work; a new
// version first gets its canary or one small batch; a failed one gets nothing. No proof yet is never a reason to stop the fleet: on
// 12-22 none of 21 canary rows had passed, so «passed versions only» would have refused every host.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { canaryLedger } from './fleet-canary-ledger.js';
import { canaryPolicy } from '../kit/pr-steward/fleet-canary.js';

export interface PlacementVersion { sha: string; root: string; home: string }
/** What one host has installed: the newest proven version, the one its pointer names, and any other recent one that is not blocked.
 *  An unproven old one is no fallback: a new spot still carries the version of its image, weeks behind. */
export interface InstalledVersions { good: PlacementVersion | null; current: PlacementVersion | null; other: PlacementVersion | null; /** the pointer names this blocked version */ stopped?: string }
export interface VersionWork { version?: { sha: string }; versionTrial?: true; versionWorked?: true; /** why a trial that finished nothing counts against the version · null = not the version's fault */ versionFault?: string | null; state: string;
  /** who paid for the trial's brain */ brain?: { payer: string }; outcomes?: readonly { class: string; reason: string; failureClass?: string }[] }
export interface VersionState { good: string[]; blocked: string[]; why: Record<string, string>; /** the last one HQ installed, unless it is blocked */ newest?: string; /** all that HQ installed, last first */ installs?: string[] }
/** A new version that has not finished work yet: when it began to wait, and whether its owners were told. */
export type VersionWatch = Record<string, { since: string; told?: string }>;
export const TRIAL = 'fleet-trial';

/** Proof is a passed canary or finished work. A timeout or an operator's open is neither. Newest first. */
export function versionState(root: string, batches: readonly VersionWork[] = []): VersionState {
  if (!existsSync(join(root, 'fleet-canary.sqlite'))) return { good: [], blocked: [], why: {} };
  const db = canaryLedger(root), p = canaryPolicy();
  const gates = p.gates.length ? p.gates : p.goals.map((_, i) => i);
  try {
    const why: Record<string, string> = {}, blocked = new Set<string>(), good = new Map<string, string>();
    for (const [sha, at] of db.query('SELECT installSha, at FROM installs').values() as [string, string][]) {
      const results = db.query('SELECT row FROM results WHERE installSha=?').values(sha).map(([row]) => JSON.parse(String(row)));
      const capsules = db.query("SELECT row FROM subagent_canaries WHERE json_extract(row,'$.installSha')=?").values(sha).map(([row]) => JSON.parse(String(row)).state);
      const regression = results.find(r => !r.observed && p.regressions.has(r.reason))?.reason ?? (capsules.includes('held') ? 'capsule canary held' : null);
      if (regression) { blocked.add(sha); why[sha] = `canary: ${regression}`; continue; }
      if (capsules.length ? capsules.every(s => s === 'open')
        : gates.filter(i => results.some(r => r.goal === p.goals[i]!.kind + '-' + sha.slice(0, 12) + '-' + (i + 1) &&
          r.stage === p.pass.stage && r.reason === p.pass.reason && r.sha && r.pr)).length >= (p.required || gates.length)) good.set(sha, at);
    }
    for (const [sha, at] of db.query('SELECT installSha, at FROM decisions WHERE by=?').values(TRIAL) as [string, string][]) good.set(sha, at);
    const failed = new Map<string, string[]>();
    for (const b of batches) if (b.version && b.versionTrial && !b.versionWorked && b.versionFault) failed.set(b.version.sha, [...failed.get(b.version.sha) ?? [], b.versionFault]);
    // One brain failing twice may be that brain: agy timed out in 21 of the day's missions (12-22). The next trial uses another one, and only
    // the same result blocks. Where no other brain can be had, twice as many failures decide.
    const payers = (sha: string) => new Set(batches.filter(b => b.version?.sha === sha && b.versionTrial && b.versionFault && b.brain).map(b => b.brain!.payer));
    for (const [sha, faults] of failed) if (faults.length >= p.trial.failMax && (payers(sha).size !== 1 || faults.length >= 2 * p.trial.failMax) && !good.has(sha)) { blocked.add(sha); why[sha] = `first batches finished nothing: ${faults.join(' | ')}`; }
    const installs = (db.query('SELECT installSha FROM installs ORDER BY at DESC').values() as [string][]).map(([sha]) => sha), last = installs[0];
    return { why, installs, ...(last && !blocked.has(last) ? { newest: last } : {}), blocked: [...blocked], good: [...good].filter(([sha]) => !blocked.has(sha)).sort((a, b) => b[1].localeCompare(a[1])).map(([sha]) => sha) };
  } finally { db.close(); }
}

/** Pure: the version for this host, and the new one that may take one small batch first. null = every installed version failed. */
export function chooseVersion(host: InstalledVersions, state: VersionState, batches: readonly VersionWork[]): { version: PlacementVersion; trial: PlacementVersion | null } | null {
  const { good, current, other } = host;
  // A host rolled back to an older proven version stays on it.
  const version = current && state.good.includes(current.sha) ? current : good ?? current ?? other;
  if (!version) return null;
  const waiting = batches.some(b => b.versionTrial && b.state === 'placed' && b.version?.sha === current?.sha);
  return { version, trial: current && current.sha !== version.sha && !waiting ? current : null };
}

/** Pure: may a goal that needs `floor` run on `sha`? HQ's own installs say which came first. Without a floor, or with one HQ never installed,
 *  only the last install will do; so will none that HQ does not know. */
export function fromVersion(state: VersionState, sha: string, floor: string | undefined): boolean {
  const all = state.installs ?? [];
  if (!all.length || sha === state.newest || (!floor && !state.newest)) return true;
  const from = floor ? all.findIndex(s => s.startsWith(floor)) : -1, at = all.indexOf(sha);
  return at >= 0 && at <= from;
}

/** The oldest build HQ installed that holds `fix`, counted back from the last one · null = not even the last one holds it. */
export function oldestBuildWith(installs: readonly string[], holds: (sha: string) => boolean): string | null {
  let found: string | null = null;
  for (const sha of installs) { if (!holds(sha)) break; found = sha; }
  return found;
}

/** A finished trial that delivered nothing: the cause that counts against the version, or null when every goal ended for a reason that is
 *  not the version's (the host went away, the brain is out of quota, nothing was started). An unknown cause counts. */
export function trialFault(b: VersionWork, notVersion: (outcome: { reason: string; failureClass?: string }) => boolean): string | null {
  if (!b.outcomes?.length) return b.state === 'harvested' ? 'no result was recorded' : null;
  const bad = b.outcomes.find(o => !notVersion(o));
  return bad ? `${bad.failureClass ?? bad.class}: ${bad.reason.replace(/\s+/g, ' ').slice(-160)}` : null;
}

/** Pure: start the clock of a new version. A rail every half hour must not restart it, so an untested version hands its clock on. */
export function watchVersion(watch: VersionWatch, sha: string, state: VersionState, now: Date): Date {
  const proven = Object.keys(watch).filter(s => state.good.includes(s)).map(s => watch[s]!.since).sort().at(-1);
  if (proven) for (const s of Object.keys(watch)) if (watch[s]!.since <= proven && !state.blocked.includes(s)) delete watch[s];
  const waiting = Object.entries(watch).filter(([s]) => !state.blocked.includes(s)).map(([, w]) => w.since).sort()[0];
  watch[sha] ??= { since: state.blocked.includes(sha) ? now.toISOString() : waiting ?? now.toISOString() };
  return new Date(watch[sha]!.since);
}

/** Real work finished on a version. When its canary never measured it, the ledger says so: this is work standing in, not a passed canary. */
export function recordVersionWork(root: string, sha: string, batch: string, at: Date): void {
  if (!existsSync(join(root, 'fleet-canary.sqlite'))) return;
  const { good, blocked } = versionState(root);
  if (good.includes(sha) || blocked.includes(sha)) return;
  const db = canaryLedger(root);
  try {
    const last = db.query('SELECT row FROM results WHERE installSha=? ORDER BY rowid DESC LIMIT 1').get(sha) as { row: string } | null;
    db.query(`INSERT INTO decisions VALUES (?,?,?,?) ON CONFLICT(installSha) DO UPDATE SET by=excluded.by, reason=excluded.reason, at=excluded.at`)
      .run(sha, TRIAL, `Canary not measured (${last ? JSON.parse(last.row).reason : 'no result'}); real work stood in: ${batch}`, at.toISOString());
  } finally { db.close(); }
}

/** Also serialized into the host probe: only installed immutable directories with matching metadata qualify. */
export function installedVersions(prefix: string, good: readonly string[], blocked: readonly string[], since = ''): InstalledVersions | null {
  const fs = process.getBuiltinModule('fs') as typeof import('node:fs');
  const path = process.getBuiltinModule('path') as typeof import('node:path');
  const read = (dir: string) => {
    try {
      const meta = JSON.parse(fs.readFileSync(path.join(dir, 'install.json'), 'utf8'));
      const root = fs.realpathSync(path.join(dir, 'node_modules', 'elanous'));
      return fs.statSync(path.join(root, 'bin', 'elanous.mjs')).isFile() && meta.commit ? { at: String(meta.installedAt ?? ''), v: { sha: String(meta.commit), root, home: prefix } } : null;
    } catch { return null; } // Deleted or incomplete version.
  };
  let names: string[];
  try { names = fs.readdirSync(path.join(prefix, 'versions')).filter(n => !n.startsWith('.')); } catch { return null; }
  const all = names.map(n => read(path.join(prefix, 'versions', n))).filter(x => x !== null && !blocked.includes(x.v.sha)) as { at: string; v: PlacementVersion }[];
  const current = read(path.join(prefix, 'current'))?.v;
  return { ...(current && blocked.includes(current.sha) ? { stopped: current.sha } : {}), good: good.map(sha => all.find(x => x.v.sha === sha)?.v).find(Boolean) ?? null, current: current && !blocked.includes(current.sha) ? current : null,
    other: all.filter(x => x.at >= since).sort((a, b) => b.at.localeCompare(a.at))[0]?.v ?? null };
}
