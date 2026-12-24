// GRAPH-VOCAB-DYNAMIC-REGISTER — dynamic registration, contract/test verification, and version-pinned snapshot
// for graph-v2 vocabulary (capabilities · verbs · outcomes). Unregistered vocabulary always fails honestly.
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { debug } from '../debug/log.js';
import { loadPluginManifestFromDir, parseNodeDeclaration, type NodeDeclaration } from '../plugins/core/manifest.js';
import { HARNESS_CORE_KINDS } from '../graph-kinds/registry.js';

export const BUILTIN_VERBS: ReadonlySet<string> = new Set([
  'research', 'watch', 'decide', 'make', 'execute', 'remember', 'verify',
]);

export const BUILTIN_CAPABILITIES: ReadonlySet<string> = new Set([
  'store', 'extract', 'stt', 'ocr', 'market-data', 'notify', 'app-publish', 'cloud-resource', 'llm-judge',
  'hand-mission', 'hand-handoff', 'computer-use',
]);

export const BUILTIN_OUTCOMES: ReadonlySet<string> = new Set([
  'done', 'ok', 'failed', 'fail', 'rework', 'retry', 'usage_limit', 'needs-human', 'approved', 'rejected', 'skip',
]);

export type GraphVocabKind = 'capability' | 'verb' | 'outcome';

export interface GraphVocabProposer {
  readonly role: 'supervisor' | 'user';
  readonly id: string;
}

export interface GraphVocabContract {
  readonly inputs: readonly string[];
  readonly postconditions: readonly string[];
  readonly contractId?: string;
  readonly outputs?: readonly string[];
  readonly tools?: 'read-only' | 'mutating';
  readonly description?: string;
}

export interface GraphVocabTestCase {
  readonly name: string;
  readonly input: Readonly<Record<string, unknown>>;
  readonly output: Readonly<Record<string, unknown>>;
  readonly passed?: boolean;
}

export interface GraphVocabProposal {
  readonly kind: GraphVocabKind;
  readonly name: string;
  readonly version: string;
  readonly proposedBy: GraphVocabProposer;
  readonly contract: GraphVocabContract;
  readonly tests: readonly GraphVocabTestCase[];
  readonly at?: string;
}

export interface GraphVocabTestSummary {
  readonly total: number;
  readonly passed: number;
  readonly failed: readonly string[];
}

export interface RegisteredGraphVocabEntry {
  readonly kind: GraphVocabKind;
  readonly name: string;
  readonly version: string;
  readonly proposedBy: GraphVocabProposer;
  readonly contract: GraphVocabContract;
  readonly testSummary: GraphVocabTestSummary;
  readonly registeredAt: string;
}

export interface PinnedGraphVocabSnapshot {
  readonly version: string;
  readonly digest: string;
  readonly capabilities: Readonly<Record<string, RegisteredGraphVocabEntry>>;
  readonly verbs: Readonly<Record<string, RegisteredGraphVocabEntry>>;
  readonly outcomes: Readonly<Record<string, RegisteredGraphVocabEntry>>;
}

export interface GraphVocabLedgerRow {
  readonly event: 'registered' | 'rejected' | 'write-failed' | 'unregistered-read';
  readonly at: string;
  readonly version: string;
  readonly kind: GraphVocabKind;
  readonly name: string;
  readonly proposedBy?: GraphVocabProposer;
  readonly contract?: GraphVocabContract;
  readonly testSummary?: GraphVocabTestSummary;
  readonly digest?: string;
  readonly source?: string;
  readonly reason: string;
}

export interface GraphVocabPolicy {
  readonly contract: {
    readonly maxBytes: number;
    readonly maxInputs: number;
    readonly maxPostconditions: number;
  };
}

export interface GraphVocabRegistrationResult {
  readonly ok: boolean;
  readonly status: 'registered' | 'rejected' | 'write-failed';
  readonly entry?: RegisteredGraphVocabEntry;
  readonly snapshot?: PinnedGraphVocabSnapshot;
  readonly testSummary?: GraphVocabTestSummary;
  readonly reason: string;
}

export interface GraphVocabRegistryDeps {
  readonly policyPath?: string;
  readonly writeFile?: (filePath: string, content: string) => void;
  readonly appendFile?: (filePath: string, content: string) => void;
  readonly now?: () => Date;
}

