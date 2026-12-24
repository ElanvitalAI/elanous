import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import type { InProcessHandlerContext, InProcessHandlerResult } from '../graph-runner/in-process-registry.js';

export type AssetProvenance = 'real' | 'generated' | 'unresolved';

export interface GeneratedAssetDisclosure {
  readonly step: string;
  readonly text: string;
}

export const GENERATED_ASSET_DISCLOSURE: GeneratedAssetDisclosure = {
  step: 'generated-asset-disclosure',
  text: '생성된 이미지·영상이 포함되어 있습니다.',
};

export function resolveAssetProvenance(kind: string): AssetProvenance {
  switch (kind) {
    case 'url':
    case 'image':
      return 'real';
    case 'text':
      return 'generated';
    default:
      return 'unresolved';
  }
}

export function hasWiredGeneratedProduction(
  productionReadiness: readonly { readonly step: string; readonly status: string }[],
): boolean {
  return productionReadiness.some((step) => step.step === 'cut' && step.status === 'wired');
}

export function requiresGeneratedAssetDisclosure(
  provenance: AssetProvenance,
  hasGeneratedProduction: boolean,
): boolean {
  return provenance === 'generated' || hasGeneratedProduction;
}

export function validateProvenancePlan(plan: {
  readonly provenance: AssetProvenance;
  readonly disclosure?: GeneratedAssetDisclosure;
}): void {
  if (plan.provenance === 'unresolved') {
    throw new Error('Asset provenance is unresolved; the advertising plan cannot be completed.');
  }
  if (plan.provenance === 'generated') {
    if (!plan.disclosure || !plan.disclosure.step.trim() || !plan.disclosure.text.trim()) {
      throw new Error('Generated assets require a non-empty disclosure step and text.');
    }
  }
}

export interface ProvenanceCost {
  readonly usd: number;
  readonly credits?: number;
  readonly currency?: string;
  readonly source?: string;
}

export interface MotionCutProvenance {
  readonly cutId: string;
  readonly source: Exclude<AssetProvenance, 'unresolved'>;
  readonly provider: string;
  readonly model: string;
  readonly prompt: string;
  readonly seed: number | string;
  readonly cost: ProvenanceCost;
}

export interface MusicLicenseManifestEntry {
  readonly trackId: string;
  readonly title?: string;
  readonly provider: string;
  readonly license: string;
  readonly licenseRef: string;
  readonly cost?: ProvenanceCost;
}

export interface MotionArtifactProvenance {
  readonly schema: 'ad-provenance@1';
  readonly artifactPath: string;
  readonly provenance: AssetProvenance;
  readonly disclosure?: GeneratedAssetDisclosure;
  readonly cuts: readonly MotionCutProvenance[];
  readonly musicManifest: readonly MusicLicenseManifestEntry[];
  readonly totalCost: { readonly usd: number; readonly credits: number; readonly currency: string };
  readonly createdAt: string;
}

export interface MotionArtifactProvenanceInput {
  readonly artifactPath: string;
  readonly provenance?: AssetProvenance;
  readonly disclosure?: GeneratedAssetDisclosure;
  readonly cuts: readonly MotionCutProvenance[];
  readonly musicManifest: readonly MusicLicenseManifestEntry[];
  readonly createdAt?: string;
}

export type ProvenanceReadResult =
  | { readonly status: 'ok'; readonly sidecarPath: string; readonly provenance: MotionArtifactProvenance }
  | { readonly status: 'missing'; readonly sidecarPath: string; readonly reason: string }
  | { readonly status: 'unreadable'; readonly sidecarPath: string; readonly reason: string }
  | { readonly status: 'invalid'; readonly sidecarPath: string; readonly reason: string };

export interface GitRunResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

export type GitRunner = (args: readonly string[], cwd?: string) => GitRunResult;

export interface GitAddGuardResult {
  readonly ok: boolean;
  readonly status: 'allowed' | 'rejected' | 'unreadable';
  readonly refused: readonly string[];
  readonly reason?: string;
}

export interface MotionDeliveryItem {
  readonly artifactPath: string;
  readonly provenanceInput?: MotionArtifactProvenanceInput;
}

export interface MotionDeliveryItemResult {
  readonly artifactPath: string;
  readonly sidecarPath: string;
  readonly status: 'delivered' | 'rejected' | 'unmeasurable';
  readonly delivered: boolean;
  readonly reason?: string;
  readonly provenance?: MotionArtifactProvenance;
}

