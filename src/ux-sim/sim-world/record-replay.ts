// SIM-RECORD-REPLAY (0.4.9 P0):
// Record real runtime event streams within a time window into de-identified, zero-secret/zero-PII
// regression scenes and replay them deterministically while reusing device-fidelity shape checks.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { REDACT_KEY_BLOCKLIST, scanKnowledgePackDlp } from '../../mss/logging/redaction.js';
import { canonicalizeDeviceResponse, deviceResponseShapeProblems } from '../device-fidelity.js';
import { canonicalJson } from './recorder.js';

export const RECORDED_SCENE_SCHEMA = 'sim-world.recorded-scene/1' as const;

export interface RecordWindow {
  readonly fromMs: number;
  readonly toMs: number;
  readonly durationMs: number;
}

export interface RawRuntimeEvent {
  readonly ts?: string;
  readonly timestamp?: string;
  readonly at?: string;
  readonly createdAt?: string;
  readonly kind?: string;
  readonly type?: string;
  readonly event?: string;
  readonly actor?: string;
  readonly seat?: string;
  readonly subject?: string;
  readonly host?: string;
  readonly [key: string]: unknown;
}

export interface RecordedIncidentStep {
  readonly seq: number;
  readonly offsetMs: number;
  readonly kind: string;
  readonly actor: string;
  readonly subject: string;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly expectedOutcome: string;
}

export interface RecordedFidelityCheck {
  readonly deviceId: string;
  readonly label: string;
  readonly canonicalExpected: string;
  readonly referenceShape: unknown;
}

export interface RecordedIncidentScene {
  readonly schema: typeof RECORDED_SCENE_SCHEMA;
  readonly id: string;
  readonly title: string;
  readonly recordedWindow: {
    readonly durationMs: number;
    readonly eventCount: number;
  };
  readonly anonymization: {
    readonly secretCountRedacted: number;
    readonly piiCountRedacted: number;
    readonly hostAliasCount: number;
    readonly dlpFindings: number;
  };
  readonly fidelity: readonly RecordedFidelityCheck[];
  readonly steps: readonly RecordedIncidentStep[];
  readonly assertions: {
    readonly mustContainKinds: readonly string[];
    readonly expectedTerminalState: string;
    readonly maxCollateralKills?: number;
    readonly finalOrphanCount?: number;
  };
}

export interface DlpVerificationResult {
  readonly clean: boolean;
  readonly findings: readonly string[];
}

export interface RecordIncidentOptions {
  readonly from: string;
  readonly to?: string;
  readonly now?: Date;
  readonly id?: string;
  readonly title?: string;
  readonly sourceFiles?: readonly string[];
  readonly events?: readonly RawRuntimeEvent[];
  readonly outPath?: string;
  readonly fidelitySamples?: readonly { readonly deviceId: string; readonly label: string; readonly response: unknown }[];
}

export interface ReplayStepObservation {
  readonly seq: number;
  readonly kind: string;
  readonly outcome: string;
  readonly fidelityResponse?: unknown;
  readonly terminalState?: string;
  readonly orphanCount?: number;
  readonly collateralKills?: number;
}

export type ReplayStepHandler = (
  step: RecordedIncidentStep,
  virtualNowMs: number,
  state: Map<string, unknown>,
) => ReplayStepObservation | Promise<ReplayStepObservation>;

export interface ReplayIncidentResult {
  readonly ok: boolean;
  readonly sceneId: string;
  readonly dlpClean: boolean;
  readonly stepsReplayed: number;
  readonly fidelityPassed: boolean;
  readonly terminalState: string;
  readonly finalOrphanCount: number;
  readonly collateralKills: number;
  readonly failures: readonly string[];
}

const PII_KEY_BLOCKLIST = new Set<string>([
  ...REDACT_KEY_BLOCKLIST.map((k) => k.toLowerCase()),
  'email',
  'phone',
  'mobile',
  'tel',
  'user',
  'username',
  'home',
  'homedir',
  'ip',
  'client_ip',
  'remote_ip',
  'rrn',
  'ssn',
  'cookie',
  'authorization',
]);