const NODE_DECLARATION_POLICY_PATH = resolve(import.meta.dir, '../../graphs/policies/node-declarations.yaml');
const DEFAULT_POLICY_PATH = resolve(import.meta.dir, '../../graphs/policies/graph-vocab-register.yaml');
const VOCAB_NAME = /^[a-z][a-z0-9-]{0,63}$/u;
const VERSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;
const CONTRACT_ID = /^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*@[1-9]\d*$/u;
const FIELD_ID = /^[A-Za-z_][A-Za-z0-9._-]{0,63}$/u;
const POSTCOND_EXPR = /^\s*([A-Za-z_][A-Za-z0-9_-]*(?:\.[A-Za-z_][A-Za-z0-9_-]*)*)(?:\s*(>=|<=|==|!=|>|<)\s*(-?\d+(?:\.\d+)?|true|false|[A-Za-z0-9_.-]+))?\s*$/u;

export function loadGraphVocabPolicy(policyPath: string = DEFAULT_POLICY_PATH): GraphVocabPolicy {
  const raw = parseYaml(readFileSync(policyPath, 'utf8')) as {
    contract?: { max_bytes?: unknown; max_inputs?: unknown; max_postconditions?: unknown };
  };
  const maxBytes = raw?.contract?.max_bytes;
  const maxInputs = raw?.contract?.max_inputs;
  const maxPostconditions = raw?.contract?.max_postconditions;
  if (
    typeof maxBytes !== 'number' || !Number.isSafeInteger(maxBytes) || maxBytes < 1
    || typeof maxInputs !== 'number' || !Number.isSafeInteger(maxInputs) || maxInputs < 1
    || typeof maxPostconditions !== 'number' || !Number.isSafeInteger(maxPostconditions) || maxPostconditions < 1
  ) {
    throw new Error(`invalid graph-vocab-register policy: ${policyPath}`);
  }
  return { contract: { maxBytes, maxInputs, maxPostconditions } };
}

function readDotted(root: Readonly<Record<string, unknown>>, dotted: string): { found: boolean; value?: unknown } {
  let cur: unknown = root;
  for (const part of dotted.split('.')) {
    if (!cur || typeof cur !== 'object' || !Object.hasOwn(cur, part)) return { found: false };
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur === undefined ? { found: false } : { found: true, value: cur };
}

function evalPostcondition(expr: string, output: Readonly<Record<string, unknown>>): boolean {
  const match = POSTCOND_EXPR.exec(expr);
  if (!match) return false;
  const path = match[1]!;
  const op = match[2];
  const rawExpected = match[3];
  const read = readDotted(output, path);
  if (!read.found) return false;
  if (!op) return read.value !== false && read.value !== null && read.value !== '';
  const expected = rawExpected === 'true' ? true
    : rawExpected === 'false' ? false
      : Number.isFinite(Number(rawExpected)) ? Number(rawExpected) : rawExpected;
  const actual = read.value;
  if (typeof expected === 'number' && typeof actual === 'number' && Number.isFinite(actual)) {
    if (op === '>=') return actual >= expected;
    if (op === '>') return actual > expected;
    if (op === '<=') return actual <= expected;
    if (op === '<') return actual < expected;
    if (op === '==') return actual === expected;
    if (op === '!=') return actual !== expected;
    return false;
  }
  if (op === '==') return actual === expected;
  if (op === '!=') return actual !== expected;
  return false;
}

function canonicalSortObject<T>(map: Readonly<Record<string, T>>): Record<string, T> {
  const out: Record<string, T> = {};
  for (const key of Object.keys(map).sort()) out[key] = map[key]!;
  return out;
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
  }
  return value;
}

export function computePinnedVocabDigest(parts: {
  readonly version: string;
  readonly capabilities: Readonly<Record<string, RegisteredGraphVocabEntry>>;
  readonly verbs: Readonly<Record<string, RegisteredGraphVocabEntry>>;
  readonly outcomes: Readonly<Record<string, RegisteredGraphVocabEntry>>;
}): string {
  const canonical = JSON.stringify({
    version: parts.version,
    capabilities: canonicalSortObject(parts.capabilities),
    verbs: canonicalSortObject(parts.verbs),
    outcomes: canonicalSortObject(parts.outcomes),
  });
  return createHash('sha256').update(canonical).digest('hex');
}

