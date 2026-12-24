// Read-only probes. Never forward command stderr or arbitrary ledger text into the guardian's facts.
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { seatStateRoot } from '../../seat/seat-identity.js';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { BACKUP_POLICY_PATH, kstSec } from '../../hq/dr-failover-door.js';
import { standbyClaimNames } from '../../hq/dr-failover-liveness.js';
import { loadDrLadderPolicy } from '../../hq/dr-ladder.js';
import { tailscaleRunner, type GcloudRunner, type GcloudResult } from '../../res-graphs/service-host-gcp.js';
import { execOnHost } from '../host-exec/index.js';
import type { BoardPolicy, DrIn, DrItem } from './situation-board.js';

export interface DrReaders {
  gcloud: GcloudRunner;
  tailscale: GcloudRunner;
  ledger(path: string, rows: number, timeoutMs: number): string;
}

class Unreachable extends Error {}
const live: DrReaders = {
  gcloud(args, opts = {}) {
    const envFile = join(process.env.ELANOUS_SEAT_STATE ?? seatStateRoot(), 'OP/tools/gcp-auto-env.sh');
    const r = spawnSync('bash', ['-c', '[ -r "$1" ] && . "$1"; shift; exec gcloud "$@"', 'backup-read', envFile, ...args], {
      encoding: 'utf8', input: opts.input, timeout: opts.timeoutMs ?? 180_000, maxBuffer: 16 * 1024 * 1024,
    });
    return { status: r.status, stdout: String(r.stdout ?? ''), stderr: String(r.stderr ?? r.error?.message ?? '') };
  },
  tailscale: tailscaleRunner,
  ledger(path, rows, timeoutMs) {
    const { hqArbiterHost } = require('../../hq/hq.js') as typeof import('../../hq/hq.js');
    const host = hqArbiterHost();
    if (host === 'local') return readFileSync(join(homedir(), path), 'utf8');
    const quoted = "'" + path.replaceAll("'", "'\\''") + "'";
    const r = execOnHost({ host, command: `tail -n ${rows} -- "$HOME"/${quoted}`, timeoutMs, kind: 'probe' });
    if (r.status !== 'ok') throw new Unreachable(`ssh ${r.status}`);
    if (r.stdoutTruncated) throw new Unreachable('truncated ledger');
    return r.stdout;
  },
};

function output(tool: string, r: GcloudResult): string {
  if (r.status !== 0) {
    const reason = tool === 'gcloud' && /reauthentication failed/i.test(r.stderr)
      ? 'login expired' : /timeout|timed ?out/i.test(r.stderr) || (r.status === null && !r.stderr)
        ? 'timeout' : `exit ${r.status ?? 'unknown'}`;
    throw new Unreachable(`${tool} ${reason}`);
  }
  return r.stdout;
}

const iso = (t: number) => new Date(t).toISOString();
function freshness(at: number, now: number, limit: number) {
  if (!Number.isFinite(at) || at > now) throw new Unreachable('invalid timestamp');
  const since = at + limit * 60_000;
  return { at: iso(at), ok: now <= since, since: iso(since), why: `limit ${limit}m` };
}

function backup(d: DrItem, p: BoardPolicy, now: number, readers: DrReaders) {
  const chain = parse(readFileSync(BACKUP_POLICY_PATH, 'utf8')) as {
    destinations: { enabled?: boolean; kind: string; uri: string }[]; rpo: Record<string, number>;
  };
  const limit = chain.rpo[p.backupRpoKey];
  if (!Number.isFinite(limit)) throw new Unreachable('missing RPO policy');
  const dest = chain.destinations.find(x => x.enabled !== false && x.kind === 'gcs');
  if (!dest?.uri.startsWith('gs://')) throw new Unreachable('no GCS destination');
  const uri = `${dest.uri}/${d.remote}`;
  const text = output('gcloud', readers.gcloud(['storage', 'ls', '-l', uri, '--quiet'], { timeoutMs: p.remoteTimeoutMs }));
  const row = text.split('\n').map(line => line.trim().split(/\s+/)).find(cols => cols[2] === uri);
  if (!row) throw new Unreachable('LATEST metadata missing');
  return freshness(Date.parse(row[1]!), now, Math.max(1, Math.min(525600, limit)));
}

