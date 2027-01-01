import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { policiesDir } from '../kit/ops-values/reader.js';
import { parse } from 'yaml';
import { safeText } from './redact.js';
import { containsSecret } from '../nexus/apps/app-source-snapshot.js';

export interface BuildLogPolicy { readonly maxBytes?: number }
export interface BuildLogStep {
  readonly name: string;
  readonly startedAt: string;
  readonly endedAt?: string;
  readonly checkOutput?: string;
  readonly cause?: string;
  readonly outcome: 'in-progress' | 'passed' | 'failed';
  readonly failingLine?: string;
}
export interface BuildLog {
  readonly appId: string;
  readonly versionId: string;
  readonly steps: readonly BuildLogStep[];
  readonly outcome: 'in-progress' | 'passed' | 'failed';
  readonly cut: boolean;
}

export function loadBuildLogLimits(path = join(policiesDir(), 'app-build-log.yaml')): { min: number; default: number; max: number } {
  const doc: unknown = parse(readFileSync(path, 'utf8'));
  if (!doc || typeof doc !== 'object') throw new Error('invalid build log policy');
  const p = doc as Record<string, unknown>;
  const min = p.min_bytes, defaultBytes = p.default_bytes, max = p.max_bytes;
  if (p.version !== 1 || typeof min !== 'number' || typeof defaultBytes !== 'number' || typeof max !== 'number' ||
      !Number.isSafeInteger(min) || !Number.isSafeInteger(defaultBytes) || !Number.isSafeInteger(max) ||
      min < 512 || min > defaultBytes || defaultBytes > max) throw new Error('invalid build log policy');
  return { min, default: defaultBytes, max };
}
const REDACTED = '[REDACTED]';
function safe(value: string, label: string): string {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/u.test(value)) throw new Error(`invalid ${label}`);
  return value;
}
function mask(value: string, knownValues: readonly string[]): string {
  const hidden = safeText(value, knownValues);
  if (hidden !== value) return hidden;
  if (!containsSecret(value)) return value;
  const masked = value.replace(/([A-Za-z_][A-Za-z0-9]*(?:key|token|secret|password|authorization)[A-Za-z0-9_]*\s*[=:]\s*)([^\s,;]+)/giu, `$1${REDACTED}`)
    .replace(/(Bearer\s+)[^\s]+/giu, `$1${REDACTED}`)
    .replace(/([A-Za-z0-9_-]{20,})/gu, token => containsSecret(token) ? REDACTED : token);
  return containsSecret(masked) ? REDACTED : masked;
}
function sanitize(value: unknown, knownValues: readonly string[]): unknown {
  if (typeof value === 'string') return mask(value, knownValues);
  if (Array.isArray(value)) return value.map(item => sanitize(item, knownValues));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, sanitize(item, knownValues)]));
  return value;
}
function serialize(log: BuildLog, knownValues: readonly string[]): string { return JSON.stringify(sanitize(log, knownValues)); }
function bounded(log: BuildLog, maxBytes: number, knownValues: readonly string[]): BuildLog {
  if (Buffer.byteLength(serialize(log, knownValues)) <= maxBytes) return log;
  const steps = log.steps.map(step => ({ ...step }));
  const result: BuildLog = { ...log, steps, cut: true };
  while (Buffer.byteLength(serialize(result, knownValues)) > maxBytes) {
    let longest: { step: Record<string, unknown>; key: string; value: string } | undefined;
    for (const step of steps) {
      for (const key of ['checkOutput', 'cause', 'failingLine', 'name', 'startedAt', 'endedAt']) {
        const value = (step as unknown as Record<string, unknown>)[key];
        if (typeof value === 'string' && value.length > (longest?.value.length ?? 0)) {
          longest = { step: step as unknown as Record<string, unknown>, key, value };
        }
      }
    }
    if (longest && longest.value.length > 1) longest.step[longest.key] = longest.value.slice(0, Math.floor(longest.value.length / 2));
    else if (steps.length > 1) steps.shift();
    else throw new Error('build log limit too small');
  }
  return result;
}

export interface BuildLogStore {
  readonly path: string;
  write(step: BuildLogStep, outcome?: BuildLog['outcome']): BuildLog;
  read(): BuildLog | null;
}

export function createBuildLogStore(input: { root: string; appId: string; versionId: string; policy?: BuildLogPolicy; knownValues?: readonly string[] }): BuildLogStore {
  const appId = safe(input.appId, 'app id');
  const versionId = safe(input.versionId, 'version id');
  const limits = loadBuildLogLimits();
  const requested = input.policy?.maxBytes ?? limits.default;
  if (!Number.isSafeInteger(requested)) throw new Error('invalid build log policy');
  const maxBytes = Math.max(limits.min, Math.min(limits.max, requested));
  const knownValues = [...new Set((input.knownValues ?? []).filter(value => value.length > 0))];
  const path = join(input.root, '.private', appId, 'build-logs', `${versionId}.log`);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  chmodSync(dirname(path), 0o700);
  const read = (): BuildLog | null => {
    try { return JSON.parse(readFileSync(path, 'utf8')) as BuildLog; } catch { return null; }
  };
  const write = (step: BuildLogStep, outcome: BuildLog['outcome'] = step.outcome): BuildLog => {
    const previous = read();
    const next: BuildLog = { appId, versionId, steps: [...(previous?.steps ?? []), sanitize(step, knownValues) as BuildLogStep], outcome, cut: previous?.cut ?? false };
    const saved = bounded(next, maxBytes, knownValues);
    const final = serialize(saved, knownValues);
    const temp = `${path}.${process.pid}.tmp`;
    writeFileSync(temp, final, { encoding: 'utf8', mode: 0o600 });
    renameSync(temp, path);
    chmodSync(path, 0o600);
    return saved;
  };
  return { path, write, read };
}

export function readBuildLog(root: string, appId: string, versionId: string): BuildLog | null {
  return createBuildLogStore({ root, appId, versionId }).read();
}

export const BUILD_LOG_DEFAULT_MAX_BYTES = loadBuildLogLimits().default;
