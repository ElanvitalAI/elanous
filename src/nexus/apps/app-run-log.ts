import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { safeText } from '../../app-run/redact.js';

export type AppLogStream = 'stdout' | 'stderr';

export interface AppRunLogPolicy {
  readonly maxFileBytes?: number;
  readonly maxFiles?: number;
  readonly maxLineBytes?: number;
}

export interface AppRunLogRecord {
  readonly time: string;
  readonly stream: AppLogStream;
  readonly version: string;
  readonly line?: string;
  readonly truncated?: boolean;
  readonly binaryBytes?: number;
}

export interface AppRunLogQuery {
  readonly since?: string;
  readonly errorsOnly?: boolean;
  readonly limit?: number;
}

export interface AppRunLogStore {
  readonly directory: string;
  append(stream: AppLogStream, chunk: Uint8Array | string): void;
  flush(): void;
  read(query?: AppRunLogQuery): AppRunLogRecord[];
  close(): void;
}

const DEFAULT_POLICY: Required<AppRunLogPolicy> = {
  maxFileBytes: 64 * 1024,
  maxFiles: 4,
  maxLineBytes: 16 * 1024,
};
const SEGMENT = /^segment-(\d+)\.jsonl$/u;

function safeId(value: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(value)) throw new Error('invalid app log identity');
  return value;
}
function isBinary(bytes: Buffer): boolean {
  if (bytes.includes(0)) return true;
  const decoded = bytes.toString('utf8');
  return !Buffer.from(decoded, 'utf8').equals(bytes);
}
function truncateLine(line: string, maxBytes: number): { line: string; truncated: boolean } {
  const bytes = Buffer.from(line, 'utf8');
  if (bytes.byteLength <= maxBytes) return { line, truncated: false };
  const suffix = ' … [truncated]';
  const room = Math.max(0, maxBytes - Buffer.byteLength(suffix, 'utf8'));
  return { line: bytes.subarray(0, room).toString('utf8') + suffix, truncated: true };
}
function parseSegment(path: string): AppRunLogRecord[] {
  const records: AppRunLogRecord[] = [];
  for (const row of readFileSync(path, 'utf8').split('\n')) {
    if (!row) continue;
    try {
      const parsed = JSON.parse(row) as AppRunLogRecord;
      if ((parsed.stream === 'stdout' || parsed.stream === 'stderr') && typeof parsed.time === 'string'
        && typeof parsed.version === 'string') records.push(parsed);
    } catch { /* a torn final record is ignored; completed segments remain readable */ }
  }
  return records;
}

/** Read an existing log directory without creating or modifying it. The caller must
 * resolve and authorize the directory before calling this function. */
export function readAppRunLogDirectory(directory: string, query: AppRunLogQuery = {}): AppRunLogRecord[] {
  const records = readdirSync(directory).filter(name => SEGMENT.test(name)).sort()
    .flatMap(name => parseSegment(join(directory, name)));
  const current = join(directory, 'current.jsonl');
  if (existsSync(current)) records.push(...parseSegment(current));
  const since = query.since ? Date.parse(query.since) : Number.NaN;
  const filtered = records.filter(record => (!query.errorsOnly || record.stream === 'stderr')
    && (!Number.isFinite(since) || Date.parse(record.time) >= since));
  return query.limit && query.limit > 0 ? filtered.slice(-Math.floor(query.limit)) : filtered;
}

