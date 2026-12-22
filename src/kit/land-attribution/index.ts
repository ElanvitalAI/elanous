import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { hostname as osHostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { Fact } from '../../fed-state/ledger.js';
import { parseLandingBody } from './body.js';
import { resolveSeatIdentity, type SeatIdentityEnv, type SeatIdentityInput } from '../../seat/seat-identity.js';

/** Enforcement date for missing attribution on push: warn-only before this instant, refuse on/after. */
export const ATTRIBUTION_ENFORCE_AT = '2026-12-07T00:00:00.000Z';
export const ATTRIBUTION_ENFORCE_MS = Date.parse(ATTRIBUTION_ENFORCE_AT);

export type AuthorBucket = 'hand' | 'tc' | 'harness-ta' | 'claude-op' | 'bot' | 'unidentified';
export const AUTHOR_BUCKETS: readonly AuthorBucket[] = ['hand', 'tc', 'harness-ta', 'claude-op', 'bot', 'unidentified'] as const;

export interface AuthorFingerprint {
  readonly seat: string | null;
  readonly runtime: string | null;
  readonly model: string | null;
  readonly run: string | null;
  readonly host: string | null;
}

export interface ResolveAuthorFingerprintInput {
  readonly cwd: string;
  readonly env?: SeatIdentityEnv;
  readonly home?: string;
  readonly registry?: SeatIdentityInput['registry'];
  readonly hostname?: () => string;
}

export interface ParsedAttribution {
  readonly seat: string | null;
  readonly runtime: string | null;
  readonly model: string | null;
  readonly run: string | null;
  readonly host: string | null;
  readonly bucket: AuthorBucket;
  readonly unidentified: boolean;
  readonly mixed: boolean;
  readonly conflictSeats: readonly string[];
  readonly conflictRuntimes: readonly string[];
  readonly warning: string | null;
}

export interface PushAttributionDecision {
  readonly allowed: boolean;
  readonly warn: boolean;
  readonly code: 'ok' | 'missing-attribution' | 'mixed-author-attribution';
  readonly message: string | null;
  readonly parsed: ParsedAttribution;
}

export interface LandAttributionSummary {
  readonly byBody?: Readonly<Record<string, number>>;
  readonly total: number;
  readonly attributed: number;
  readonly unidentified: number;
  readonly mixed: number;
  readonly byBucket: Readonly<Record<AuthorBucket, number>>;
  readonly contributions?: readonly LandContribution[];
  readonly warnings: readonly { readonly ref: string | null; readonly warning: string; readonly mixedAuthors?: readonly string[] }[];
}

const clean = (v: string | undefined | null): string | null => {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t.length > 0 ? t : null;
};

const SAFE_TOKEN = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,127}$/;
const safeToken = (v: string | undefined | null): string | null => {
  const t = clean(v);
  return t && SAFE_TOKEN.test(t) ? t : null;
};

export function normalizeAttributionRuntime(raw: string | null | undefined): string | null {
  const t = clean(raw)?.toLowerCase();
  if (!t) return null;
  if (t === 'codex' || t === 'codex-cli') return 'codex-cli';
  if (t === 'claude' || t === 'claude-code') return 'claude-code';
  if (t === 'ta' || t === 'harness' || t === 'self-implement') return 'harness';
  if (t === 'eln' || t === 'elanous') return 'eln';
  if (t === 'bot') return 'bot';
  return SAFE_TOKEN.test(t) ? t : null;
}

/**
 * Resolve observed author fingerprint from the process environment & cwd using the single
 * `resolveSeatIdentity` (#40914) door. Never guesses missing/unconfirmed fields.
 */