export function verifyPinnedVocabSnapshot(snapshot: PinnedGraphVocabSnapshot): boolean {
  if (!snapshot || typeof snapshot !== 'object' || typeof snapshot.version !== 'string' || typeof snapshot.digest !== 'string') {
    return false;
  }
  const expected = computePinnedVocabDigest({
    version: snapshot.version,
    capabilities: snapshot.capabilities ?? {},
    verbs: snapshot.verbs ?? {},
    outcomes: snapshot.outcomes ?? {},
  });
  return snapshot.digest === expected;
}

export function verifyGraphVocabProposal(
  proposal: GraphVocabProposal,
  policy: GraphVocabPolicy = loadGraphVocabPolicy(),
): { readonly ok: boolean; readonly reason: string; readonly testSummary: GraphVocabTestSummary } {
  const emptySummary: GraphVocabTestSummary = { total: Array.isArray(proposal.tests) ? proposal.tests.length : 0, passed: 0, failed: [] };

  if (!['capability', 'verb', 'outcome'].includes(proposal.kind)) {
    return { ok: false, reason: `invalid-kind: ${String(proposal.kind)}`, testSummary: emptySummary };
  }
  const name = typeof proposal.name === 'string' ? proposal.name.trim() : '';
  if (!name || !VOCAB_NAME.test(name)) {
    return { ok: false, reason: `invalid-name: ${JSON.stringify(proposal.name)}`, testSummary: emptySummary };
  }
  if (proposal.kind !== 'outcome' && (HARNESS_CORE_KINDS as readonly string[]).includes(name)) {
    return { ok: false, reason: `reserved-harness-kind: ${name}`, testSummary: emptySummary };
  }
  if (!proposal.version || !VERSION_ID.test(proposal.version)) {
    return { ok: false, reason: `invalid-version: ${String(proposal.version)}`, testSummary: emptySummary };
  }
  if (!proposal.proposedBy || !['supervisor', 'user'].includes(proposal.proposedBy.role) || !proposal.proposedBy.id?.trim()) {
    return { ok: false, reason: 'invalid-proposer: role must be supervisor|user with non-empty id', testSummary: emptySummary };
  }
  const contract = proposal.contract;
  if (!contract || typeof contract !== 'object' || Array.isArray(contract)) {
    return { ok: false, reason: 'invalid-contract: contract must be an object', testSummary: emptySummary };
  }
  const contractBytes = Buffer.byteLength(JSON.stringify(contract), 'utf8');
  if (contractBytes > policy.contract.maxBytes) {
    return {
      ok: false,
      reason: `contract-too-large: ${contractBytes} bytes exceeds ${policy.contract.maxBytes}`,
      testSummary: emptySummary,
    };
  }
  if (!Array.isArray(contract.inputs) || contract.inputs.length === 0 || contract.inputs.length > policy.contract.maxInputs
    || contract.inputs.some(item => typeof item !== 'string' || !FIELD_ID.test(item))) {
    return { ok: false, reason: 'invalid-contract-inputs: non-empty valid field names required', testSummary: emptySummary };
  }
  if (!Array.isArray(contract.postconditions) || contract.postconditions.length === 0 || contract.postconditions.length > policy.contract.maxPostconditions
    || contract.postconditions.some(item => typeof item !== 'string' || !POSTCOND_EXPR.test(item))) {
    return { ok: false, reason: 'invalid-contract-postconditions: non-empty valid postcondition expressions required', testSummary: emptySummary };
  }
  if (contract.contractId !== undefined && !CONTRACT_ID.test(contract.contractId)) {
    return { ok: false, reason: `invalid-contract-id: ${contract.contractId}`, testSummary: emptySummary };
  }
  if (!Array.isArray(proposal.tests) || proposal.tests.length === 0) {
    return { ok: false, reason: 'tests-required: at least one verification test case is required', testSummary: emptySummary };
  }

  const failed: string[] = [];
  let passed = 0;
  for (const tc of proposal.tests) {
    const tcName = tc?.name?.trim() || '<unnamed>';
    if (!tc || typeof tc.input !== 'object' || tc.input === null || typeof tc.output !== 'object' || tc.output === null) {
      failed.push(`${tcName}: malformed test case`);
      continue;
    }
    if (tc.passed === false) {
      failed.push(`${tcName}: explicit test failure`);
      continue;
    }
    const missingInput = contract.inputs.find(key => !Object.hasOwn(tc.input, key) || tc.input[key] === undefined);
    if (missingInput) {
      failed.push(`${tcName}: missing input "${missingInput}"`);
      continue;
    }
    const unmetPost = contract.postconditions.find(expr => !evalPostcondition(expr, tc.output));
    if (unmetPost) {
      failed.push(`${tcName}: postcondition failed "${unmetPost}"`);
      continue;
    }
    passed += 1;
  }

  const testSummary: GraphVocabTestSummary = { total: proposal.tests.length, passed, failed };
  if (failed.length > 0) {
    return { ok: false, reason: `verification-failed: ${failed.join('; ')}`, testSummary };
  }
  return { ok: true, reason: `verified ${passed}/${proposal.tests.length} tests`, testSummary };
}

