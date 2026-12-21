import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { parseProcTable, PROC_TABLE_CMD } from '../host-load-relief/index.js';
import type { Proc, ReapCandidate, Registration, runShell } from './index.js';

export type BrowserShell = typeof runShell;
export type Candidate = ReapCandidate & { userDataDir?: string };

function policy() {
  const doc = parse(readFileSync(resolve(import.meta.dir, '../../../graphs/policies/orphan-headless-browser.yaml'), 'utf8'));
  const bounded = (n: number, max: number) => {
    if (!Number.isFinite(n)) throw new Error('Invalid browser reap policy');
    return Math.min(max, Math.max(1, Math.ceil(n)));
  };
  return {
    ageMs: bounded(doc.older_than_hours, 24 * 365) * 3_600_000,
    wait: bounded(doc.verify_after_seconds, 10),
    profiles: doc.temp_profiles.map((s: string) => {
      if (typeof s !== 'string' || !s.startsWith('^/') || !s.endsWith('$')) throw new Error('Expected a full temporary profile path pattern');
      return new RegExp(s, 'u');
    }) as RegExp[],
  };
}

const browser = /^(?:(?:\/[^\s/]+)*\/|\/Applications\/Google Chrome\.app\/Contents\/MacOS\/)?(?:google-chrome(?:-stable)?|Google Chrome|chrome|chromium(?:-browser)?)(?=\s|$)/iu;
const profile = (cmd: string) => {
  if (cmd.split(/\s--user-data-dir(?:=|\s|$)/u).length !== 2) return;
  return /\s--user-data-dir=(\S+)(?=\s+--|$)/u.exec(cmd)?.[1];
};

export function browserPlan(procs: readonly Proc[], registry: readonly Registration[], now: number,
  self: ReadonlySet<number>, exact: ReapCandidate[]): Candidate[] {
  const roots = procs.filter(p => browser.test(p.command) && !/\s--type[=\s]/u.test(p.command));
  if (!roots.length) return exact;
  // The generic expired-registration path must never bypass browser safeguards, even for helpers.
  const groups = new Set(roots.map(p => p.pgid));
  const out: Candidate[] = exact.filter(c => !groups.has(c.pgid));
  const pol = policy();
  for (const p of roots) {
    if (p.ppid !== 1 || p.pid <= 1 || p.pgid <= 1 || p.ageMs <= pol.ageMs ||
        !/\s--(?:headless(?:=\S+)?|remote-debugging-port=\d+)(?=\s|$)/u.test(p.command)) continue;
    const userDataDir = profile(p.command);
    if (!userDataDir || !pol.profiles.some(re => re.test(userDataDir))) continue;
    if (registry.some(r => r.pgid === p.pgid && !(Date.parse(r.at) + r.ttlMs <= now))) continue;
    const group = procs.filter(q => q.pgid === p.pgid);
    if (group.some(q => self.has(q.pid))) continue;
    // An abandoned group leader may be gone. Require every remaining member to descend
    // from this browser, with no second browser or conflicting profile in the group.
    const tree = new Set([p.pid]);
    for (let size = 0; size !== tree.size;) {
      size = tree.size;
      for (const q of group) if (tree.has(q.ppid) &&
        (browser.test(q.command) || /\/(?:Google Chrome|Chromium) Helper(?: \([^)]+\))?\s--/u.test(q.command)) && /\s--type=\S+/u.test(q.command) &&
        (!q.command.includes('--user-data-dir') || profile(q.command) === userDataDir)) tree.add(q.pid);
    }
    if (tree.size === group.length) out.push({ ...p, userDataDir, why: 'orphan headless browser' });
  }
  return out;
}

export function reapBrowser(host: string, c: Candidate, shell: BrowserShell): boolean {
  const read = (prefix = '') => {
    const r = shell(host, prefix + PROC_TABLE_CMD.replace('ps -axo', 'LC_ALL=C ps -ww -axo'));
    const table = r.ok && parseProcTable(r.out);
    // Reject partial reads, including malformed group members and empty verification output.
    return table && table.procs.length && table.procs.length === r.out.trim().split('\n').length - 1 ? table : null;
  };
  const fresh = read();
  if (!fresh) return false;
  const group = fresh.procs.filter(p => p.pgid === c.pgid);
  if (group.some(p => p.user !== fresh.user)) return false;
  const same = browserPlan(group, [], Date.now(), new Set(), []).some(p =>
    p.pid === c.pid && p.command === c.command && p.ageMs >= c.ageMs && p.userDataDir === c.userDataDir);
  if (!same) return false;
  // Recheck membership on the target after SSH setup. Only numeric identities enter the script.
  const members = group.map(p => `${p.pid}:${p.ppid}`).sort().join(' ');
  const guard = `actual=$(ps -axo pid=,ppid=,pgid= | awk '$3 == ${c.pgid} {print $1 ":" $2}' | LC_ALL=C sort | paste -sd ' ' -)
[ "$actual" = '${members}' ] || exit 1
`;
  const after = read(guard + `kill -TERM -${c.pgid} || exit 1; sleep ${policy().wait}; `);
  return !!after && !after.procs.some(p => p.pgid === c.pgid || p.pid === c.pid);
}
