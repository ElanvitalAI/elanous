import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { lowerGraphV2 } from '../graph-v2/lower.js';
import { compilePluginYaml, readPluginYamlGeneratedManifest } from '../plugins/core/plugin-yaml.js';

export type PlaybookExit = 'confirming' | 'diverging' | 'inconclusive';
export type CausalDirection = 'up' | 'down';

export interface PlaybookCausalLink {
  readonly linkId: string;
  readonly from: string;
  readonly to: string;
  readonly expectedDirection: CausalDirection;
  readonly minDelta: number;
  readonly etaDays: number;
  readonly weight: number;
}

export interface MarketPlaybookSeed {
  readonly schema: number;
  readonly playbookId: string;
  readonly title: string;
  readonly graphRef: string;
  readonly executionMode: string;
  readonly liveOrderAllowed: boolean;
  readonly disclaimer: string;
  readonly forbiddenCapabilities: readonly string[];
  readonly exits: readonly PlaybookExit[];
  readonly thresholds: {
    readonly confirmingMinRatio: number;
    readonly divergingMinRatio: number;
    readonly minObservedLinks: number;
  };
  readonly causalChain: readonly PlaybookCausalLink[];
  readonly outputs: {
    readonly card: {
      readonly format: string;
      readonly includeChainTrace: boolean;
    };
    readonly paper: {
      readonly mode: string;
      readonly requireHitl: boolean;
      readonly defaultInstrument: string;
      readonly maxNotionalKrw: number;
    };
  };
}

export interface PlaybookLinkObservation {
  readonly linkId: string;
  readonly observedDirection: CausalDirection;
  readonly observedDelta: number;
  readonly evidenceRef: string;
}

export interface PlaybookCodeAuditResult {
  readonly ok: boolean;
  readonly scannedFiles: readonly string[];
  readonly codeFiles: readonly string[];
}

export interface MarketPlaybookValidationResult {
  readonly ok: boolean;
  readonly pluginId: string;
  readonly codeAudit: PlaybookCodeAuditResult;
  readonly forbiddenCapabilitiesFound: readonly string[];
  readonly graphErrors: readonly string[];
  readonly manifestErrors: readonly string[];
}

export interface PlaybookCardOutput {
  readonly format: string;
  readonly playbookId: string;
  readonly title: string;
  readonly exit: PlaybookExit;
  readonly disclaimer: string;
  readonly summary: string;
  readonly chainTrace: readonly string[];
}

export interface PlaybookPaperOutput {
  readonly mode: 'paper-only';
  readonly liveOrderAllowed: false;
  readonly approvalRequired: boolean;
  readonly status: 'pending_approval' | 'not_triggered';
  readonly instrument: string;
  readonly maxNotionalKrw: number;
  readonly exit: PlaybookExit;
}

export interface MarketPlaybookEvaluation {
  readonly playbookId: string;
  readonly exit: PlaybookExit;
  readonly confirmingWeight: number;
  readonly divergingWeight: number;
  readonly totalObservedWeight: number;
  readonly observedLinkCount: number;
  readonly card: PlaybookCardOutput;
  readonly paper: PlaybookPaperOutput;
  readonly canonicalHash: string;
}

const CODE_EXTENSIONS = new Set([
  '.ts', '.tsx', '.mts', '.cts',
  '.js', '.jsx', '.mjs', '.cjs',
  '.py', '.sh', '.bash', '.zsh', '.rb', '.go', '.rs',
]);

const ORDER_CAPABILITY_PATTERN = /^(?:order|trade|broker):/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`market playbook field ${field} must be a non-empty string`);
  }
  return value.trim();
}

function asFiniteNumber(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`market playbook field ${field} must be a finite number`);
  }
  return value;
}

function asStringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || !item.trim())) {
    throw new Error(`market playbook field ${field} must be a string array`);
  }
  return value.map((item) => (item as string).trim());
}