export class GraphVocabRegistry {
  private readonly root: string;
  private readonly policy: GraphVocabPolicy;
  private readonly writeFileFn: (filePath: string, content: string) => void;
  private readonly appendFileFn: (filePath: string, content: string) => void;
  private readonly nowFn: () => Date;
  private readonly byVersion = new Map<string, {
    capabilities: Record<string, RegisteredGraphVocabEntry>;
    verbs: Record<string, RegisteredGraphVocabEntry>;
    outcomes: Record<string, RegisteredGraphVocabEntry>;
  }>();

  constructor(root: string, deps: GraphVocabRegistryDeps = {}) {
    if (!root) throw new Error('vocab registry root is required');
    this.root = root;
    this.policy = loadGraphVocabPolicy(deps.policyPath);
    this.writeFileFn = deps.writeFile ?? ((filePath, content) => {
      mkdirSync(dirname(filePath), { recursive: true });
      writeFileSync(filePath, content, 'utf8');
    });
    this.appendFileFn = deps.appendFile ?? ((filePath, content) => {
      mkdirSync(dirname(filePath), { recursive: true });
      appendFileSync(filePath, content, 'utf8');
    });
    this.nowFn = deps.now ?? (() => new Date());
  }

  ledgerPath(): string {
    return join(this.root, 'vocab-ledger.jsonl');
  }

  pinPath(version: string): string {
    return join(this.root, `vocab-pin-${version}.json`);
  }

  private bucketFor(version: string) {
    let bucket = this.byVersion.get(version);
    if (!bucket) {
      bucket = { capabilities: {}, verbs: {}, outcomes: {} };
      this.byVersion.set(version, bucket);
    }
    return bucket;
  }

  private appendLedgerRow(row: GraphVocabLedgerRow): void {
    this.appendFileFn(this.ledgerPath(), `${JSON.stringify(row)}\n`);
  }

  private tryAppendDiagnostic(row: GraphVocabLedgerRow): void {
    try { this.appendLedgerRow(row); } catch { /* write-failure path never masks failure as success */ }
  }

  /** Build a deep-frozen, SHA-256-digested snapshot for one pinned version. */
  pinSnapshot(version: string): PinnedGraphVocabSnapshot {
    const b = this.bucketFor(version);
    const capabilities = canonicalSortObject(structuredClone(b.capabilities));
    const verbs = canonicalSortObject(structuredClone(b.verbs));
    const outcomes = canonicalSortObject(structuredClone(b.outcomes));
    const digest = computePinnedVocabDigest({ version, capabilities, verbs, outcomes });
    return deepFreeze({ version, digest, capabilities, verbs, outcomes });
  }

  /** Read and digest-verify a persisted version pin from disk. */
  readPinnedSnapshot(version: string): PinnedGraphVocabSnapshot {
    const file = this.pinPath(version);
    if (!existsSync(file)) throw new Error(`vocab pin not found for version ${version}`);
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as PinnedGraphVocabSnapshot;
    if (!verifyPinnedVocabSnapshot(parsed) || parsed.version !== version) {
      throw new Error(`vocab pin digest verification failed for version ${version}`);
    }
    return deepFreeze(parsed);
  }

  readLedger(): GraphVocabLedgerRow[] {
    const file = this.ledgerPath();
    if (!existsSync(file)) return [];
    return readFileSync(file, 'utf8')
      .split('\n')
      .map(line => line.trim())
      .filter(Boolean)
      .map(line => JSON.parse(line) as GraphVocabLedgerRow);
  }