export function createAppRunLog(input: {
  readonly root: string;
  readonly ownerId: string;
  readonly runId: string;
  readonly version: string;
  readonly secrets?: readonly string[];
  readonly now?: () => Date;
  readonly policy?: AppRunLogPolicy;
}): AppRunLogStore {
  const ownerId = safeId(input.ownerId);
  const runId = safeId(input.runId);
  const version = input.version.slice(0, 128);
  const policy = { ...DEFAULT_POLICY, ...input.policy };
  policy.maxLineBytes = Math.min(policy.maxLineBytes, policy.maxFileBytes - 256);
  if (!Number.isInteger(policy.maxFileBytes) || policy.maxFileBytes < 1024
    || !Number.isInteger(policy.maxFiles) || policy.maxFiles < 1
    || !Number.isInteger(policy.maxLineBytes) || policy.maxLineBytes < 64) {
    throw new Error('invalid app log policy');
  }
  const directory = join(input.root, 'logs', ownerId, runId);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  chmodSync(directory, 0o700);
  const current = join(directory, 'current.jsonl');
  const secrets = [...new Set((input.secrets ?? []).filter(value => value.length > 0))].sort((a, b) => b.length - a.length);
  const now = input.now ?? (() => new Date());
  const pending: Record<AppLogStream, Buffer> = { stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
  const discarding: Record<AppLogStream, boolean> = { stdout: false, stderr: false };
  let closed = false;
  let nextSegment = readdirSync(directory).reduce((max, name) => {
    const match = SEGMENT.exec(name);
    return match ? Math.max(max, Number(match[1]) + 1) : max;
  }, 0);

  const mask = (line: string): string => safeText(line, secrets);
  const rotate = (): void => {
    if (!existsSync(current) || statSync(current).size === 0) return;
    renameSync(current, join(directory, `segment-${String(nextSegment++).padStart(8, '0')}.jsonl`));
    const segments = readdirSync(directory).filter(name => SEGMENT.test(name)).sort();
    for (const name of segments.slice(0, Math.max(0, segments.length - (policy.maxFiles - 1)))) rmSync(join(directory, name), { force: true });
  };
  const appendRecord = (record: AppRunLogRecord): void => {
    const encoded = Buffer.from(JSON.stringify(record) + '\n', 'utf8');
    if (existsSync(current) && statSync(current).size + encoded.byteLength > policy.maxFileBytes) rotate();
    appendFileSync(current, encoded, { mode: 0o600 });
    chmodSync(current, 0o600);
  };
  const writeLine = (stream: AppLogStream, raw: Buffer): void => {
    if (isBinary(raw)) {
      appendRecord({ time: now().toISOString(), stream, version, binaryBytes: raw.byteLength });
      return;
    }
    const limited = truncateLine(mask(raw.toString('utf8').replace(/\r$/u, '')), policy.maxLineBytes);
    appendRecord({ time: now().toISOString(), stream, version, line: limited.line, ...(limited.truncated ? { truncated: true } : {}) });
  };
  const flushStream = (stream: AppLogStream): void => {
    if (pending[stream].byteLength) {
      let text = pending[stream].toString('utf8');
      // A later chunk could complete a secret whose prefix ends this buffer.
      let prefixLength = 0;
      for (const secret of secrets) {
        for (let length = Math.min(secret.length - 1, text.length); length > prefixLength; length--) {
          if (text.endsWith(secret.slice(0, length))) { prefixLength = length; break; }
        }
      }
      if (prefixLength > 0) text = `${text.slice(0, -prefixLength)}[redacted · ${prefixLength} characters]`;
      writeLine(stream, Buffer.from(text));
      pending[stream] = Buffer.alloc(0);
    }
  };
  const append = (stream: AppLogStream, chunk: Uint8Array | string): void => {
    if (closed) return;
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    if (isBinary(bytes)) {
      flushStream(stream);
      discarding[stream] = false;
      writeLine(stream, bytes);
      return;
    }
    if (discarding[stream]) {
      const newline = bytes.indexOf(10);
      if (newline < 0) return;
      discarding[stream] = false;
      append(stream, bytes.subarray(newline + 1));
      return;
    }
    pending[stream] = Buffer.concat([pending[stream], bytes]);
    let newline = pending[stream].indexOf(10);
    while (newline >= 0) {
      writeLine(stream, pending[stream].subarray(0, newline));
      pending[stream] = pending[stream].subarray(newline + 1);
      newline = pending[stream].indexOf(10);
    }
    if (pending[stream].byteLength > policy.maxLineBytes) {
      // An unfinished value may cross this limit; never persist its prefix.
      appendRecord({ time: now().toISOString(), stream, version, line: '[truncated]', truncated: true });
      pending[stream] = Buffer.alloc(0);
      discarding[stream] = true;
    }
  };
  return {
    directory,
    append,
    flush() { flushStream('stdout'); flushStream('stderr'); },
    read(query = {}) {
      return readAppRunLogDirectory(directory, query);
    },
    close() {
      if (closed) return;
      flushStream('stdout');
      flushStream('stderr');
      closed = true;
    },
  };
}
