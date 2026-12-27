// HQ-MOVE-GOES-ON-PAST-A-SERVER-THAT-IS-OFF — who gets the new HQ's host key, how it is sent side by side under one time limit,
// and how a server that missed it gets it when it comes back. A server that is off never stops the HQ move.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { policiesDir } from '../kit/ops-values/reader.js';
import type { SshRunner } from './lease.js';

export interface HostKeySendPolicy {
  /** Servers written to at the same time. */
  readonly parallel: number;
  /** One server's limit, in seconds. */
  readonly serverSec: number;
  /** The limit for all of them together, in seconds. */
  readonly totalSec: number;
  /** Wait this long before asking a server that failed again. */
  readonly retryMin: number;
}

/** Read when asked, never on import: an app that ships without the file must still start. */
export function hostKeySendPolicy(): HostKeySendPolicy {
  const doc = parse(readFileSync(join(policiesDir(), 'hq-standby.yaml'), 'utf8')) as { replication?: { hostkey_send?: Record<string, unknown> } } | null;
  const row = doc?.replication?.hostkey_send;
  const value = (key: string): number => {
    const n = row?.[key];
    if (typeof n !== 'number' || !Number.isInteger(n) || n <= 0) throw new Error(`hq-standby policy: replication.hostkey_send.${key} must be a positive whole number`);
    return n;
  };
  return { parallel: value('parallel'), serverSec: value('server_sec'), totalSec: value('total_sec'), retryMin: value('retry_min') };
}

export interface LeftServer { readonly server: string; readonly why: string }

/** The ledger facts this needs (resource-facts HostFact). */
export interface ServerFact {
  readonly host: string;
  readonly hq?: boolean;
  readonly health: string;
  readonly state?: string;
  readonly source?: string;
  readonly roles: readonly string[];
}

const quote = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`;

/** Only our own live work servers are written to. A server customers use has no work role in the ledger, so it is never touched. */
export function workServersFor(servers: readonly string[], facts: readonly ServerFact[]): { send: string[]; left: LeftServer[] } {
  const rows = new Map(facts.map((f) => [f.host, f]));
  const send: string[] = [];
  const left: LeftServer[] = [];
  for (const server of new Set(servers)) {
    const f = rows.get(server);
    if (f?.hq) continue;
    const why = !f || f.source !== 'ledger' ? 'not in the ledger'
      : f.state !== undefined && f.state !== 'active' ? `the ledger says ${f.state}`
        : !f.roles.length ? 'the ledger gives it no work role'
          // `reserved` takes no new work but is up, and its running work still talks to the HQ.
          : f.health !== 'healthy' && f.health !== 'reserved' ? `the ledger says ${f.health}` : null;
    if (why) left.push({ server, why }); else send.push(server);
  }
  return { send, left };
}

export type SendOutcome = { readonly ok: boolean; readonly detail?: string };
export type SendToMany = (servers: readonly string[], script: string, input: string, policy: HostKeySendPolicy) => Map<string, SendOutcome>;

/** One server: stop its ssh at its own limit or at the common deadline, whichever comes first. Every job ends by itself. */
const sendOne = `d=$1; per=$2; end=$3; s=$4
left=$((end - $(date +%s)))
if [ "$left" -le 0 ]; then echo "not tried: the time for all servers was used up" > "$d/$s.err"; echo 1 > "$d/$s.rc"; exit 0; fi
[ "$left" -lt "$per" ] && per=$left
ssh -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=8 "$s" "$(cat "$d/command")" < "$d/input" > /dev/null 2> "$d/$s.err" & p=$!
( n=0; while [ "$n" -lt "$per" ] && kill -0 "$p"; do sleep 1; n=$((n+1)); done
  if kill -0 "$p"; then echo "no answer in $per s" > "$d/$s.late"; kill "$p"; fi ) > /dev/null 2>&1 &