  recordUnregisteredRead(input: {
    readonly version: string;
    readonly kind: GraphVocabKind;
    readonly name: string;
    readonly source: string;
    readonly reason: string;
  }): void {
    this.tryAppendDiagnostic({
      event: 'unregistered-read',
      at: this.nowFn().toISOString(),
      version: input.version,
      kind: input.kind,
      name: input.name,
      source: input.source,
      reason: input.reason,
    });
  }

  /**
   * Propose a dynamic vocabulary entry (capability · verb · outcome), verify contract & tests,
   * and atomically pin it to the requested version. Fail-closed on validation, test, or write failure.
   */
  proposeAndRegister(proposal: GraphVocabProposal): GraphVocabRegistrationResult {
    const at = proposal.at ?? this.nowFn().toISOString();
    const check = verifyGraphVocabProposal(proposal, this.policy);
    const safeName = typeof proposal.name === 'string' ? proposal.name.trim() : '';
    const safeVersion = typeof proposal.version === 'string' ? proposal.version : '';

    if (!check.ok) {
      this.tryAppendDiagnostic({
        event: 'rejected',
        at,
        version: safeVersion,
        kind: proposal.kind,
        name: safeName,
        proposedBy: proposal.proposedBy,
        testSummary: check.testSummary,
        reason: check.reason,
      });
      return { ok: false, status: 'rejected', testSummary: check.testSummary, reason: check.reason };
    }

    const bucket = this.bucketFor(proposal.version);
    const mapKey = proposal.kind === 'capability' ? 'capabilities' : proposal.kind === 'verb' ? 'verbs' : 'outcomes';
    if (Object.hasOwn(bucket[mapKey], safeName)) {
      const reason = `already-registered in version ${proposal.version}: ${proposal.kind}/${safeName}`;
      this.tryAppendDiagnostic({
        event: 'rejected',
        at,
        version: proposal.version,
        kind: proposal.kind,
        name: safeName,
        proposedBy: proposal.proposedBy,
        testSummary: check.testSummary,
        reason,
      });
      return { ok: false, status: 'rejected', testSummary: check.testSummary, reason };
    }

    const entry: RegisteredGraphVocabEntry = deepFreeze({
      kind: proposal.kind,
      name: safeName,
      version: proposal.version,
      proposedBy: { role: proposal.proposedBy.role, id: proposal.proposedBy.id.trim() },
      contract: structuredClone(proposal.contract),
      testSummary: check.testSummary,
      registeredAt: at,
    });

    // Stage into next snapshot without mutating live bucket until both pin and ledger writes succeed
    const nextCapabilities = { ...bucket.capabilities, ...(proposal.kind === 'capability' ? { [safeName]: entry } : {}) };
    const nextVerbs = { ...bucket.verbs, ...(proposal.kind === 'verb' ? { [safeName]: entry } : {}) };
    const nextOutcomes = { ...bucket.outcomes, ...(proposal.kind === 'outcome' ? { [safeName]: entry } : {}) };
    const nextSnapshot: PinnedGraphVocabSnapshot = deepFreeze({
      version: proposal.version,
      digest: computePinnedVocabDigest({
        version: proposal.version,
        capabilities: nextCapabilities,
        verbs: nextVerbs,
        outcomes: nextOutcomes,
      }),
      capabilities: canonicalSortObject(nextCapabilities),
      verbs: canonicalSortObject(nextVerbs),
      outcomes: canonicalSortObject(nextOutcomes),
    });

    const pinFile = this.pinPath(proposal.version);
    const priorPinContent = existsSync(pinFile) ? readFileSync(pinFile, 'utf8') : null;
    try {
      this.writeFileFn(pinFile, `${JSON.stringify(nextSnapshot, null, 2)}\n`);
      this.appendLedgerRow({
        event: 'registered',
        at,
        version: proposal.version,
        kind: proposal.kind,
        name: safeName,
        proposedBy: entry.proposedBy,
        contract: entry.contract,
        testSummary: check.testSummary,
        digest: nextSnapshot.digest,
        reason: check.reason,
      });
    } catch (error) {
      // Roll back pin file if ledger append failed after pin write
      if (priorPinContent !== null) {
        try { writeFileSync(pinFile, priorPinContent, 'utf8'); } catch { /* best-effort rollback */ }
      } else {
        try { rmSync(pinFile, { force: true }); } catch { /* best-effort rollback */ }
      }
      const message = error instanceof Error ? error.message : String(error);
      this.tryAppendDiagnostic({
        event: 'write-failed',
        at,
        version: proposal.version,
        kind: proposal.kind,
        name: safeName,
        proposedBy: entry.proposedBy,
        reason: `registration write failed: ${message}`,
      });
      return { ok: false, status: 'write-failed', reason: `registration write failed: ${message}` };
    }

    bucket[mapKey][safeName] = entry;
    return { ok: true, status: 'registered', entry, snapshot: nextSnapshot, testSummary: check.testSummary, reason: check.reason };
  }
}