function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** Detect any declared order/live-trading capability that must be refused at install time. */
export function findForbiddenOrderCapabilities(
  capabilities: readonly string[],
  extraForbidden: readonly string[] = [],
): string[] {
  const extraSet = new Set(extraForbidden.map((item) => item.trim().toLowerCase()));
  const found: string[] = [];
  for (const rawCap of capabilities) {
    const cap = rawCap.trim();
    if (!cap) continue;
    const lowered = cap.toLowerCase();
    if (ORDER_CAPABILITY_PATTERN.test(cap) || extraSet.has(lowered)) {
      if (!found.includes(cap)) found.push(cap);
    }
  }
  return found.sort();
}

/** Recursively audit a plugin bundle directory to verify it contains zero code files. */
export function auditPlaybookBundleZeroCode(pluginDir: string): PlaybookCodeAuditResult {
  const root = resolve(pluginDir);
  const scannedFiles: string[] = [];
  const codeFiles: string[] = [];

  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === '.git' || entry.name === 'node_modules') continue;
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
        continue;
      }
      const rel = relative(root, fullPath).replace(/\\/g, '/');
      scannedFiles.push(rel);
      const ext = extname(entry.name).toLowerCase();
      if (CODE_EXTENSIONS.has(ext)) {
        codeFiles.push(rel);
      }
    }
  };

  if (existsSync(root)) walk(root);
  scannedFiles.sort();
  codeFiles.sort();
  return {
    ok: codeFiles.length === 0,
    scannedFiles,
    codeFiles,
  };
}

/** Load and validate a declarative market playbook seed YAML file. */
export function loadMarketPlaybookSeed(seedPath: string): MarketPlaybookSeed {
  const parsed = parseYaml(readFileSync(seedPath, 'utf8'));
  if (!isRecord(parsed)) throw new Error('market playbook seed YAML must be a mapping');

  const thresholdsRaw = parsed.thresholds;
  if (!isRecord(thresholdsRaw)) throw new Error('market playbook seed requires thresholds mapping');

  const outputsRaw = parsed.outputs;
  if (!isRecord(outputsRaw) || !isRecord(outputsRaw.card) || !isRecord(outputsRaw.paper)) {
    throw new Error('market playbook seed requires outputs.card and outputs.paper mappings');
  }

  const chainRaw = parsed.causal_chain;
  if (!Array.isArray(chainRaw) || chainRaw.length === 0) {
    throw new Error('market playbook seed requires a non-empty causal_chain list');
  }

  const causalChain: PlaybookCausalLink[] = chainRaw.map((entry, idx) => {
    if (!isRecord(entry)) throw new Error(`causal_chain[${idx}] must be a mapping`);
    const dir = asNonEmptyString(entry.expected_direction, `causal_chain[${idx}].expected_direction`);
    if (dir !== 'up' && dir !== 'down') {
      throw new Error(`causal_chain[${idx}].expected_direction must be up or down`);
    }
    return {
      linkId: asNonEmptyString(entry.link_id, `causal_chain[${idx}].link_id`),
      from: asNonEmptyString(entry.from, `causal_chain[${idx}].from`),
      to: asNonEmptyString(entry.to, `causal_chain[${idx}].to`),
      expectedDirection: dir,
      minDelta: asFiniteNumber(entry.min_delta, `causal_chain[${idx}].min_delta`),
      etaDays: asFiniteNumber(entry.eta_days, `causal_chain[${idx}].eta_days`),
      weight: asFiniteNumber(entry.weight, `causal_chain[${idx}].weight`),
    };
  });

  const exits = asStringArray(parsed.exits, 'exits');
  for (const exit of exits) {
    if (exit !== 'confirming' && exit !== 'diverging' && exit !== 'inconclusive') {
      throw new Error(`unsupported playbook exit: ${exit}`);
    }
  }

  if (parsed.live_order_allowed !== false) {
    throw new Error('market playbook seed must keep live_order_allowed=false');
  }

  return {
    schema: asFiniteNumber(parsed.schema, 'schema'),
    playbookId: asNonEmptyString(parsed.playbook_id, 'playbook_id'),
    title: asNonEmptyString(parsed.title, 'title'),
    graphRef: asNonEmptyString(parsed.graph_ref, 'graph_ref'),
    executionMode: asNonEmptyString(parsed.execution_mode, 'execution_mode'),
    liveOrderAllowed: false,
    disclaimer: asNonEmptyString(parsed.disclaimer, 'disclaimer'),
    forbiddenCapabilities: asStringArray(parsed.forbidden_capabilities, 'forbidden_capabilities'),
    exits: exits as PlaybookExit[],
    thresholds: {
      confirmingMinRatio: asFiniteNumber(thresholdsRaw.confirming_min_ratio, 'thresholds.confirming_min_ratio'),
      divergingMinRatio: asFiniteNumber(thresholdsRaw.diverging_min_ratio, 'thresholds.diverging_min_ratio'),
      minObservedLinks: asFiniteNumber(thresholdsRaw.min_observed_links, 'thresholds.min_observed_links'),
    },
    causalChain,
    outputs: {
      card: {
        format: asNonEmptyString(outputsRaw.card.format, 'outputs.card.format'),
        includeChainTrace: Boolean(outputsRaw.card.include_chain_trace),
      },
      paper: {
        mode: asNonEmptyString(outputsRaw.paper.mode, 'outputs.paper.mode'),
        requireHitl: Boolean(outputsRaw.paper.require_hitl),
        defaultInstrument: asNonEmptyString(outputsRaw.paper.default_instrument, 'outputs.paper.default_instrument'),
        maxNotionalKrw: asFiniteNumber(outputsRaw.paper.max_notional_krw, 'outputs.paper.max_notional_krw'),
      },
    },
  };
}