export function resolveAuthorFingerprint(input: ResolveAuthorFingerprintInput): AuthorFingerprint {
  const env = input.env ?? process.env;
  const seatId = resolveSeatIdentity({
    cwd: input.cwd,
    env,
    ...(input.home ? { home: input.home } : {}),
    ...(input.registry ? { registry: input.registry } : {}),
  });
  const seat = seatId?.seat ?? null;

  const run = safeToken(env.ELANOUS_TA_RUN_ID)
    ?? safeToken(env.ELANOUS_HARNESS_RUN_ID)
    ?? safeToken(env.ELANOUS_GRAPH_RUN_ID)
    ?? safeToken(env.ELANOUS_RUN_ID);

  let runtime = normalizeAttributionRuntime(env.ELANOUS_AUTHOR_RUNTIME ?? env.ELANOUS_RUNTIME);
  if (!runtime) {
    if (run) runtime = 'harness';
    else if (clean(env.CLAUDECODE) === '1' || clean(env.CLAUDE_CODE_ENTRYPOINT) || clean(env.CLAUDE_CODE_SESSION_ID)) runtime = 'claude-code';
    else if (clean(env.CODEX_THREAD_ID) || clean(env.CODEX_CI) || clean(env.CODEX_SANDBOX)) runtime = 'codex-cli';
    else if (clean(env.ELANOUS_SESSION_ID) || clean(env.ELANOUS_ELS_PANE)) runtime = 'eln';
  }

  const rawModel = safeToken(env.ELANOUS_AUTHOR_MODEL)
    ?? safeToken(env.ELANOUS_MODEL)
    ?? safeToken(env.ANTHROPIC_MODEL)
    ?? safeToken(env.OPENAI_MODEL)
    ?? safeToken(env.CODEX_MODEL);
  const rawProvider = safeToken(env.ELANOUS_AUTHOR_PROVIDER) ?? safeToken(env.ELANOUS_PROVIDER);
  const model = rawModel
    ? (rawModel.includes('/') || !rawProvider ? rawModel : `${rawProvider}/${rawModel}`)
    : null;

  let host: string | null = safeToken(env.ELANOUS_HOST);
  if (!host) {
    try {
      const h = (input.hostname ?? osHostname)();
      host = safeToken(h?.split('.')[0] ?? h);
    } catch {
      host = null;
    }
  }

  return { seat, runtime, model, run, host };
}

export function hasPrimaryFingerprint(fp: AuthorFingerprint): boolean {
  return Boolean(fp.seat || fp.runtime || fp.model || fp.run);
}

/** Build ordered RFC-822 git trailers for all non-null observed fingerprint fields. */
export function buildCommitTrailers(fp: AuthorFingerprint): ReadonlyArray<readonly [string, string]> {
  if (!hasPrimaryFingerprint(fp)) return [];
  const entries: Array<readonly [string, string]> = [];
  if (fp.seat) entries.push(['Seat', fp.seat]);
  if (fp.runtime) entries.push(['Runtime', fp.runtime]);
  if (fp.model) entries.push(['Model', fp.model]);
  if (fp.run) entries.push(['Run', fp.run]);
  if (fp.host) entries.push(['Host', fp.host]);
  return entries;
}

const COMMIT_SKIP_FLAGS = new Set(['-h', '--help', '--dry-run', '--short', '--porcelain', '--status', '--long', '--branch']);
const GLOBAL_WITH_VALUE = new Set(['-C', '-c', '--config-env', '--git-dir', '--work-tree', '--namespace', '--super-prefix']);

function commitCommandIndex(args: readonly string[]): number {
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (GLOBAL_WITH_VALUE.has(a)) { i++; continue; }
    if (a.startsWith('-')) continue;
    return a === 'commit' ? i : -1;
  }
  return -1;
}

function existingTrailerKeysInArgs(commitArgs: readonly string[]): Set<string> {
  const keys = new Set<string>();
  const scanText = (text: string) => {
    for (const m of text.matchAll(/^(Seat|Runtime|Model|Run|Host):/gmi)) {
      keys.add(m[1]!.toLowerCase());
    }
  };
  for (let i = 0; i < commitArgs.length; i++) {
    const arg = commitArgs[i]!;
    if (arg === '--trailer' && i + 1 < commitArgs.length) {
      const val = commitArgs[++i]!;
      const sep = val.search(/[:=]/);
      if (sep > 0) keys.add(val.slice(0, sep).trim().toLowerCase());
    } else if (arg.startsWith('--trailer=')) {
      const val = arg.slice('--trailer='.length);
      const sep = val.search(/[:=]/);
      if (sep > 0) keys.add(val.slice(0, sep).trim().toLowerCase());
    } else if ((arg === '-m' || arg === '--message') && i + 1 < commitArgs.length) {
      scanText(commitArgs[++i]!);
    } else if (arg.startsWith('--message=')) {
      scanText(arg.slice('--message='.length));
    } else if (arg.startsWith('-m') && arg.length > 2) {
      scanText(arg.slice(2));
    } else if ((arg === '-F' || arg === '--file') && i + 1 < commitArgs.length) {
      const file = commitArgs[++i]!;
      if (file !== '-' && existsSync(file)) {
        try { scanText(readFileSync(file, 'utf8')); } catch { /* ignore unreadable */ }
      }
    } else if (arg.startsWith('--file=')) {
      const file = arg.slice('--file='.length);
      if (file !== '-' && existsSync(file)) {
        try { scanText(readFileSync(file, 'utf8')); } catch { /* ignore unreadable */ }
      }
    }
  }
  return keys;
}