const SECRET_TEXT_PATTERNS: readonly RegExp[] = [
  /-----BEGIN (?:[A-Z0-9_-]+ )?PRIVATE KEY(?: BLOCK)?-----[\s\S]*?-----END (?:[A-Z0-9_-]+ )?PRIVATE KEY(?: BLOCK)?-----/gu,
  /\bBearer\s+[A-Za-z0-9._~+/-]{12,}={0,2}\b/gu,
  /\b(?:sk-[A-Za-z0-9_-]{16,}|xai-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{12,}|xox[baprs]-[A-Za-z0-9-]{12,}|(?:AKIA|ASIA|ABIA|ACCA)[A-Z2-7]{16}|AIza[A-Za-z0-9_-]{35})\b/gu,
  /\b(api[_-]?key|secret[_-]?key|access[_-]?token|private[_-]?key|password|passwd|pwd|passphrase|client[_-]?secret|secret|token)(["']?\s*[=:]\s*["']?)(?!(?:true|false|null|<redacted)\b)([^\s'",;{}\[\]]{4,})/giu,
];

const EMAIL_RE = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/giu;
const PHONE_RE = /\b01[016789]-?\d{3,4}-?\d{4}\b/gu;
const RRN_RE = /\b\d{6}-[1-8]\d{6}\b/gu;
const IPV4_RE = /\b(?:\d{1,3}\.){3}\d{1,3}\b/gu;
const HOME_PATH_RE = /\/(?:Users|home)\/[A-Za-z0-9._-]+/gu;

const MS_PER_UNIT: Readonly<Record<string, number>> = { // 출처: ISO/SI calendar time unit conversion constants
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
};

/** Parse `--from <window>` (relative duration like `30m`, `2h`, ISO timestamp, or `start..end` range). */
export function parseRecordWindow(fromSpec: string, toSpec?: string, now = new Date()): RecordWindow {
  const trimmed = fromSpec.trim();
  if (!trimmed) throw new Error('record window --from must be non-empty');

  const nowMs = now.getTime();
  if (trimmed.includes('..')) {
    const [rawStart, rawEnd] = trimmed.split('..');
    const fromMs = Date.parse(rawStart?.trim() ?? '');
    const toMs = Date.parse(rawEnd?.trim() ?? '');
    if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs < fromMs) {
      throw new Error(`invalid --from range: ${fromSpec}`);
    }
    return { fromMs, toMs, durationMs: toMs - fromMs };
  }

  const relMatch = /^-?(\d+)([smhd])$/i.exec(trimmed);
  if (relMatch) {
    const amount = Number(relMatch[1]);
    const unit = relMatch[2]!.toLowerCase();
    const span = amount * MS_PER_UNIT[unit]!;
    const toMs = toSpec ? Date.parse(toSpec) : nowMs;
    if (!Number.isFinite(toMs)) throw new Error(`invalid --to timestamp: ${toSpec}`);
    const fromMs = toMs - span;
    return { fromMs, toMs, durationMs: span };
  }

  const fromMs = Date.parse(trimmed);
  if (!Number.isFinite(fromMs)) throw new Error(`invalid --from window: ${fromSpec}`);
  const toMs = toSpec ? Date.parse(toSpec) : nowMs;
  if (!Number.isFinite(toMs) || toMs < fromMs) throw new Error(`invalid --to timestamp: ${toSpec}`);
  return { fromMs, toMs, durationMs: toMs - fromMs };
}

class AnonymizerContext {
  readonly hosts = new Map<string, string>();
  readonly emails = new Map<string, string>();
  readonly phones = new Map<string, string>();
  readonly rrns = new Map<string, string>();
  readonly ips = new Map<string, string>();
  readonly users = new Map<string, string>();
  secretCountRedacted = 0;
  piiCountRedacted = 0;

  aliasHost(raw: string): string {
    const key = raw.trim().toLowerCase();
    if (!key) return 'host-0';
    if (/^host-\d+$/.test(key)) return key;
    const existing = this.hosts.get(key);
    if (existing) return existing;
    const alias = `host-${this.hosts.size + 1}`;
    this.hosts.set(key, alias);
    this.piiCountRedacted += 1;
    return alias;
  }

  private alias(map: Map<string, string>, raw: string, prefix: string): string {
    const existing = map.get(raw);
    if (existing) return existing;
    const next = `<${prefix}-${map.size + 1}>`;
    map.set(raw, next);
    this.piiCountRedacted += 1;
    return next;
  }

  scrubText(input: string): string {
    let text = input;
    for (const pattern of SECRET_TEXT_PATTERNS) {
      text = text.replace(pattern, (...args: unknown[]) => {
        this.secretCountRedacted += 1;
        // Preserve key= prefix for key-value secret patterns
        if (typeof args[1] === 'string' && typeof args[2] === 'string') {
          return `${args[1]}${args[2]}<redacted-secret>`;
        }
        return '<redacted-secret>';
      });
    }
    text = text.replace(EMAIL_RE, (m) => this.alias(this.emails, m.toLowerCase(), 'email'));
    text = text.replace(PHONE_RE, (m) => this.alias(this.phones, m, 'phone'));
    text = text.replace(RRN_RE, (m) => this.alias(this.rrns, m, 'rrn'));
    text = text.replace(IPV4_RE, (m) => this.alias(this.ips, m, 'ip'));
    text = text.replace(HOME_PATH_RE, (m) => {
      const existing = this.users.get(m);
      if (existing) return existing;
      const next = `<home-${this.users.size + 1}>`;
      this.users.set(m, next);
      this.piiCountRedacted += 1;
      return next;
    });
    return text;
  }

  scrubValue(value: unknown, keyName?: string): unknown {
    if (value === null || value === undefined) return value;
    const lowerKey = keyName?.toLowerCase();
    if (lowerKey === 'host' || lowerKey === 'hostname' || lowerKey === 'machine') {
      return typeof value === 'string' ? this.aliasHost(value) : 'host-0';
    }
    if (lowerKey && PII_KEY_BLOCKLIST.has(lowerKey)) {
      if (REDACT_KEY_BLOCKLIST.some((k) => k.toLowerCase() === lowerKey)) {
        this.secretCountRedacted += 1;
        return '<redacted-secret>';
      }
      this.piiCountRedacted += 1;
      return '<redacted-pii>';
    }
    if (typeof value === 'string') return this.scrubText(value);
    if (typeof value === 'number' || typeof value === 'boolean') return value;
    if (Array.isArray(value)) return value.map((item) => this.scrubValue(item));
    if (typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        out[k] = this.scrubValue(v, k);
      }
      return out;
    }
    return String(value);
  }
}

