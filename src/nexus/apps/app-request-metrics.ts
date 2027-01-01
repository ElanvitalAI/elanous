import { createHash, randomBytes } from 'node:crypto';
import { appendFileSync, closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

type StatusClass = '2xx' | '4xx' | '5xx' | 'other';
type Row = {
  slug: string;
  at: string;
  hour: string;
  day: string;
  path: string;
  status: number;
  statusClass: StatusClass;
  latencyMs: number;
  bytes: number | null;
  visitorHash: string | null;
};

export interface AppRequestMetricsSummary {
  requests: number;
  errors: number;
  errorRate: number;
  medianResponseTimeMs: number | null;
  tailResponseTimeMs: number | null;
  bytesSent: number | null;
}

export interface AppRequestMetrics extends AppRequestMetricsSummary {
  lastRequestAt: string | null;
  statuses: Record<string, number>;
  hourly: Record<string, number>;
  statusClasses: Record<'2xx' | '4xx' | '5xx', number>;
  dailyDistinctVisitors: Record<string, number>;
  today: AppRequestMetricsSummary;
  sevenDay: AppRequestMetricsSummary;
  slowestPaths: readonly { path: string; medianResponseTimeMs: number; requests: number }[];
}

function statusClass(status: number): StatusClass {
  if (status >= 200 && status < 300) return '2xx';
  if (status >= 400 && status < 500) return '4xx';
  if (status >= 500 && status < 600) return '5xx';
  return 'other';
}

function percentile(values: number[], fraction: number): number | null {
  if (!values.length) return null;
  values.sort((a, b) => a - b);
  if (fraction === 0.5 && values.length % 2 === 0) {
    return (values[values.length / 2 - 1]! + values[values.length / 2]!) / 2;
  }
  return values[Math.min(values.length - 1, Math.ceil(values.length * fraction) - 1)] ?? null;
}

function summary(rows: readonly Row[]): AppRequestMetricsSummary {
  const latencies = rows.map(row => row.latencyMs);
  const errors = rows.filter(row => row.statusClass === '4xx' || row.statusClass === '5xx').length;
  return {
    requests: rows.length,
    errors,
    errorRate: rows.length ? errors / rows.length : 0,
    medianResponseTimeMs: percentile(latencies, 0.5),
    tailResponseTimeMs: percentile(latencies, 0.95),
    bytesSent: rows.some(row => typeof row.bytes !== 'number' || !Number.isFinite(row.bytes) || row.bytes < 0) ? null : rows.reduce((total, row) => total + (row.bytes ?? 0), 0),
  };
}

/** Local-only request metrics. The input address is used transiently for a daily hash and never written. */
export function createAppRequestMetrics(directory: string, options: { now?: () => Date; retentionDays?: number; platform?: NodeJS.Platform } = {}) {
  const now = options.now ?? (() => new Date());
  const retentionDays = Math.max(1, Math.floor(options.retentionDays ?? 8));
  const salts = new Map<string, Buffer>();
  // Windows has no owner/group/other bits: node reports 0o666 for every folder there, so the check would refuse all of them.
  const modeBits = (options.platform ?? process.platform) === 'win32' ? 0 : 0o077;
  let trimmedOn = '';
  const path = join(directory, 'requests.jsonl');

  function privateFd(flags: number): number {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const dir = lstatSync(directory);
    if (!dir.isDirectory() || dir.isSymbolicLink() || (dir.mode & modeBits) !== 0 || (process.getuid && dir.uid !== process.getuid())) throw new Error('untrusted metrics directory');
    const fd = openSync(path, flags | constants.O_NOFOLLOW, 0o600);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || (stat.mode & modeBits) !== 0 || (process.getuid && stat.uid !== process.getuid())) {
      closeSync(fd);
      throw new Error('untrusted metrics file');
    }
    return fd;
  }

  function saltFor(day: string): Buffer {
    const existing = salts.get(day);
    if (existing) return existing;
    const salt = randomBytes(32);
    salts.set(day, salt);
    for (const key of salts.keys()) if (key !== day) salts.delete(key);
    return salt;
  }

  const keepFrom = (): string => new Date(now().getTime() - retentionDays * 86_400_000).toISOString();

  /** Once a day: what is past its days leaves the file. A failure leaves the file as it was. */
  function trim(day: string): void {
    if (trimmedOn === day) return;
    trimmedOn = day;
    const beside = `${path}.${process.pid}.tmp`;
    try {
      const kept = readRows();
      writeFileSync(beside, kept.map(row => JSON.stringify(row) + '\n').join(''), { mode: 0o600, flag: 'wx' });
      renameSync(beside, path);
    } catch { rmSync(beside, { force: true }); }
  }

  function readRows(): Row[] {
    let text = '';
    try {
      const fd = privateFd(constants.O_RDONLY);
      try { text = readFileSync(fd, 'utf8'); } finally { closeSync(fd); }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    const cutoff = keepFrom();
    return text.split('\n').filter(Boolean).flatMap(line => {
      try {
        const row = JSON.parse(line) as Row;
        return row.at >= cutoff && typeof row.slug === 'string' && typeof row.path === 'string' ? [row] : [];
      } catch { return []; }
    });
  }

  return {
    record(slug: string, request: Request, response: Response, startedAt: number, address?: string) {
      const observedAt = now();
      const iso = observedAt.toISOString();
      const day = iso.slice(0, 10);
      const requestPath = new URL(request.url).pathname;
      const visitorHash = address
        ? createHash('sha256').update(saltFor(day)).update(slug).update('\0').update(address).digest('hex')
        : null;
      // Body length is unknown until delivery; never drain or tee an app stream for metrics.
      const row: Row = {
        slug,
        at: iso,
        hour: `${iso.slice(0, 13)}:00Z`,
        day,
        path: requestPath,
        status: response.status,
        statusClass: statusClass(response.status),
        latencyMs: Math.max(0, performance.now() - startedAt),
        bytes: response.body === null ? 0 : null,
        visitorHash,
      };
      trim(day);
      const fd = privateFd(constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND);
      try { appendFileSync(fd, JSON.stringify(row) + '\n'); } finally { closeSync(fd); }
    },
    read(slug: string): AppRequestMetrics {
      const rows = readRows().filter(row => row.slug === slug);
      const today = now().toISOString().slice(0, 10);
      const sevenDayCutoff = new Date(now().getTime() - 7 * 86_400_000).toISOString();
      const todayRows = rows.filter(row => row.day === today);
      const sevenDayRows = rows.filter(row => row.at >= sevenDayCutoff);
      const all = summary(rows);
      const distinct = new Map<string, Set<string>>();
      for (const row of rows) if (row.visitorHash) (distinct.get(row.day) ?? (distinct.set(row.day, new Set()), distinct.get(row.day)!)).add(row.visitorHash);
      const byPath = new Map<string, Row[]>();
      for (const row of sevenDayRows) (byPath.get(row.path) ?? (byPath.set(row.path, []), byPath.get(row.path)!)).push(row);
      const slowestPaths = [...byPath.entries()]
        .map(([pathName, pathRows]) => ({ path: pathName, medianResponseTimeMs: percentile(pathRows.map(row => row.latencyMs), 0.5) ?? 0, requests: pathRows.length }))
        .sort((a, b) => b.medianResponseTimeMs - a.medianResponseTimeMs || b.requests - a.requests)
        .slice(0, 5);
      return {
        ...all,
        lastRequestAt: rows.reduce<string | null>((latest, row) => !latest || row.at > latest ? row.at : latest, null),
        statuses: rows.reduce<Record<string, number>>((counts, row) => { counts[String(row.status)] = (counts[String(row.status)] ?? 0) + 1; return counts; }, {}),
        hourly: rows.reduce<Record<string, number>>((counts, row) => { counts[row.hour] = (counts[row.hour] ?? 0) + 1; return counts; }, {}),
        statusClasses: {
          '2xx': rows.filter(row => row.statusClass === '2xx').length,
          '4xx': rows.filter(row => row.statusClass === '4xx').length,
          '5xx': rows.filter(row => row.statusClass === '5xx').length,
        },
        dailyDistinctVisitors: Object.fromEntries([...distinct].map(([day, visitors]) => [day, visitors.size])),
        today: summary(todayRows),
        sevenDay: summary(sevenDayRows),
        slowestPaths,
      };
    },
  };
}