/**
 * Inject `--trailer Key=Value` options into a `git commit` argv without disturbing global options,
 * `--` pathspecs, or caller-supplied trailers.
 */
export function injectCommitTrailersIntoArgs(args: readonly string[], fp: AuthorFingerprint): string[] {
  const cmdIdx = commitCommandIndex(args);
  if (cmdIdx < 0) return [...args];
  const subArgs = args.slice(cmdIdx + 1);
  if (subArgs.some((a) => COMMIT_SKIP_FLAGS.has(a) || a.startsWith('--fixup') || a.startsWith('--squash'))) {
    return [...args];
  }
  const trailers = buildCommitTrailers(fp);
  if (trailers.length === 0) return [...args];
  const existing = existingTrailerKeysInArgs(subArgs);
  const toAdd: string[] = [];
  for (const [k, v] of trailers) {
    if (!existing.has(k.toLowerCase())) {
      toAdd.push('--trailer', `${k}=${v}`);
    }
  }
  if (toAdd.length === 0) return [...args];
  const ddIdx = subArgs.indexOf('--');
  if (ddIdx >= 0) {
    return [...args.slice(0, cmdIdx + 1), ...subArgs.slice(0, ddIdx), ...toAdd, ...subArgs.slice(ddIdx)];
  }
  return [...args, ...toAdd];
}

/** Format the canonical PR body `작성: …` attribution line using only non-null observed fields. */
export function formatPrAuthorLine(fp: AuthorFingerprint): string | null {
  if (!hasPrimaryFingerprint(fp)) return null;
  const meta: string[] = [];
  if (fp.runtime) meta.push(`runtime=${fp.runtime}`);
  if (fp.model) meta.push(`model=${fp.model}`);
  if (fp.run) meta.push(`run=${fp.run}`);
  if (fp.host) meta.push(`host=${fp.host}`);
  const head = fp.seat ?? '미식별';
  return meta.length > 0 ? `작성: ${head} (${meta.join(' · ')})` : `작성: ${head}`;
}

export interface PrCreateAttributionResult {
  readonly args: string[];
  readonly cleanup: () => void;
  readonly injected: boolean;
}

/**
 * Inject `작성: …` attribution line (and matching trailer lines if absent) into `gh pr create`
 * `--body-file` (using a clean temp copy) or `--body`/`-b` args. Never mutates caller files.
 */