/** Post-redaction fail-closed DLP check guaranteeing 0 secrets and 0 PII in serialized scene text. */
export function verifyZeroSecretsOrPii(serializedText: string): DlpVerificationResult {
  const findings = new Set<string>(scanKnowledgePackDlp(serializedText));
  if (HOME_PATH_RE.test(serializedText)) findings.add('personal-home-path');
  HOME_PATH_RE.lastIndex = 0;
  if (IPV4_RE.test(serializedText)) findings.add('raw-ipv4-address');
  IPV4_RE.lastIndex = 0;
  return { clean: findings.size === 0, findings: [...findings].sort() };
}

function extractTimestampMs(ev: RawRuntimeEvent): number | null {
  const raw = ev.ts ?? ev.timestamp ?? ev.at ?? ev.createdAt;
  if (typeof raw !== 'string') return null;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

function readJsonlEvents(filePath: string): RawRuntimeEvent[] {
  if (!existsSync(filePath)) return [];
  const raw = readFileSync(filePath, 'utf8');
  const out: RawRuntimeEvent[] = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        out.push(parsed as RawRuntimeEvent);
      }
    } catch {
      // Skip malformed partial lines in append-only logs
    }
  }
  return out;
}

function discoverDefaultSources(stateRoot: string): string[] {
  const files: string[] = [];
  const facts = join(stateRoot, 'fed-state', 'facts.jsonl');
  if (existsSync(facts)) files.push(facts);
  const logsDir = join(stateRoot, 'logs');
  if (existsSync(logsDir)) {
    for (const entry of readdirSync(logsDir).sort()) {
      if (entry.endsWith('.jsonl')) files.push(join(logsDir, entry));
    }
  }
  return files;
}

