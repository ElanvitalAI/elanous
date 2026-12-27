// The live rail watch measures both landing progress signals into one incident.
import { closeSync, fstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { parseCanaryPack, judgeReading } from '../../kit/canary/index.js';
import { readProbe, type CanaryDeps } from '../../loop-agent/v3/canary-kind.js';
import { loadIncidentPolicy, raise, type IncidentIo } from '../../kit/incident/index.js';
import { opsNumber, policiesDir } from '../../kit/ops-values/reader.js';
import { parse } from 'yaml';

/** An unreadable or truncated final row is unknown; never fall back to an older row. */
function readTail(path: string, cap: number): { text: string; mtimeMs: number } | null {
  let fd: number | undefined;
  try {
    fd = openSync(path, 'r');
    const stat = fstatSync(fd);
    const len = Math.min(stat.size, cap);
    const buffer = Buffer.alloc(len);
    const read = readSync(fd, buffer, 0, len, stat.size - len);
    if (read !== len) return null;
    const text = buffer.toString('utf8');
    if (stat.size > len && !text.includes('\n')) return null;
    return { text, mtimeMs: stat.mtimeMs };
  } catch { return null; } finally { if (fd !== undefined) closeSync(fd); }
}

export function tickRailStallIncident(stateRoot: string, now: Date, io?: IncidentIo): { train: number | null; land: number | null; incident: string | null } {
  const parsed = parseCanaryPack(readFileSync(join(policiesDir(), 'rail-canary.yaml'), 'utf8'));
  const landProbe = parsed.pack?.probes.find(p => p.id === 'land-tick-age');
  if (!landProbe) throw new Error('land-tick-age policy unavailable');
  const threshold = opsNumber('land-train.yaml#individual.stall_min', stateRoot);
  const cap = (parse(readFileSync(join(policiesDir(), 'stage-capacity.yaml'), 'utf8')) as { sources?: { train_tail_bytes?: unknown } }).sources?.train_tail_bytes;
  if (typeof cap !== 'number' || !Number.isSafeInteger(cap) || cap < 1) throw new Error('train tail policy unavailable');
  const trainProbe = { ...landProbe, read: { kind: 'file' as const, path: '{stateRoot}/land-graph/train.jsonl', format: 'jsonl-last' as const,
    json: { path: null, countPresent: null, sum: null, ageOf: 'at' }, maxAgeMin: null }, failIf: { over: threshold } };
  const deps = { vars: { stateRoot }, readFile: (path: string) => readTail(path, cap) } as unknown as CanaryDeps;
  const trainRaw = readProbe(trainProbe, deps, now);
  const landRaw = readProbe(landProbe, deps, now);
  const train = judgeReading(trainProbe, trainRaw, undefined, now.toISOString());
  const land = judgeReading(landProbe, landRaw, undefined, now.toISOString());
  if (train.ok === false || land.ok === false) {
    const incidentPolicy = loadIncidentPolicy().policy;
    if (!incidentPolicy) throw new Error('incident policy unavailable');
    const result = raise(io ?? { stateRoot, policy: incidentPolicy }, { key: 'land-tick-age', owner: 'TRAIN-MANAGER', by: 'rail-watch', severity: 'P0',
      detail: `Landing progress stalled: train last row ${train.value ?? 'unknown'} min; land-tick-age ${land.value ?? 'unknown'} min`, refs: ['land-tick-age'] }, now);
    if (result.outcome !== 'opened' && result.outcome !== 'merged') throw new Error(`landing stall incident not recorded: ${result.outcome}`);
    return { train: train.value, land: land.value, incident: result.outcome };
  }
  return { train: train.value, land: land.value, incident: null };
}