export function injectPrCreateAttribution(args: readonly string[], fp: AuthorFingerprint): PrCreateAttributionResult {
  const noop: PrCreateAttributionResult = { args: [...args], cleanup: () => {}, injected: false };
  if (args[0] !== 'pr' || args[1] !== 'create') return noop;
  if (args.some((a) => a === '--help' || a === '-h' || a === '--web' || a === '-w' || a === '--fill' || a === '--fill-first' || a === '--fill-verbose')) {
    return noop;
  }
  const line = formatPrAuthorLine(fp);
  if (!line) return noop;
  const trailers = buildCommitTrailers(fp).map(([k, v]) => `${k}: ${v}`).join('\n');

  const appendBlock = (body: string): string | null => {
    const hasAuthorLine = /^작성:\s*\S+/m.test(body);
    const hasSeatTrailer = /^Seat:\s*\S+/m.test(body);
    const hasRuntimeTrailer = /^Runtime:\s*\S+/m.test(body);
    if (hasAuthorLine && (!fp.seat || hasSeatTrailer) && (!fp.runtime || hasRuntimeTrailer)) return null;
    const additions: string[] = [];
    if (!hasAuthorLine) additions.push(line);
    const missingTrailers = buildCommitTrailers(fp)
      .filter(([k]) => !new RegExp(`^${k}:\\s*\\S+`, 'im').test(body))
      .map(([k, v]) => `${k}: ${v}`);
    if (missingTrailers.length > 0) additions.push(missingTrailers.join('\n'));
    if (additions.length === 0) return null;
    const trimmed = body.replace(/\s+$/, '');
    return trimmed.length > 0 ? `${trimmed}\n\n${additions.join('\n')}\n` : `${additions.join('\n')}\n`;
  };

  const out = [...args];
  for (let i = 2; i < out.length; i++) {
    const a = out[i]!;
    if ((a === '--body-file' || a === '-F') && i + 1 < out.length) {
      const filePath = out[i + 1]!;
      if (filePath === '-' || !existsSync(filePath)) return noop;
      const original = readFileSync(filePath, 'utf8');
      const next = appendBlock(original);
      if (!next) return noop;
      const dir = mkdtempSync(join(tmpdir(), 'elanous-pr-body-'));
      const tmpFile = join(dir, 'pr-body.md');
      writeFileSync(tmpFile, next, 'utf8');
      out[i + 1] = tmpFile;
      return { args: out, cleanup: () => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } }, injected: true };
    }
    if (a.startsWith('--body-file=')) {
      const filePath = a.slice('--body-file='.length);
      if (filePath === '-' || !existsSync(filePath)) return noop;
      const original = readFileSync(filePath, 'utf8');
      const next = appendBlock(original);
      if (!next) return noop;
      const dir = mkdtempSync(join(tmpdir(), 'elanous-pr-body-'));
      const tmpFile = join(dir, 'pr-body.md');
      writeFileSync(tmpFile, next, 'utf8');
      out[i] = `--body-file=${tmpFile}`;
      return { args: out, cleanup: () => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } }, injected: true };
    }
    if ((a === '--body' || a === '-b') && i + 1 < out.length) {
      const next = appendBlock(out[i + 1]!);
      if (!next) return noop;
      out[i + 1] = next;
      return { args: out, cleanup: () => {}, injected: true };
    }
    if (a.startsWith('--body=')) {
      const next = appendBlock(a.slice('--body='.length));
      if (!next) return noop;
      out[i] = `--body=${next}`;
      return { args: out, cleanup: () => {}, injected: true };
    }
  }
  // No body option supplied at all: attach `--body` with the attribution block.
  const block = trailers ? `${line}\n${trailers}` : line;
  out.push('--body', block);
  return { args: out, cleanup: () => {}, injected: true };
}

const BOT_SEAT_RE = /^(?:BOT|DEPENDABOT|RENOVATE|GITHUB-ACTIONS|LAND-GRAPH|TRAIN-MANAGER|RELEASE-ROCKET|STEWARD|GUARDIAN)$/i;
const CLAUDE_OP_SEAT_RE = /^(?:CLAUDE-OP|CLAUDE-SUB|OP-SUB|SUBAGENT|OP)(?:$|[-_])/i;
const TC_COORD_SEAT_RE = /^TC(?:$|[-_]COORD$)/i;
const HAND_SEAT_RE = /^(?:HAND-|TC-H-|UX-H-|MK-H-|JUD-H-|OP-H-|AGY-)/i;

export function classifyAuthorBucket(input: {
  readonly seat: string | null;
  readonly runtime: string | null;
  readonly run: string | null;
  readonly mixed?: boolean;
}): AuthorBucket {
  if (input.mixed) return 'unidentified';
  const seat = clean(input.seat)?.toUpperCase() ?? null;
  const runtime = normalizeAttributionRuntime(input.runtime);
  const run = clean(input.run);

  if (!seat && !runtime && !run) return 'unidentified';
  if (runtime === 'bot' || (seat && BOT_SEAT_RE.test(seat))) return 'bot';
  if (runtime === 'harness' || run) return 'harness-ta';
  if (seat && HAND_SEAT_RE.test(seat)) return 'hand';
  if (seat && TC_COORD_SEAT_RE.test(seat)) return 'tc';
  if ((seat && CLAUDE_OP_SEAT_RE.test(seat)) || (runtime === 'claude-code' && !seat)) return 'claude-op';
  if (seat) return 'hand';
  if (runtime === 'eln' || runtime === 'codex-cli') return 'hand';
  return 'unidentified';
}

