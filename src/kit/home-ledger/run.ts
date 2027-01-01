// HOME-LEDGER run — one pass over the own machines: one listing each, the second question only where a new name shows, ONE ledger at
// HQ (<state>/home-ledger/ledger.jsonl: a line when an entry is first read, a line when it is gone), last.json (the number pair per
// machine, the hourly line) and one line to the maker for each new entry. Started by the HEAL server steps (graphs/triggers/recipes.yaml
// `home-ledger`), or by hand: `eln host outside --tick`. Off (home-ledger.yaml#on 0) it reads no machine and says so.
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { hostLayoutHomeDirs } from '../../worker/host-layout.js';
import { countOf, detailScript, foldHome, LISTING_SCRIPT, newOurs, parseDetail, parseHomeLedgerPolicy, parseListing, reportLine,
  type HomeDetail, type HomeLedgerLine, type HomeLedgerPolicy, type HomeLedgerRow, type HostCount } from './index.js';

export interface HomeLedgerHost { readonly host: string; readonly hq: boolean }
export interface HomeLedgerDeps {
  readonly policy: HomeLedgerPolicy;
  readonly hosts: readonly HomeLedgerHost[];
  /** runs a read-only script on a machine; status 0 and the whole output, or anything else for «no answer» */
  readonly ask: (host: HomeLedgerHost, script: string, ms: number) => Promise<{ status: number | null; stdout: string }>;
  readonly tell: (line: HomeLedgerLine, from: string) => void;
  readonly heldAtHq?: (commit: string) => boolean | null;
  readonly now: () => Date;
  readonly allowed?: ReadonlySet<string>;
}
export type HostAnswer = (HostCount & { read: true; added: number; gone: number }) | { read: false; why: string };
export interface HomeLedgerLast { readonly at: string; readonly on: 0 | 1; readonly hosts: Record<string, HostAnswer>; readonly line: string }

export const homeLedgerDir = (stateRoot: string): string => join(stateRoot, 'home-ledger');

type LedgerEvent = ({ event: 'seen' } & HomeLedgerRow) | { event: 'gone'; host: string; path: string; firstSeen: string; at: string } | { event: 'read'; host: string; at: string };