export interface MotionDeliveryBatchResult {
  readonly outcome: 'delivered' | 'rejected' | 'unmeasurable';
  readonly deliveredCount: number;
  readonly items: readonly MotionDeliveryItemResult[];
  readonly refusedReasons: readonly string[];
  readonly gitGuard: GitAddGuardResult;
}

const VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.webm', '.mkv', '.avi', '.m4v']);
const DISALLOWED_PROVENANCE_KEYS = new Set([
  'customername',
  'customer_name',
  'clientname',
  'client_name',
  'customer',
  'secret',
  'apikey',
  'api_key',
  'token',
  'password',
]);
const SECRET_PATTERNS: readonly RegExp[] = [
  /\bsk-[A-Za-z0-9]{16,}\b/,
  /\bghp_[A-Za-z0-9]{20,}\b/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];

export function provenanceSidecarPath(artifactPath: string): string {
  return `${artifactPath}.provenance.json`;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isFiniteNonNegative(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

export function detectProvenanceSecretsOrCustomerNames(
  value: unknown,
  forbiddenCustomerNames: readonly string[] = [],
  path = 'provenance',
): string | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'string') {
    for (const pattern of SECRET_PATTERNS) {
      if (pattern.test(value)) {
        return `Disallowed secret material detected at ${path}.`;
      }
    }
    const lower = value.toLowerCase();
    for (const name of forbiddenCustomerNames) {
      const trimmed = name.trim();
      if (trimmed.length > 0 && lower.includes(trimmed.toLowerCase())) {
        return `Disallowed customer name "${trimmed}" detected at ${path}.`;
      }
    }
    return undefined;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const hit = detectProvenanceSecretsOrCustomerNames(value[i], forbiddenCustomerNames, `${path}[${i}]`);
      if (hit) return hit;
    }
    return undefined;
  }
  if (typeof value === 'object') {
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (DISALLOWED_PROVENANCE_KEYS.has(key.toLowerCase())) {
        return `Disallowed field "${key}" detected at ${path}.${key}.`;
      }
      const hit = detectProvenanceSecretsOrCustomerNames(entry, forbiddenCustomerNames, `${path}.${key}`);
      if (hit) return hit;
    }
  }
  return undefined;
}

function validateCost(cost: unknown, label: string): string | undefined {
  if (!cost || typeof cost !== 'object') return `${label} cost must be an object.`;
  const record = cost as Record<string, unknown>;
  if (!isFiniteNonNegative(record.usd)) return `${label} cost.usd must be a finite non-negative number.`;
  if (record.credits !== undefined && !isFiniteNonNegative(record.credits)) {
    return `${label} cost.credits must be a finite non-negative number.`;
  }
  return undefined;
}