/** Validate a pure-YAML market playbook plugin bundle: 0 code files, parity, graph/v2 lowering, and 0 order capabilities. */
export function validateMarketPlaybookBundle(pluginDir: string): MarketPlaybookValidationResult {
  const root = resolve(pluginDir);
  const codeAudit = auditPlaybookBundleZeroCode(root);
  const manifestErrors: string[] = [];
  const graphErrors: string[] = [];
  let pluginId = '';
  let forbiddenCapabilitiesFound: string[] = [];

  try {
    const generated = compilePluginYaml(root);
    const parsedManifest = JSON.parse(generated) as Record<string, unknown>;
    pluginId = typeof parsedManifest.id === 'string' ? parsedManifest.id : '';
    readPluginYamlGeneratedManifest(root);

    const ext = isRecord(parsedManifest.extensions) && isRecord(parsedManifest.extensions['ai.elanous'])
      ? parsedManifest.extensions['ai.elanous']
      : undefined;
    const declaredCaps = Array.isArray(ext?.capabilities)
      ? ext.capabilities.filter((item): item is string => typeof item === 'string')
      : [];
    const customExt = isRecord(ext?.ext) ? ext.ext : undefined;
    const declaredForbidden = Array.isArray(customExt?.forbiddenCapabilities)
      ? customExt.forbiddenCapabilities.filter((item): item is string => typeof item === 'string')
      : [];
    forbiddenCapabilitiesFound = findForbiddenOrderCapabilities(declaredCaps, declaredForbidden);

    const graphAssets = Array.isArray(ext?.graphs)
      ? ext.graphs.filter((item): item is string => typeof item === 'string')
      : [];
    for (const asset of graphAssets) {
      const fullGraphPath = resolve(root, asset);
      const lowered = lowerGraphV2(readFileSync(fullGraphPath, 'utf8'), { label: asset });
      for (const err of lowered.errors) {
        graphErrors.push(`${err.path}: ${err.message}`);
      }
      if (!lowered.template) {
        graphErrors.push(`${asset}: graph failed to lower into template`);
      }
    }
  } catch (error) {
    manifestErrors.push(error instanceof Error ? error.message : String(error));
  }

  return {
    ok: codeAudit.ok
      && forbiddenCapabilitiesFound.length === 0
      && graphErrors.length === 0
      && manifestErrors.length === 0,
    pluginId,
    codeAudit,
    forbiddenCapabilitiesFound,
    graphErrors,
    manifestErrors,
  };
}