/** The ledger folded to its rows, and the machines that were read at least once. A line that cannot be read is skipped, never guessed. */
export function readHomeLedger(stateRoot: string): { rows: HomeLedgerRow[]; read: Set<string> } {
  let source = '';
  try { source = readFileSync(join(homeLedgerDir(stateRoot), 'ledger.jsonl'), 'utf8'); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
  const rows = new Map<string, HomeLedgerRow>(), read = new Set<string>();
  const key = (host: string, path: string, firstSeen: string) => `${host}\n${path}\n${firstSeen}`;
  for (const line of source.split('\n')) {
    if (!line) continue;
    let e: LedgerEvent;
    try { e = JSON.parse(line) as LedgerEvent; } catch { continue; }
    if (e.event === 'read') read.add(e.host);
    else if (e.event === 'seen') { const { event: _event, ...row } = e; void _event; rows.set(key(row.host, row.path, row.firstSeen), row); }
    else if (e.event === 'gone') { const k = key(e.host, e.path, e.firstSeen), row = rows.get(k); if (row) rows.set(k, { ...row, goneAt: e.at }); }
  }
  return { rows: [...rows.values()], read };
}

function writeJson(path: string, value: unknown): void { const tmp = `${path}.${process.pid}.tmp`; writeFileSync(tmp, `${JSON.stringify(value, null, 1)}\n`); renameSync(tmp, path); }

/** One pass. A machine that gives no whole answer keeps its rows and is named «not read»; the others go on. */
export async function homeLedgerTick(stateRoot: string, d: HomeLedgerDeps): Promise<HomeLedgerLast> {
  const dir = homeLedgerDir(stateRoot), at = d.now();
  mkdirSync(dir, { recursive: true });
  if (d.policy.on !== 1) {
    const last: HomeLedgerLast = { at: at.toISOString(), on: 0, hosts: {}, line: 'Ours outside the root: not counted (home-ledger.yaml#on is 0)' };
    writeJson(join(dir, 'last.json'), last);
    return last;
  }
  const allowed = d.allowed ?? new Set(hostLayoutHomeDirs());
  const before = readHomeLedger(stateRoot);
  const answers = await Promise.all(d.hosts.map(async (h): Promise<[string, HostAnswer, LedgerEvent[], HomeLedgerLine[]]> => {
    try {
      const listed = await d.ask(h, LISTING_SCRIPT, d.policy.probeMs);
      const entries = listed.status === 0 ? parseListing(listed.stdout) : null;
      if (!entries) return [h.host, { read: false, why: listed.status === 0 ? 'the listing was not whole' : 'no answer' }, [], []];
      const open = before.rows.filter(r => r.host === h.host && !r.goneAt);
      const fresh = newOurs({ policy: d.policy, allowed, open, entries });
      // The process table costs more than the listing (minutes on a machine with a slow disk), so only a new name asks for it, and
      // never on the first reading: what lay there before anybody counted has no running maker to name.
      let detail: HomeDetail | null = null;
      if (fresh.length && before.read.has(h.host)) {
        const more = await d.ask(h, detailScript(fresh.filter(e => e.kind === 'dir').map(e => e.name)), d.policy.detailMs);
        detail = more.status === 0 ? parseDetail(more.stdout) : null;
      }
      const f = foldHome({ host: h.host, now: at, policy: d.policy, allowed, open, readBefore: before.read.has(h.host), entries, detail, heldAtHq: d.heldAtHq });
      const events: LedgerEvent[] = [...f.added.map(r => ({ event: 'seen' as const, ...r })),
        ...f.gone.map(r => ({ event: 'gone' as const, host: r.host, path: r.path, firstSeen: r.firstSeen, at: at.toISOString() })),
        ...(before.read.has(h.host) ? [] : [{ event: 'read' as const, host: h.host, at: at.toISOString() }])];
      return [h.host, { read: true, ...f.count, added: f.added.length, gone: f.gone.length }, events, f.lines];
    } catch (e) { return [h.host, { read: false, why: e instanceof Error ? e.message.slice(0, 120) : 'error' }, [], []]; } // not-policy: length of one reason
  }));
  const events = answers.flatMap(a => a[2]);
  if (events.length) appendFileSync(join(dir, 'ledger.jsonl'), events.map(e => `${JSON.stringify(e)}\n`).join(''));
  // A line that could not be sent stops nothing: the row is in the ledger and the next pass does not send it again, so it is counted here.
  let unsent = 0;
  for (const line of answers.flatMap(a => a[3])) { try { d.tell(line, d.policy.from); } catch { unsent++; } }
  const hosts = Object.fromEntries(answers.map(a => [a[0], a[1]]));
  const last: HomeLedgerLast = { at: at.toISOString(), on: 1, hosts,
    line: reportLine(hosts) + (unsent ? ` · ${unsent} lines could not be sent` : '') };
  writeJson(join(dir, 'last.json'), last);
  return last;
}

/** What `eln host outside` prints without --tick: the last numbers and the open rows that are ours. Reads files only. */
export function homeLedgerView(stateRoot: string, policy: HomeLedgerPolicy, now: Date): { last: HomeLedgerLast | null; counts: Record<string, HostCount>; rows: HomeLedgerRow[] } {
  let last: HomeLedgerLast | null = null;
  try { last = JSON.parse(readFileSync(join(homeLedgerDir(stateRoot), 'last.json'), 'utf8')) as HomeLedgerLast; } catch { last = null; }
  const rows = readHomeLedger(stateRoot).rows.filter(r => r.class === 'ours' && !r.goneAt);
  const counts: Record<string, HostCount> = {};
  for (const host of new Set(rows.map(r => r.host))) counts[host] = countOf(rows.filter(r => r.host === host), now, policy);
  return { last, counts, rows };
}

// ── live ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

export function loadHomeLedgerPolicy(stateRoot?: string): HomeLedgerPolicy {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { policiesDir, withOpsValuesText } = require('../ops-values/reader.js') as typeof import('../ops-values/reader.js');
  return parseHomeLedgerPolicy(withOpsValuesText('home-ledger.yaml', readFileSync(join(policiesDir(), 'home-ledger.yaml'), 'utf8'), { stateRoot }));
}

export async function liveHomeLedgerDeps(stateRoot: string): Promise<HomeLedgerDeps> {
  const policy = loadHomeLedgerPolicy(stateRoot);
  const { resourceFacts } = await import('../resource-facts/facts.js');
  const { roomClass } = await import('../../guardian/host-room-table.js');
  const { liveSsh } = await import('../host-readiness/live.js');
  const { DEFAULT_HQ_REPO_SEGMENTS } = await import('../resource-facts/defaults.js');
  const { openMsgStore } = await import('../../msg/msg-store.js');
  const { appendOnce } = await import('../../msg/append-once.js');
  const hosts = policy.on === 1 ? resourceFacts({ fresh: true }).hosts.filter(h => (h.state ?? 'active') === 'active' && policy.classes.includes(roomClass(h))).map(h => ({ host: h.host, hq: h.hq })) : [];
  const repo = join(homedir(), ...DEFAULT_HQ_REPO_SEGMENTS);
  return {
    policy, hosts, now: () => new Date(),
    // HQ is this machine: no ssh to itself.
    ask: async (h, script, ms) => {
      if (!h.hq) { const r = await liveSsh(h.host, script, ms); return { status: r.status, stdout: r.stdout }; }
      const r = spawnSync('sh', ['-c', script], { encoding: 'utf8', timeout: ms, maxBuffer: 16 * 1024 * 1024 }); // not-policy: room for one process table
      return { status: r.status, stdout: r.stdout ?? '' };
    },
    heldAtHq: (commit) => {
      const r = spawnSync('git', ['-C', repo, 'cat-file', '-e', `${commit}^{commit}`], { encoding: 'utf8', timeout: policy.probeMs, env: { ...process.env, GIT_NO_LAZY_FETCH: '1' } });
      return r.error ? null : r.status === 0;
    },
    tell: (line, from) => {
      mkdirSync(join(stateRoot, 'msg'), { recursive: true });
      const mail = openMsgStore(join(stateRoot, 'msg/messages.db'));
      try { appendOnce(mail, line.key, () => ({ from, to: line.to, intent: 'info' as const, needsAck: false, refs: [...line.refs], body: line.body })); }
      finally { mail.close(); }
    },
  };
}

/** `eln host outside --tick`: one JSON line for the trigger recipe ({"outcome":"ok",…}); never throws. */
export async function runHomeLedgerCli(o: { tick?: boolean; json?: boolean; stateRoot?: string }, write: (s: string) => void = s => console.log(s)): Promise<number> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { effectiveInstanceRoot } = require('../../instance/resolve.js') as typeof import('../../instance/resolve.js');
  const stateRoot = o.stateRoot ?? effectiveInstanceRoot();
  try {
    if (o.tick) {
      const last = await homeLedgerTick(stateRoot, await liveHomeLedgerDeps(stateRoot));
      write(JSON.stringify({ outcome: 'ok', ...last }));
      return 0;
    }
    const view = homeLedgerView(stateRoot, loadHomeLedgerPolicy(stateRoot), new Date());
    if (o.json) { write(JSON.stringify(view)); return 0; }
    write(view.last ? `${view.last.line} (read ${view.last.at})` : 'No reading yet.');
    for (const r of view.rows) write([r.host, r.path, r.kind, r.firstSeen, r.maker ?? 'unknown', r.evidenceLine, r.heldAtHq === null ? 'HQ copy not known' : r.heldAtHq ? 'held at HQ' : 'not held at HQ'].join('\t'));
    return 0;
  } catch (e) {
    write(JSON.stringify({ outcome: 'fail', why: e instanceof Error ? e.message : String(e) }));
    return 1;
  }
}