function tailnet(p: BoardPolicy, now: number, readers: DrReaders) {
  const target = loadDrLadderPolicy().promotion.cloudTarget;
  const s = JSON.parse(output('tailscale', readers.tailscale(['status', '--json'], { timeoutMs: p.remoteTimeoutMs })));
  if (!s?.Peer || typeof s.Peer !== 'object' || Array.isArray(s.Peer) || (s.BackendState && s.BackendState !== 'Running'))
    throw new Unreachable('tailnet unavailable');
  const names = standbyClaimNames(target, Object.values(s.Peer));
  if (!names) throw new Unreachable('missing peer name');
  const ok = names.length <= p.maxNameClaims;
  // First sight in the board cache dates contention. A new snapshot must not reset the ladder.
  return { at: iso(now), ok, since: null, why: `${names.length} claims (max ${p.maxNameClaims})` };
}

function liveness(d: DrItem, p: BoardPolicy, now: number, readers: DrReaders) {
  const { paths } = loadDrLadderPolicy();
  const path = join(paths.stateDir, paths.livenessLedger);
  const lines = readers.ledger(path, p.historyRows, p.remoteTimeoutMs).trim().split('\n').slice(-p.historyRows).reverse();
  if (!lines[0] || !d.maxAgeMin) throw new Unreachable('missing liveness data or limit');
  // Walk back from the newest sample, retaining only rings broken throughout the run.
  let rings: string[] = [];
  let previous = '', days = 0, start = 0, latest = 0;
  let partial = false;
  for (const line of lines) {
    const row = JSON.parse(line);
    const sec = kstSec(row.at);
    if (sec === null || !Array.isArray(row.broken) || !row.broken.every((x: unknown) => typeof x === 'string' && /^[\w-]+$/.test(x)))
      throw new Unreachable('invalid liveness row');
    const day = row.at.slice(0, 10);
    if (!previous) {
      latest = sec * 1000;
      partial = row.unmeasured?.length > 0;
      rings = row.broken;
    } else {
      if (Date.parse(previous) - Date.parse(day) > 86400000 || sec * 1000 > start) break;
      const common = rings.filter(id => row.broken.includes(id));
      if (!common.length) break;
      rings = common;
    }
    if (!rings.length) break;
    if (day !== previous) days++;
    previous = day;
    start = sec * 1000;
  }
  const fresh = freshness(latest, now, d.maxAgeMin);
  const why = days ? `BROKEN ${rings.join(',').slice(0, 100)} ${days}d (limit ${p.brokenDays}d)` : 'no broken rings';
  if (days >= p.brokenDays) return { at: fresh.at, ok: false, since: iso(start), why };
  if (!fresh.ok) return { ...fresh, why: `stale ledger · ${fresh.why}` };
  if (partial) throw new Unreachable('unmeasured rings');
  return { ...fresh, why };
}

export function remoteDr(p: BoardPolicy, now: number, readers: DrReaders = live): DrIn[] {
  const results: DrIn[] = [];
  for (const d of p.dr) {
    if (!d.remote) continue;
    const id = d.id;
    try {
      const sample = id === 'backup-rpo' ? backup(d, p, now, readers)
        : id === 'tailnet-name' ? tailnet(p, now, readers)
        : id === 'liveness' ? liveness(d, p, now, readers) : null;
      if (sample) results.push({ id, status: 'measured', ...sample });
    } catch (e) {
      const why = e instanceof Unreachable ? e.message : /timeout|timed ?out/i.test(String(e)) ? 'timeout' : 'invalid or unreadable source';
      results.push({ id, status: 'unreachable', at: null, ok: null, why });
    }
  }
  return results;
}