export function lookupPinnedVocab(
  snapshot: PinnedGraphVocabSnapshot | undefined,
  kind: GraphVocabKind,
  name: string,
  registry?: Pick<GraphVocabRegistry, 'recordUnregisteredRead'>,
  source = 'lookup',
): { readonly found: boolean; readonly builtin?: boolean; readonly entry?: RegisteredGraphVocabEntry; readonly error?: string } {
  if (snapshot && !verifyPinnedVocabSnapshot(snapshot)) {
    return { found: false, error: `판 고정 어휘 digest 불일치 (${snapshot.version})` };
  }
  const builtinSet = kind === 'capability' ? BUILTIN_CAPABILITIES : kind === 'verb' ? BUILTIN_VERBS : BUILTIN_OUTCOMES;
  if (builtinSet.has(name)) return { found: true, builtin: true };
  const mapKey = kind === 'capability' ? 'capabilities' : kind === 'verb' ? 'verbs' : 'outcomes';
  const entry = snapshot?.[mapKey]?.[name];
  if (entry) return { found: true, builtin: false, entry };
  const error = `미등록 ${kind} 어휘: ${name}`;
  registry?.recordUnregisteredRead({
    version: snapshot?.version ?? 'unpinned',
    kind,
    name,
    source,
    reason: error,
  });
  return { found: false, error };
}

export interface WeavePaletteEntry {
  readonly declaration: NodeDeclaration;
  readonly plugin: string | null;
}

/** Project the current declarations at read time so install and removal need no daemon restart. */
export function listWeavePaletteEntries(
  plugins: readonly { name: string; version: string; path: string }[],
  localSkillRoot?: string,
): WeavePaletteEntry[] {
  const policy = parseYaml(readFileSync(NODE_DECLARATION_POLICY_PATH, 'utf8')) as {
    skill_dir: string;
    skill_marker: string;
    sidecar: string;
  };
  const entries = new Map<string, WeavePaletteEntry>();
  const add = (declaration: NodeDeclaration, plugin: string | null) => {
    const key = JSON.stringify([declaration.id, plugin]);
    if (entries.has(key)) {
      debug.log('graph.kinds', 'node-declaration-duplicate', { plugin });
      return;
    }
    entries.set(key, { declaration, plugin });
  };
  const readSkills = (root: string, plugin: string | null, nested: boolean) => {
    if (!existsSync(root)) return;
    for (const entry of readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory() || /^[._]/.test(entry.name)) continue;
      const dir = join(root, entry.name);
      if (!existsSync(join(dir, policy.skill_marker))) {
        if (nested) readSkills(dir, plugin, false);
        continue;
      }
      const sidecar = join(dir, policy.sidecar);
      if (!existsSync(sidecar)) continue;
      try {
        add(parseNodeDeclaration(parseYaml(readFileSync(sidecar, 'utf8')), 'skill node declaration'), plugin);
      } catch {
        // YAML errors may echo source bytes. Keep the diagnostic free of declaration contents.
        debug.log('graph.kinds', 'node-declaration-rejected', { plugin });
      }
    }
  };
  for (const plugin of plugins) {
    try {
      const manifest = loadPluginManifestFromDir(plugin.path, {
        id: plugin.name, version: plugin.version, allowClaudeManifest: true,
      }).manifest;
      for (const declaration of manifest.contributes.nodeDeclarations ?? []) add(declaration, plugin.name);
      readSkills(join(plugin.path, policy.skill_dir), plugin.name, false);
    } catch {
      debug.log('graph.kinds', 'node-declaration-read-failed', { plugin: plugin.name });
    }
  }
  if (localSkillRoot) {
    try { readSkills(localSkillRoot, null, true); }
    catch { debug.log('graph.kinds', 'node-declaration-read-failed', { plugin: null }); }
  }
  return [...entries.values()].sort((a, b) => a.declaration.id.localeCompare(b.declaration.id));
}