wait "$p"; echo $? > "$d/$s.rc"
exit 0`;

export const sshToMany: SendToMany = (servers, script, input, policy) => {
  const dir = mkdtempSync(join(tmpdir(), 'hq-hostkey-send-'));
  const read = (name: string): string => { try { return readFileSync(join(dir, name), 'utf8').trim(); } catch { return ''; } };
  try {
    writeFileSync(join(dir, 'command'), `bash -c ${quote(script)}`);
    writeFileSync(join(dir, 'input'), input);
    const end = Math.floor(Date.now() / 1000) + policy.totalSec;
    spawnSync('xargs', ['-n', '1', '-P', String(policy.parallel), 'bash', '-c', sendOne, 'send', dir, String(policy.serverSec), String(end)],
      // The jobs stop themselves at the deadline. This outer limit only covers a shell that cannot.
      { input: `${servers.join('\n')}\n`, encoding: 'utf8', stdio: ['pipe', 'ignore', 'ignore'], timeout: (policy.totalSec + policy.serverSec) * 1000 });
    return new Map(servers.map((server) => [server, read(`${server}.rc`) === '0' ? { ok: true }
      : { ok: false, detail: read(`${server}.late`) || read(`${server}.err`).split('\n').at(-1) || `exit=${read(`${server}.rc`) || 'none'}` }]));
  } finally { rmSync(dir, { recursive: true, force: true }); }
};

export interface LeftHostKey {
  readonly host: string;
  readonly hostAliases: readonly string[];
  readonly publicKey: string;
  readonly generation: number;
  readonly left: readonly (LeftServer & { readonly triedAt?: string })[];
}

export const leftHostKeyPath = (stateRoot: string): string => join(stateRoot, 'hq', 'hostkey-left.json');

/** Put the names on the new HQ, where the return path reads them. Called after the promotion filled its state folder. */
export function leaveHostKeyNames(host: string, row: LeftHostKey, stateDir: string, run: SshRunner): { ok: boolean; detail: string } {
  const r = run(host, `set -eu\nd=${stateDir}/hq; mkdir -p "$d"\ncat > "$d/hostkey-left.json.tmp.$$"\nmv "$d/hostkey-left.json.tmp.$$" "$d/hostkey-left.json"`, JSON.stringify(row));
  return { ok: r.status === 0, detail: r.status === 0 ? '' : r.stderr.trim() || `exit=${r.status}` };
}

export function readLeftHostKey(stateRoot: string): LeftHostKey | null {
  let raw: string;
  try { raw = readFileSync(leftHostKeyPath(stateRoot), 'utf8'); } catch { return null; }
  const row = JSON.parse(raw) as LeftHostKey;
  return Array.isArray(row?.left) && typeof row.host === 'string' && typeof row.publicKey === 'string' ? row : null;
}

/**
 * The health tick calls this: a named server that is a live work server again gets the key now. A round asks at most `parallel`
 * servers, so the tick waits one server's limit at most. A failure keeps the name and is asked again after `retry_min`.
 */
export function sendLeftHostKeys(input: {
  readonly stateRoot: string;
  readonly now: Date;
  readonly facts: () => readonly ServerFact[];
  readonly send: (row: LeftHostKey, servers: readonly string[], policy: HostKeySendPolicy) => Map<string, SendOutcome>;
}): string[] {
  const row = readLeftHostKey(input.stateRoot);
  if (!row?.left.length) return [];
  const policy = hostKeySendPolicy();
  const waited = (at?: string): boolean => !at || input.now.getTime() - Date.parse(at) >= policy.retryMin * 60_000;
  const due = row.left.filter((l) => waited(l.triedAt)).map((l) => l.server);
  const servers = due.length ? workServersFor(due, input.facts()).send.slice(0, policy.parallel) : [];
  if (!servers.length) return [];
  const outcomes = input.send(row, servers, policy);
  const left = row.left.flatMap((l) => {
    const o = outcomes.get(l.server);
    return !o ? [l] : o.ok ? [] : [{ server: l.server, why: o.detail ?? 'unknown', triedAt: input.now.toISOString() }];
  });
  const path = leftHostKeyPath(input.stateRoot);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.tmp.${process.pid}`, JSON.stringify({ ...row, left }), { mode: 0o600 });
  renameSync(`${path}.tmp.${process.pid}`, path);
  return servers.map((s) => `${s} hq-hostkey=${outcomes.get(s)?.ok ? 'sent' : `failed: ${outcomes.get(s)?.detail ?? 'unknown'}`}`);
}