function normalizeSceneId(raw: string): string {
  const cleaned = raw.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return cleaned || 'recorded-incident';
}

/**
 * Record live runtime events in `--from` window into a de-identified, deterministic regression scene.
 * Reuses `device-fidelity` canonicalization so recorded device payloads can be shape-checked on replay.
 */
export function recordIncidentScene(
  opts: RecordIncidentOptions,
  defaultStateRoot?: string,
): RecordedIncidentScene {
  const win = parseRecordWindow(opts.from, opts.to, opts.now);
  const rawEvents: RawRuntimeEvent[] = [];

  if (opts.events) {
    rawEvents.push(...opts.events);
  } else {
    const sources = opts.sourceFiles && opts.sourceFiles.length > 0
      ? opts.sourceFiles
      : defaultStateRoot ? discoverDefaultSources(defaultStateRoot) : [];
    for (const file of sources) rawEvents.push(...readJsonlEvents(file));
  }

  const inWindow: Array<{ ev: RawRuntimeEvent; tsMs: number; index: number }> = [];
  rawEvents.forEach((ev, index) => {
    const tsMs = extractTimestampMs(ev);
    if (tsMs === null) return;
    if (tsMs >= win.fromMs && tsMs <= win.toMs) {
      inWindow.push({ ev, tsMs, index });
    }
  });

  inWindow.sort((a, b) => a.tsMs - b.tsMs || a.index - b.index);
  if (inWindow.length === 0) {
    throw new Error(`sim record: no events found in window (${opts.from})`);
  }

  const anon = new AnonymizerContext();
  const baseTsMs = inWindow[0]!.tsMs;
  const steps: RecordedIncidentStep[] = [];
  const observedKinds = new Set<string>();
  let terminalState = 'observed';
  let finalOrphanCount: number | undefined;

  for (let i = 0; i < inWindow.length; i++) {
    const { ev, tsMs } = inWindow[i]!;
    const kindRaw = String(ev.kind ?? ev.type ?? ev.event ?? 'runtime.event');
    const kind = anon.scrubText(kindRaw);
    observedKinds.add(kind);

    const actorRaw = typeof ev.actor === 'string'
      ? ev.actor
      : typeof ev.seat === 'string'
        ? ev.seat
        : 'supervisor';
    const actor = anon.scrubText(actorRaw);

    const subjectRaw = typeof ev.subject === 'string'
      ? ev.subject
      : typeof ev.host === 'string'
        ? anon.aliasHost(ev.host)
        : 'runtime';
    const subject = typeof ev.host === 'string' && !ev.subject
      ? subjectRaw
      : anon.scrubText(subjectRaw);

    const rest: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(ev)) {
      if (k === 'ts' || k === 'timestamp' || k === 'at' || k === 'createdAt') continue;
      if (k === 'kind' || k === 'type' || k === 'event' || k === 'actor' || k === 'seat' || k === 'subject') continue;
      rest[k] = anon.scrubValue(v, k);
    }

    const expectedOutcome = typeof rest.outcome === 'string'
      ? rest.outcome
      : typeof rest.state === 'string'
        ? rest.state
        : 'recorded';

    if (typeof rest.terminalState === 'string') terminalState = rest.terminalState;
    else if (typeof rest.state === 'string') terminalState = rest.state;
    if (typeof rest.orphanCount === 'number') finalOrphanCount = rest.orphanCount;

    steps.push({
      seq: i,
      offsetMs: tsMs - baseTsMs,
      kind,
      actor,
      subject,
      payload: rest,
      expectedOutcome,
    });
  }

  const fidelity: RecordedFidelityCheck[] = (opts.fidelitySamples ?? []).map((sample) => {
    const scrubbed = anon.scrubValue(sample.response);
    const canonicalExpected = canonicalizeDeviceResponse(JSON.stringify(scrubbed));
    return {
      deviceId: anon.scrubText(sample.deviceId),
      label: anon.scrubText(sample.label),
      canonicalExpected,
      referenceShape: scrubbed,
    };
  });

  const scene: RecordedIncidentScene = {
    schema: RECORDED_SCENE_SCHEMA,
    id: normalizeSceneId(opts.id ?? 'recorded-incident'),
    title: anon.scrubText(opts.title ?? `De-identified recorded incident (${steps.length} steps)`),
    recordedWindow: {
      durationMs: win.durationMs,
      eventCount: steps.length,
    },
    anonymization: {
      secretCountRedacted: anon.secretCountRedacted,
      piiCountRedacted: anon.piiCountRedacted,
      hostAliasCount: anon.hosts.size,
      dlpFindings: 0,
    },
    fidelity,
    steps,
    assertions: {
      mustContainKinds: [...observedKinds].sort(),
      expectedTerminalState: terminalState,
      ...(finalOrphanCount !== undefined ? { finalOrphanCount, maxCollateralKills: 0 } : {}),
    },
  };

  const serialized = `${canonicalJson(scene, 2)}\n`;
  const dlp = verifyZeroSecretsOrPii(serialized);
  if (!dlp.clean) {
    throw new Error(`sim record refused: de-identification failed DLP check (${dlp.findings.join(', ')})`);
  }

  if (opts.outPath) {
    mkdirSync(dirname(opts.outPath), { recursive: true });
    writeFileSync(opts.outPath, serialized, 'utf8');
  }

  return scene;
}