function collectDistinct(text: string, re: RegExp, norm: (v: string) => string | null): string[] {
  const seen = new Set<string>();
  for (const m of text.matchAll(re)) {
    const v = norm(m[1] ?? '');
    if (v) seen.add(v);
  }
  return [...seen];
}

/**
 * Parse all attribution signals across commit message and optional PR body.
 * Detects missing identifiers AND mixed-author conflicts (never misattributes mixed events).
 */
export function parseAttributionSignals(subject: string, body = '', prBody = ''): ParsedAttribution {
  const combined = [subject, body, prBody].filter(Boolean).join('\n');
  const seatValues = [
    ...collectDistinct(combined, /^Seat:\s*([A-Za-z0-9._:/-]+)\s*$/gm, (v) => safeToken(v)?.toUpperCase() ?? null),
    ...collectDistinct(combined, /^작성:\s*([A-Za-z0-9._:/-]+)(?:\s+\(|$)/gm, (v) => {
      const t = v.trim();
      if (!t || t === '미식별') return null;
      return t.toUpperCase();
    }),
  ];
  const distinctSeats = [...new Set(seatValues)];

  const runtimeValues = [
    ...collectDistinct(combined, /^Runtime:\s*([A-Za-z0-9._:/-]+)\s*$/gm, normalizeAttributionRuntime),
    ...collectDistinct(combined, /^작성:[^\n]*\bruntime=([A-Za-z0-9._:/-]+)/gm, normalizeAttributionRuntime),
  ];
  const distinctRuntimes = [...new Set(runtimeValues)];

  const models = [
    ...collectDistinct(combined, /^Model:\s*([A-Za-z0-9._:/-]+)\s*$/gm, safeToken),
    ...collectDistinct(combined, /^작성:[^\n]*\bmodel=([A-Za-z0-9._:/-]+)/gm, safeToken),
  ];
  const distinctModels = [...new Set(models)];

  const runs = [
    ...collectDistinct(combined, /^Run:\s*([A-Za-z0-9._:/-]+)\s*$/gm, safeToken),
    ...collectDistinct(combined, /^작성:[^\n]*\brun=([A-Za-z0-9._:/-]+)/gm, safeToken),
  ];
  const distinctRuns = [...new Set(runs)];

  const hosts = [
    ...collectDistinct(combined, /^Host:\s*([A-Za-z0-9._-]+)\s*$/gm, safeToken),
    ...collectDistinct(combined, /^작성:[^\n]*\bhost=([A-Za-z0-9._-]+)/gm, safeToken),
  ];
  const distinctHosts = [...new Set(hosts)];

  const mixed = distinctSeats.length > 1 || distinctRuntimes.length > 1 || distinctRuns.length > 1
    || /^Land-Author-Mixed:[ \t]*true[ \t]*\r?$/gmi.test(body);
  const seat = mixed ? null : (distinctSeats[0] ?? null);
  const runtime = mixed ? null : (distinctRuntimes[0] ?? null);
  const model = distinctModels.length === 1 ? distinctModels[0]! : null;
  const run = mixed ? null : (distinctRuns[0] ?? null);
  const host = distinctHosts.length === 1 ? distinctHosts[0]! : null;

  const hasAny = distinctSeats.length > 0 || distinctRuntimes.length > 0 || distinctModels.length > 0 || distinctRuns.length > 0;
  const bucket = classifyAuthorBucket({ seat, runtime, run, mixed });
  const unidentified = bucket === 'unidentified';
  const warning = mixed
    ? `mixed-author-attribution:${[...distinctSeats, ...distinctRuntimes].join(',')}`
    : !hasAny
      ? 'missing-attribution'
      : unidentified
        ? 'unclassified-attribution'
        : null;

  return {
    seat,
    runtime,
    model,
    run,
    host,
    bucket,
    unidentified,
    mixed,
    conflictSeats: distinctSeats.length > 1 ? distinctSeats : [],
    conflictRuntimes: distinctRuntimes.length > 1 ? distinctRuntimes : [],
    warning,
  };
}

/**
 * Evaluate attribution on `git push` HEAD commit:
 * - Before 2026-12-07: missing or mixed attribution emits a warning and allows push.
 * - On/after 2026-12-07: missing attribution refuses push.
 */
export function evaluatePushAttribution(commitBody: string, nowMs: number = Date.now()): PushAttributionDecision {
  const parsed = parseAttributionSignals('', commitBody);
  if (parsed.mixed) {
    return {
      allowed: true,
      warn: true,
      code: 'mixed-author-attribution',
      message: `attribution-warning: HEAD commit has mixed author signals (${parsed.warning}) — recorded as 미식별`,
      parsed,
    };
  }
  if (parsed.warning === 'missing-attribution') {
    const enforce = nowMs >= ATTRIBUTION_ENFORCE_MS;
    return {
      allowed: !enforce,
      warn: true,
      code: 'missing-attribution',
      message: enforce
        ? 'attribution-refused: HEAD commit has no Seat/Runtime/Model trailers (enforced since 2026-12-07)'
        : 'attribution-warning: HEAD commit has no Seat/Runtime/Model trailers (미식별 · enforced from 2026-12-07)',
      parsed,
    };
  }
  return { allowed: true, warn: false, code: 'ok', message: null, parsed };
}

type LandingLane = 'direct' | 'train';

interface LandAttributionPolicy {
  readonly paths: Readonly<Record<LandingLane, string>>;
  readonly unmeasured: string;
  readonly direct_pr_body: string;
}

let landPolicy: LandAttributionPolicy | undefined;
function landingPolicy(): LandAttributionPolicy {
  return landPolicy ??= parseYaml(readFileSync(join(import.meta.dir, '../../../graphs/policies/land-attribution.yaml'), 'utf8')) as LandAttributionPolicy;
}

export function readStagedLandingPrBody(runDir: string): string | undefined {
  try { return readFileSync(join(runDir, landingPolicy().direct_pr_body), 'utf8').trim() || undefined; }
  catch { return undefined; }
}

function trailerValues(body: string, key: string): string[] {
  return collectDistinct(body, new RegExp(`^${key}:[ \t]*(\\S+)[ \t]*\r?$`, 'gmi'), clean);
}

function isoDate(value: string | undefined | null): string | null {
  const ms = value ? Date.parse(value) : NaN;
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** Preserve an existing commit fingerprint, filling its gaps from PR metadata. */
export function withLandingTrailers(body: string, pr: {
  readonly body?: string | null;
  readonly createdAt?: string | null;
}, lane: LandingLane | undefined, permits: (value: string) => boolean = () => true): string {
  const policy = landingPolicy();
  const fromPr = parseAttributionSignals('', pr.body ?? '');
  const measured = (key: string, fallback: string | null) => {
    const values = trailerValues(body, key).map(safeToken).filter((v): v is string => v !== null);
    const value = values.length === 1 ? values[0]! : values.length === 0 ? fallback : null;
    return value && permits(value) ? value : policy.unmeasured;
  };
  const existing = parseAttributionSignals('', body);
  const executionBody = parseLandingBody(body, pr.body ?? '')
    ?? (/^Body:/mi.test(`${body}\n${pr.body ?? ''}`) ? 'unidentified' : null);
  const authorTrailers = (key: string, fallback: string | null, conflicts: readonly string[]) => {
    const values = conflicts.filter(value => safeToken(value) && permits(value));
    return (values.length ? values : [measured(key, fallback)]).map(value => `${key}: ${value}`);
  };
  const cleanBody = body.replace(/^(?:Seat|Runtime|Model|Run|Body|Land-Author-Mixed|Land-Path|PR-Created-At):[^\n]*(?:\n|$)/gmi, '').trimEnd();
  const created = isoDate(pr.createdAt);
  const run = measured('Run', fromPr.run);
  const trailers = [
    ...authorTrailers('Seat', fromPr.seat, existing.conflictSeats),
    ...authorTrailers('Runtime', fromPr.runtime, existing.conflictRuntimes),
    `Model: ${measured('Model', fromPr.model)}`,
    ...(executionBody && permits(executionBody) ? [`Body: ${executionBody}`] : []),
    ...(run === policy.unmeasured ? [] : [`Run: ${run}`]),
    ...(existing.mixed || fromPr.mixed ? ['Land-Author-Mixed: true'] : []),
    `Land-Path: ${lane === undefined ? policy.unmeasured : policy.paths[lane]}`,
    ...(created ? [`PR-Created-At: ${created}`] : []),
  ];
  return [cleanBody, trailers.join('\n')].filter(Boolean).join('\n\n');
}

interface LandFactMetadata {
  readonly body?: string;
  readonly landingPath?: string;
  readonly prAgeMs?: number;
}

function landFactMetadata(body: string, ts: string | undefined): LandFactMetadata {
  const paths = trailerValues(body, 'Land-Path');
  const path = paths.length === 1 && Object.values(landingPolicy().paths).includes(paths[0]!) ? paths[0] : undefined;
  const dates = trailerValues(body, 'PR-Created-At');
  const created = dates.length === 1 ? isoDate(dates[0]) : null;
  const age = ts && created ? Date.parse(ts) - Date.parse(created) : NaN;
  return { ...(path ? { landingPath: path } : {}), ...(age >= 0 ? { prAgeMs: age } : {}) };
}

/** Build a canonical `type: 'land'` fed-state fact preserving parsed author attribution. */
export function buildAttributedLandFact(input: {
  readonly ts?: string;
  readonly pr?: number | string | null;
  readonly cell?: string | null;
  readonly source: string;
  readonly subject: string;
  readonly commitBody?: string;
  readonly prBody?: string;
}): Omit<Fact, 'ts'> & LandFactMetadata & { ts?: string } {
  const parsed = parseAttributionSignals(input.subject, input.commitBody ?? '', input.prBody ?? '');
  const mixedList = [...parsed.conflictSeats, ...parsed.conflictRuntimes];
  const body = parseLandingBody(input.commitBody ?? '', input.prBody ?? '');
  return {
    ...(input.ts ? { ts: input.ts } : {}),
    type: 'land',
    ...landFactMetadata(input.commitBody ?? '', input.ts),
    ...(body ? { body } : {}),
    ...(input.pr !== undefined && input.pr !== null ? { ref: String(input.pr) } : {}),
    ...(input.cell ? { cell: input.cell } : {}),
    source: input.source,
    ...(parsed.seat ? { seat: parsed.seat } : {}),
    ...(parsed.runtime ? { runtime: parsed.runtime } : {}),
    ...(parsed.model ? { model: parsed.model } : {}),
    ...(parsed.run ? { run: parsed.run } : {}),
    ...(parsed.host ? { host: parsed.host } : {}),
    authorBucket: parsed.bucket,
    ...(parsed.warning ? { attributionWarning: parsed.warning } : {}),
    ...(mixedList.length > 0 ? { mixedAuthors: mixedList } : {}),
  };
}

/** Aggregate deduplicated land facts by author bucket (`hand`, `tc`, `harness-ta`, `claude-op`, `bot`, `unidentified`). */
export function aggregateLandAttribution(landFacts: readonly (Fact & LandFactMetadata)[]): LandAttributionSummary {
  const byBucket: Record<AuthorBucket, number> = {
    hand: 0,
    tc: 0,
    'harness-ta': 0,
    'claude-op': 0,
    bot: 0,
    unidentified: 0,
  };
  const deduped: (Fact & LandFactMetadata)[] = [];
  const byRef = new Map<string, Fact & LandFactMetadata>();
  for (const f of landFacts) {
    if (f.type !== 'land') continue;
    if (!f.ref) {
      deduped.push(f);
      continue;
    }
    const prev = byRef.get(f.ref);
    if (!prev) {
      byRef.set(f.ref, f);
    } else {
      // Prefer the record carrying richer attribution (or mixed warning) when merging duplicate PR land rows.
      const prevScore = (prev.authorBucket && prev.authorBucket !== 'unidentified' ? 2 : 0) + (prev.mixedAuthors?.length ? 3 : 0) + (prev.seat ? 1 : 0);
      const nextScore = (f.authorBucket && f.authorBucket !== 'unidentified' ? 2 : 0) + (f.mixedAuthors?.length ? 3 : 0) + (f.seat ? 1 : 0);
      const richer = nextScore > prevScore ? f : prev;
      const body = prev.body === f.body || !prev.body || !f.body ? prev.body ?? f.body : 'unidentified';
      const landingPath = prev.landingPath ?? f.landingPath;
      const prAgeMs = prev.prAgeMs ?? f.prAgeMs;
      byRef.set(f.ref, { ...richer, ...(body ? { body } : {}), ...(landingPath ? { landingPath } : {}), ...(prAgeMs !== undefined ? { prAgeMs } : {}) });
    }
  }
  const all = [...byRef.values(), ...deduped];
  const warnings: Array<{ readonly ref: string | null; readonly warning: string; readonly mixedAuthors?: readonly string[] }> = [];
  let mixed = 0;
  const byBody: Record<string, number> = Object.create(null);
  const groups = new Map<string, { bucket: AuthorBucket; path: string | null; count: number; aged: number; ageMs: number }>();
  for (const f of all) {
    const isMixed = Boolean(f.mixedAuthors && f.mixedAuthors.length > 0) || Boolean(f.attributionWarning?.startsWith('mixed-author'));
    const bucket: AuthorBucket = isMixed
      ? 'unidentified'
      : (f.authorBucket && (AUTHOR_BUCKETS as readonly string[]).includes(f.authorBucket)
        ? (f.authorBucket as AuthorBucket)
        : classifyAuthorBucket({ seat: f.seat ?? null, runtime: f.runtime ?? null, run: f.run ?? null }));
    byBucket[bucket]++;
    const body = f.body ?? 'unidentified';
    byBody[body] = (byBody[body] ?? 0) + 1;
    const path = f.landingPath ?? null;
    const key = JSON.stringify([bucket, path]);
    const group = groups.get(key) ?? { bucket, path, count: 0, aged: 0, ageMs: 0 };
    group.count++;
    if (f.prAgeMs !== undefined) {
      group.aged++;
      group.ageMs += f.prAgeMs;
    }
    groups.set(key, group);
    if (isMixed) mixed++;
    const warn = f.attributionWarning ?? (bucket === 'unidentified' ? 'missing-attribution' : null);
    if (warn) {
      warnings.push({
        ref: f.ref ?? null,
        warning: warn,
        ...(f.mixedAuthors?.length ? { mixedAuthors: f.mixedAuthors } : {}),
      });
    }
  }
  const total = all.length;
  const unidentified = byBucket.unidentified;
  return {
    total,
    attributed: total - unidentified,
    unidentified,
    mixed,
    byBucket,
    ...(all.some(f => f.body) ? { byBody } : {}),
    ...(all.some(f => f.landingPath || f.prAgeMs !== undefined) ? {
      contributions: [...groups.values()].map(({ bucket, path, count, aged, ageMs }) => ({
        bucket, path, count, ageSamples: aged, meanPrAgeMs: aged ? ageMs / aged : null,
      })).sort((a, b) => a.bucket.localeCompare(b.bucket) || (a.path ?? '').localeCompare(b.path ?? '')),
    } : {}),
    warnings,
  };
}


export interface LandContribution {
  readonly bucket: AuthorBucket;
  readonly path: string | null;
  readonly count: number;
  readonly ageSamples: number;
  readonly meanPrAgeMs: number | null;
}

export function formatLandContributions(summary: LandAttributionSummary): string {
  const rows = summary.contributions ?? Object.entries(summary.byBucket)
    .filter(([, count]) => count > 0)
    .map(([bucket, count]) => ({ bucket, path: null, count, meanPrAgeMs: null, ageSamples: 0 }));
  return [
    'Landing contributions',
    '| Author kind | Path | Landings | Mean PR age |',
    '| --- | --- | ---: | ---: |',
    ...rows.map(row => {
      const age = row.meanPrAgeMs === null ? 'Unmeasured' : `${(row.meanPrAgeMs / 60_000).toFixed(1)} min`; // unit conversion
      const coverage = row.ageSamples > 0 && row.ageSamples < row.count ? ` (${row.ageSamples}/${row.count})` : '';
      return `| ${row.bucket} | ${row.path ?? 'Unmeasured'} | ${row.count} | ${age}${coverage} |`;
    }),
  ].join('\n');
}