/** Deterministically evaluate a declarative market playbook seed against observations and emit card + paper outputs. */
export function evaluateMarketPlaybook(
  seed: MarketPlaybookSeed,
  observations: readonly PlaybookLinkObservation[],
): MarketPlaybookEvaluation {
  const obsByLink = new Map<string, PlaybookLinkObservation>();
  for (const obs of observations) {
    obsByLink.set(obs.linkId, obs);
  }

  let confirmingWeight = 0;
  let divergingWeight = 0;
  let totalObservedWeight = 0;
  let observedLinkCount = 0;
  const chainTrace: string[] = [];

  for (const link of seed.causalChain) {
    const obs = obsByLink.get(link.linkId);
    if (!obs) {
      chainTrace.push(`${link.linkId} (${link.from} -> ${link.to}): unobserved`);
      continue;
    }
    observedLinkCount += 1;
    totalObservedWeight += link.weight;
    const magnitudeSufficient = Math.abs(obs.observedDelta) >= link.minDelta;
    if (obs.observedDirection === link.expectedDirection && magnitudeSufficient) {
      confirmingWeight += link.weight;
      chainTrace.push(
        `${link.linkId} (${link.from} -> ${link.to}): confirming [${obs.observedDirection} ${obs.observedDelta}, ref:${obs.evidenceRef}]`,
      );
    } else if (obs.observedDirection !== link.expectedDirection && magnitudeSufficient) {
      divergingWeight += link.weight;
      chainTrace.push(
        `${link.linkId} (${link.from} -> ${link.to}): diverging [${obs.observedDirection} ${obs.observedDelta}, ref:${obs.evidenceRef}]`,
      );
    } else {
      chainTrace.push(
        `${link.linkId} (${link.from} -> ${link.to}): inconclusive [${obs.observedDirection} ${obs.observedDelta}, ref:${obs.evidenceRef}]`,
      );
    }
  }

  const confirmingRatio = totalObservedWeight > 0 ? confirmingWeight / totalObservedWeight : 0;
  const divergingRatio = totalObservedWeight > 0 ? divergingWeight / totalObservedWeight : 0;

  let exit: PlaybookExit = 'inconclusive';
  if (observedLinkCount >= seed.thresholds.minObservedLinks) {
    if (confirmingRatio >= seed.thresholds.confirmingMinRatio) {
      exit = 'confirming';
    } else if (divergingRatio >= seed.thresholds.divergingMinRatio) {
      exit = 'diverging';
    }
  }

  const card: PlaybookCardOutput = {
    format: seed.outputs.card.format,
    playbookId: seed.playbookId,
    title: seed.title,
    exit,
    disclaimer: seed.disclaimer,
    summary: `[${exit}] ${seed.title}: observed ${observedLinkCount}/${seed.causalChain.length} links (confirming=${roundTo(confirmingRatio, 4)}, diverging=${roundTo(divergingRatio, 4)})`,
    chainTrace: seed.outputs.card.includeChainTrace ? chainTrace : [],
  };

  const paper: PlaybookPaperOutput = {
    mode: 'paper-only',
    liveOrderAllowed: false,
    approvalRequired: seed.outputs.paper.requireHitl,
    status: exit === 'confirming' ? 'pending_approval' : 'not_triggered',
    instrument: seed.outputs.paper.defaultInstrument,
    maxNotionalKrw: seed.outputs.paper.maxNotionalKrw,
    exit,
  };

  const payload = {
    playbookId: seed.playbookId,
    exit,
    confirmingWeight: roundTo(confirmingWeight, 4),
    divergingWeight: roundTo(divergingWeight, 4),
    totalObservedWeight: roundTo(totalObservedWeight, 4),
    observedLinkCount,
    card,
    paper,
  };
  const canonicalHash = createHash('sha256').update(JSON.stringify(payload)).digest('hex');

  return {
    ...payload,
    canonicalHash,
  };
}