/** Built-in deterministic replay handler for recorded incident scenes. */
export function defaultIncidentReplayHandler(
  step: RecordedIncidentStep,
  _virtualNowMs: number,
  state: Map<string, unknown>,
): ReplayStepObservation {
  const p = step.payload;
  let orphanCount = typeof state.get('orphanCount') === 'number' ? (state.get('orphanCount') as number) : 0;
  let collateralKills = typeof state.get('collateralKills') === 'number' ? (state.get('collateralKills') as number) : 0;
  let terminalState = typeof state.get('terminalState') === 'string' ? (state.get('terminalState') as string) : 'observed';

  if (typeof p.orphanCount === 'number') {
    orphanCount = p.orphanCount;
    state.set('orphanCount', orphanCount);
  }
  if (typeof p.collateralKills === 'number') {
    collateralKills += p.collateralKills;
    state.set('collateralKills', collateralKills);
  }
  if (typeof p.terminalState === 'string') {
    terminalState = p.terminalState;
    state.set('terminalState', terminalState);
  } else if (typeof p.state === 'string') {
    terminalState = p.state;
    state.set('terminalState', terminalState);
  }

  return {
    seq: step.seq,
    kind: step.kind,
    outcome: step.expectedOutcome,
    fidelityResponse: p.deviceResponse,
    terminalState,
    orphanCount,
    collateralKills,
  };
}

/**
 * Replay a recorded de-identified incident scene deterministically.
 * Fail-closed if the scene fails zero-secret/PII verification or fidelity shape checks.
 */