export function buildMotionArtifactProvenance(
  input: MotionArtifactProvenanceInput,
  opts?: { readonly forbiddenCustomerNames?: readonly string[] },
): { readonly ok: true; readonly value: MotionArtifactProvenance } | { readonly ok: false; readonly reason: string } {
  if (!input || typeof input !== 'object') {
    return { ok: false, reason: 'Provenance payload must be an object.' };
  }
  if (!isNonEmptyString(input.artifactPath)) {
    return { ok: false, reason: 'Provenance artifactPath must be non-empty.' };
  }
  const secretHit = detectProvenanceSecretsOrCustomerNames(input, opts?.forbiddenCustomerNames);
  if (secretHit) {
    return { ok: false, reason: `Refused provenance containing disallowed customer name or secret: ${secretHit}` };
  }
  if (!Array.isArray(input.cuts) || input.cuts.length === 0) {
    return { ok: false, reason: 'Provenance must include at least one cut entry.' };
  }
  let usdTotal = 0;
  let creditsTotal = 0;
  let hasGeneratedCut = false;
  for (let i = 0; i < input.cuts.length; i += 1) {
    const cut = input.cuts[i];
    if (!cut || typeof cut !== 'object') {
      return { ok: false, reason: `Cut[${i}] must be an object.` };
    }
    if (!isNonEmptyString(cut.cutId)) return { ok: false, reason: `Cut[${i}].cutId must be non-empty.` };
    if (cut.source !== 'real' && cut.source !== 'generated') {
      return { ok: false, reason: `Cut[${i}].source must be 'real' or 'generated'.` };
    }
    if (cut.source === 'generated') hasGeneratedCut = true;
    if (!isNonEmptyString(cut.provider)) return { ok: false, reason: `Cut[${i}].provider must be non-empty.` };
    if (!isNonEmptyString(cut.model)) return { ok: false, reason: `Cut[${i}].model must be non-empty.` };
    if (typeof cut.prompt !== 'string' || (cut.source === 'generated' && cut.prompt.trim().length === 0)) {
      return { ok: false, reason: `Cut[${i}].prompt must be non-empty for generated cuts.` };
    }
    const validSeed = (typeof cut.seed === 'number' && Number.isFinite(cut.seed)) || isNonEmptyString(cut.seed);
    if (!validSeed) return { ok: false, reason: `Cut[${i}].seed must be a finite number or non-empty string.` };
    const costErr = validateCost(cut.cost, `Cut[${i}]`);
    if (costErr) return { ok: false, reason: costErr };
    usdTotal += cut.cost.usd;
    creditsTotal += cut.cost.credits ?? 0;
  }
  if (!Array.isArray(input.musicManifest)) {
    return { ok: false, reason: 'Provenance musicManifest must be an array.' };
  }
  for (let i = 0; i < input.musicManifest.length; i += 1) {
    const track = input.musicManifest[i];
    if (!track || typeof track !== 'object') {
      return { ok: false, reason: `musicManifest[${i}] must be an object.` };
    }
    if (!isNonEmptyString(track.trackId)) return { ok: false, reason: `musicManifest[${i}].trackId must be non-empty.` };
    if (!isNonEmptyString(track.provider)) return { ok: false, reason: `musicManifest[${i}].provider must be non-empty.` };
    if (!isNonEmptyString(track.license)) return { ok: false, reason: `musicManifest[${i}].license must be non-empty.` };
    if (!isNonEmptyString(track.licenseRef)) return { ok: false, reason: `musicManifest[${i}].licenseRef must be non-empty.` };
    if (track.cost !== undefined) {
      const costErr = validateCost(track.cost, `musicManifest[${i}]`);
      if (costErr) return { ok: false, reason: costErr };
      usdTotal += track.cost.usd;
      creditsTotal += track.cost.credits ?? 0;
    }
  }
  const provenance: AssetProvenance = input.provenance ?? (hasGeneratedCut ? 'generated' : 'real');
  const disclosure = input.disclosure ?? (requiresGeneratedAssetDisclosure(provenance, hasGeneratedCut)
    ? GENERATED_ASSET_DISCLOSURE
    : undefined);
  try {
    validateProvenancePlan({ provenance, disclosure });
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
  return {
    ok: true,
    value: {
      schema: 'ad-provenance@1',
      artifactPath: input.artifactPath,
      provenance,
      ...(disclosure ? { disclosure } : {}),
      cuts: input.cuts,
      musicManifest: input.musicManifest,
      totalCost: {
        usd: Number(usdTotal.toFixed(6)),
        credits: Number(creditsTotal.toFixed(6)),
        currency: 'USD',
      },
      createdAt: isNonEmptyString(input.createdAt) ? input.createdAt : new Date().toISOString(),
    },
  };
}

export function writeArtifactProvenanceSidecar(
  input: MotionArtifactProvenanceInput,
  opts?: { readonly forbiddenCustomerNames?: readonly string[] },
): { readonly ok: true; readonly sidecarPath: string; readonly provenance: MotionArtifactProvenance } | { readonly ok: false; readonly reason: string } {
  const built = buildMotionArtifactProvenance(input, opts);
  if (!built.ok) return built;
  const sidecarPath = provenanceSidecarPath(built.value.artifactPath);
  const tmpPath = join(dirname(sidecarPath), `.provenance-${randomUUID()}.tmp.json`);
  try {
    mkdirSync(dirname(sidecarPath), { recursive: true });
    writeFileSync(tmpPath, `${JSON.stringify(built.value, null, 2)}\n`, 'utf8');
    renameSync(tmpPath, sidecarPath);
    return { ok: true, sidecarPath, provenance: built.value };
  } catch (error) {
    try {
      if (existsSync(tmpPath)) rmSync(tmpPath, { force: true });
    } catch { /* best-effort cleanup */ }
    return {
      ok: false,
      reason: `Could not write provenance sidecar (${sidecarPath}): ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

export function readArtifactProvenanceSidecar(
  artifactPath: string,
  opts?: { readonly forbiddenCustomerNames?: readonly string[] },
): ProvenanceReadResult {
  const sidecarPath = provenanceSidecarPath(artifactPath);
  if (!existsSync(sidecarPath)) {
    return { status: 'missing', sidecarPath, reason: `Missing provenance sidecar: ${sidecarPath}` };
  }
  let raw: string;
  try {
    raw = readFileSync(sidecarPath, 'utf8');
  } catch (error) {
    return {
      status: 'unreadable',
      sidecarPath,
      reason: `Could not read provenance sidecar (${sidecarPath}): ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  if (!raw.trim()) {
    return { status: 'unreadable', sidecarPath, reason: `Could not read provenance sidecar (${sidecarPath}): file is empty.` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    return {
      status: 'unreadable',
      sidecarPath,
      reason: `Could not read provenance sidecar (${sidecarPath}): invalid JSON (${error instanceof Error ? error.message : String(error)}).`,
    };
  }
  if (!parsed || typeof parsed !== 'object' || (parsed as { schema?: unknown }).schema !== 'ad-provenance@1') {
    return {
      status: 'invalid',
      sidecarPath,
      reason: `Invalid provenance sidecar (${sidecarPath}): expected schema ad-provenance@1.`,
    };
  }
  const validated = buildMotionArtifactProvenance(parsed as MotionArtifactProvenanceInput, opts);
  if (!validated.ok) {
    return { status: 'invalid', sidecarPath, reason: `Invalid provenance sidecar (${sidecarPath}): ${validated.reason}` };
  }
  return { status: 'ok', sidecarPath, provenance: validated.value };
}

function defaultGitRunner(args: readonly string[], cwd?: string): GitRunResult {
  const res = spawnSync('git', [...args], { cwd, encoding: 'utf8' });
  return {
    status: res.status,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? (res.error ? res.error.message : ''),
  };
}

function isVideoFilePath(filePath: string): boolean {
  return VIDEO_EXTENSIONS.has(extname(filePath).toLowerCase());
}

export function guardGitAddGeneratedVideos(
  paths: readonly string[],
  opts?: {
    readonly cwd?: string;
    readonly forbiddenCustomerNames?: readonly string[];
  },
): GitAddGuardResult {
  const refused: string[] = [];
  const reasons: string[] = [];
  let hadUnreadable = false;
  for (const rawPath of paths) {
    if (!isNonEmptyString(rawPath)) continue;
    const resolved = opts?.cwd ? resolve(opts.cwd, rawPath) : resolve(rawPath);
    if (!isVideoFilePath(resolved)) continue;
    const sidecar = readArtifactProvenanceSidecar(resolved, { forbiddenCustomerNames: opts?.forbiddenCustomerNames });
    if (sidecar.status === 'unreadable') {
      hadUnreadable = true;
      refused.push(rawPath);
      reasons.push(`Could not read provenance before git add for video path ${rawPath}: ${sidecar.reason}`);
      continue;
    }
    if (sidecar.status === 'missing' || sidecar.status === 'invalid') {
      refused.push(rawPath);
      reasons.push(`Refused git add for video path without valid provenance (${rawPath}): ${sidecar.reason}`);
      continue;
    }
    const hasGenerated = sidecar.provenance.provenance === 'generated'
      || sidecar.provenance.cuts.some((cut) => cut.source === 'generated');
    if (hasGenerated) {
      refused.push(rawPath);
      reasons.push(`Refused git add for generated video path: ${rawPath}`);
    } else {
      refused.push(rawPath);
      reasons.push(`Refused git add for rendered video path: ${rawPath}`);
    }
  }
  if (refused.length > 0) {
    return {
      ok: false,
      status: hadUnreadable ? 'unreadable' : 'rejected',
      refused,
      reason: reasons.join('; '),
    };
  }
  return { ok: true, status: 'allowed', refused: [] };
}

export function checkGitStagedGeneratedVideos(
  cwd: string,
  opts?: { readonly runGit?: GitRunner; readonly forbiddenCustomerNames?: readonly string[] },
): GitAddGuardResult {
  const runGit = opts?.runGit ?? defaultGitRunner;
  const staged = runGit(['diff', '--cached', '--name-only', '-z'], cwd);
  if (staged.status !== 0) {
    return {
      ok: false,
      status: 'unreadable',
      refused: [],
      reason: `Could not read git staged files in ${cwd}: ${staged.stderr.trim() || `exit ${String(staged.status)}`}`,
    };
  }
  const files = staged.stdout.split('\0').filter((entry) => entry.length > 0);
  return guardGitAddGeneratedVideos(files, { cwd, forbiddenCustomerNames: opts?.forbiddenCustomerNames });
}

export function attemptGitAddWithProvenanceGuard(
  cwd: string,
  paths: readonly string[],
  opts?: { readonly runGit?: GitRunner; readonly forbiddenCustomerNames?: readonly string[] },
): GitAddGuardResult {
  const guard = guardGitAddGeneratedVideos(paths, { cwd, forbiddenCustomerNames: opts?.forbiddenCustomerNames });
  if (!guard.ok) return guard;
  const runGit = opts?.runGit ?? defaultGitRunner;
  const addResult = runGit(['add', '--', ...paths], cwd);
  if (addResult.status !== 0) {
    return {
      ok: false,
      status: 'unreadable',
      refused: [...paths],
      reason: `Could not run git add in ${cwd}: ${addResult.stderr.trim() || `exit ${String(addResult.status)}`}`,
    };
  }
  return checkGitStagedGeneratedVideos(cwd, opts);
}

export function deliverMotionArtifactWithProvenance(
  items: readonly MotionDeliveryItem[],
  opts?: {
    readonly repoDir?: string;
    readonly gitAddPaths?: readonly string[];
    readonly runGit?: GitRunner;
    readonly forbiddenCustomerNames?: readonly string[];
  },
): MotionDeliveryBatchResult {
  const results: MotionDeliveryItemResult[] = [];
  const refusedReasons: string[] = [];

  for (const item of items) {
    const sidecarPath = provenanceSidecarPath(item.artifactPath);
    if (!existsSync(item.artifactPath)) {
      const reason = `Could not read rendered artifact: ${item.artifactPath}`;
      refusedReasons.push(reason);
      results.push({ artifactPath: item.artifactPath, sidecarPath, status: 'unmeasurable', delivered: false, reason });
      continue;
    }
    try {
      const bytes = readFileSync(item.artifactPath);
      if (bytes.length === 0) {
        const reason = `Could not read rendered artifact (${item.artifactPath}): file is empty.`;
        refusedReasons.push(reason);
        results.push({ artifactPath: item.artifactPath, sidecarPath, status: 'unmeasurable', delivered: false, reason });
        continue;
      }
    } catch (error) {
      const reason = `Could not read rendered artifact (${item.artifactPath}): ${error instanceof Error ? error.message : String(error)}`;
      refusedReasons.push(reason);
      results.push({ artifactPath: item.artifactPath, sidecarPath, status: 'unmeasurable', delivered: false, reason });
      continue;
    }

    const read = readArtifactProvenanceSidecar(item.artifactPath, { forbiddenCustomerNames: opts?.forbiddenCustomerNames });
    if (read.status === 'unreadable') {
      refusedReasons.push(read.reason);
      results.push({ artifactPath: item.artifactPath, sidecarPath, status: 'unmeasurable', delivered: false, reason: read.reason });
      continue;
    }
    if (read.status === 'missing' || read.status === 'invalid') {
      refusedReasons.push(read.reason);
      results.push({ artifactPath: item.artifactPath, sidecarPath, status: 'rejected', delivered: false, reason: read.reason });
      continue;
    }
    results.push({
      artifactPath: item.artifactPath,
      sidecarPath: read.sidecarPath,
      status: 'delivered',
      delivered: true,
      provenance: read.provenance,
    });
  }

  let gitGuard: GitAddGuardResult = { ok: true, status: 'allowed', refused: [] };
  if (opts?.gitAddPaths && opts.gitAddPaths.length > 0) {
    gitGuard = opts.repoDir
      ? attemptGitAddWithProvenanceGuard(opts.repoDir, opts.gitAddPaths, {
        runGit: opts.runGit,
        forbiddenCustomerNames: opts.forbiddenCustomerNames,
      })
      : guardGitAddGeneratedVideos(opts.gitAddPaths, { forbiddenCustomerNames: opts?.forbiddenCustomerNames });
  } else if (opts?.repoDir) {
    gitGuard = checkGitStagedGeneratedVideos(opts.repoDir, {
      runGit: opts.runGit,
      forbiddenCustomerNames: opts.forbiddenCustomerNames,
    });
  }

  if (!gitGuard.ok && gitGuard.reason) {
    refusedReasons.push(gitGuard.reason);
  }

  const rawDeliveredCount = results.filter((r) => r.delivered).length;
  const deliveredCount = gitGuard.ok ? rawDeliveredCount : 0;
  const hasUnmeasurable = gitGuard.status === 'unreadable' || results.some((r) => r.status === 'unmeasurable');
  const outcome: MotionDeliveryBatchResult['outcome'] = !gitGuard.ok
    ? (gitGuard.status === 'unreadable' ? 'unmeasurable' : 'rejected')
    : deliveredCount > 0 && results.every((r) => r.delivered)
      ? 'delivered'
      : hasUnmeasurable && deliveredCount === 0
        ? 'unmeasurable'
        : deliveredCount > 0
          ? 'delivered'
          : 'rejected';

  return {
    outcome,
    deliveredCount,
    items: results,
    refusedReasons,
    gitGuard,
  };
}

interface MotionProvenanceGraphInput {
  readonly artifacts?: readonly MotionDeliveryItem[];
  readonly repoDir?: string;
  readonly gitAddPaths?: readonly string[];
  readonly forbiddenCustomerNames?: readonly string[];
}

export async function motionProvenanceWriteHandler(context: InProcessHandlerContext): Promise<InProcessHandlerResult> {
  const input = (context.graphInput ?? context.input ?? {}) as MotionProvenanceGraphInput;
  const artifacts = Array.isArray(input.artifacts) ? input.artifacts : [];
  if (artifacts.length === 0) {
    return {
      ok: false,
      outcome: 'rejected',
      result: { provenance_files: [], refused_reasons: ['No artifacts supplied to motion-provenance-write.'] },
      error: 'No artifacts supplied to motion-provenance-write.',
    };
  }
  const provenanceFiles: string[] = [];
  const refusedReasons: string[] = [];
  for (const item of artifacts) {
    if (!item.provenanceInput) continue;
    const written = writeArtifactProvenanceSidecar(item.provenanceInput, {
      forbiddenCustomerNames: input.forbiddenCustomerNames,
    });
    if (written.ok) {
      provenanceFiles.push(written.sidecarPath);
    } else {
      refusedReasons.push(written.reason);
    }
  }
  if (refusedReasons.length > 0 && provenanceFiles.length === 0) {
    return {
      ok: false,
      outcome: 'rejected',
      result: { provenance_files: provenanceFiles, refused_reasons: refusedReasons },
      error: refusedReasons.join('; '),
    };
  }
  return {
    ok: true,
    outcome: 'ok',
    result: { provenance_files: provenanceFiles, refused_reasons: refusedReasons },
  };
}

export async function motionProvenanceVerifyHandler(context: InProcessHandlerContext): Promise<InProcessHandlerResult> {
  const input = (context.graphInput ?? context.input ?? {}) as MotionProvenanceGraphInput;
  const artifacts = Array.isArray(input.artifacts) ? input.artifacts : [];
  if (artifacts.length === 0) {
    return {
      ok: false,
      outcome: 'unmeasurable',
      result: { delivery_results: [], delivered_count: 0, refused_reasons: ['No artifacts supplied to motion-provenance-verify.'] },
      error: 'No artifacts supplied to motion-provenance-verify.',
    };
  }
  const batch = deliverMotionArtifactWithProvenance(artifacts, {
    repoDir: input.repoDir,
    gitAddPaths: input.gitAddPaths,
    forbiddenCustomerNames: input.forbiddenCustomerNames,
  });
  return {
    ok: batch.outcome === 'delivered',
    outcome: batch.outcome,
    result: {
      status: batch.outcome,
      delivery_results: batch.items,
      delivered_count: batch.deliveredCount,
      refused_reasons: batch.refusedReasons,
      git_guard: batch.gitGuard,
    },
    ...(batch.refusedReasons.length > 0 ? { error: batch.refusedReasons.join('; ') } : {}),
  };
}