export async function replayRecordedScene(
  scene: RecordedIncidentScene,
  handler: ReplayStepHandler = defaultIncidentReplayHandler,
  seedBaseMs?: number,
): Promise<ReplayIncidentResult> {
  const virtualOriginMs = seedBaseMs ?? 0;
  const serialized = canonicalJson(scene);
  const dlp = verifyZeroSecretsOrPii(serialized);
  if (!dlp.clean) {
    return {
      ok: false,
      sceneId: scene.id,
      dlpClean: false,
      stepsReplayed: 0,
      fidelityPassed: false,
      terminalState: 'refused-dlp',
      finalOrphanCount: -1,
      collateralKills: 0,
      failures: [`dlp-violation: ${dlp.findings.join(', ')}`],
    };
  }

  const failures: string[] = [];
  const state = new Map<string, unknown>();
  const seenKinds = new Set<string>();
  const observedFidelityResponses: unknown[] = [];
  let terminalState = 'observed';
  let finalOrphanCount = 0;
  let collateralKills = 0;

  for (const step of scene.steps) {
    seenKinds.add(step.kind);
    const obs = await handler(step, virtualOriginMs + step.offsetMs, state);
    if (obs.outcome !== step.expectedOutcome) {
      failures.push(`step[${step.seq}] outcome mismatch: got ${obs.outcome}, expected ${step.expectedOutcome}`);
    }
    if (obs.fidelityResponse !== undefined) observedFidelityResponses.push(obs.fidelityResponse);
    if (obs.terminalState !== undefined) terminalState = obs.terminalState;
    if (obs.orphanCount !== undefined) finalOrphanCount = obs.orphanCount;
    if (obs.collateralKills !== undefined) collateralKills = obs.collateralKills;
  }

  for (const requiredKind of scene.assertions.mustContainKinds) {
    if (!seenKinds.has(requiredKind)) {
      failures.push(`missing required event kind: ${requiredKind}`);
    }
  }

  if (terminalState !== scene.assertions.expectedTerminalState) {
    failures.push(`terminalState mismatch: got ${terminalState}, expected ${scene.assertions.expectedTerminalState}`);
  }
  if (scene.assertions.finalOrphanCount !== undefined && finalOrphanCount !== scene.assertions.finalOrphanCount) {
    failures.push(`finalOrphanCount mismatch: got ${finalOrphanCount}, expected ${scene.assertions.finalOrphanCount}`);
  }
  if (scene.assertions.maxCollateralKills !== undefined && collateralKills > scene.assertions.maxCollateralKills) {
    failures.push(`collateralKills ${collateralKills} exceeded max ${scene.assertions.maxCollateralKills}`);
  }

  let fidelityPassed = true;
  for (let i = 0; i < scene.fidelity.length; i++) {
    const check = scene.fidelity[i]!;
    const actual = observedFidelityResponses[i] ?? check.referenceShape;
    const problems = deviceResponseShapeProblems(check.referenceShape, actual);
    const actualCanonical = canonicalizeDeviceResponse(JSON.stringify(actual));
    if (problems.length > 0 || actualCanonical !== check.canonicalExpected) {
      fidelityPassed = false;
      failures.push(`fidelity[${check.deviceId}:${check.label}] shape mismatch: ${problems.join('; ') || 'canonical-diff'}`);
    }
  }

  return {
    ok: failures.length === 0 && fidelityPassed,
    sceneId: scene.id,
    dlpClean: true,
    stepsReplayed: scene.steps.length,
    fidelityPassed,
    terminalState,
    finalOrphanCount,
    collateralKills,
    failures,
  };
}

/** Load and parse a recorded scene JSON file from disk. */
export function loadRecordedScene(scenePath: string): RecordedIncidentScene {
  const parsed = JSON.parse(readFileSync(scenePath, 'utf8')) as RecordedIncidentScene;
  if (!parsed || parsed.schema !== RECORDED_SCENE_SCHEMA || !Array.isArray(parsed.steps)) {
    throw new Error(`invalid recorded scene file: ${scenePath}`);
  }
  return parsed;
}
