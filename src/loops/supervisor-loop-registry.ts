import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parse as parseYaml } from 'yaml';

export type SupervisorDecisionTier = 'D1' | 'D2' | 'D3';

export interface SupervisorLoopPolicy {
  readonly scope: string;
  readonly d1: readonly string[];
  readonly d2: readonly string[];
  readonly d3: readonly string[];
  readonly proposal: string;
  readonly verificationFailure: string;
}

export interface SupervisorLoopManifest {
  readonly apiVersion: 'elanous.dev/loop/v1';
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly title: string;
  readonly role: string;
  readonly supervises: readonly string[];
  readonly trigger: {
    readonly cron?: string;
    readonly events: readonly string[];
  };
  readonly authority: readonly string[];
  readonly policy: SupervisorLoopPolicy;
  readonly knowledgePacks: readonly string[];
  readonly supervisionGraph: string;
}

export interface SupervisorLoopTickInput {
  readonly ref: string;
  readonly event: string;
  readonly action: string;
  readonly root?: string;
  readonly now?: string;
}

export interface SupervisorLoopTickResult {
  readonly ref: string;
  readonly event: string;
  readonly action: string;
  readonly matchedTrigger: boolean;
  readonly decisionTier: SupervisorDecisionTier | 'refused';
  readonly outcome: 'auto-execute' | 'escalate-coordinator' | 'escalate-human' | 'ignored' | 'refused';
  readonly knowledgePacks: readonly string[];
  readonly supervisionGraph: string;
  readonly at: string;
}

const LOOP_ID_PATTERN = /^loop:([a-z][a-z0-9-]*)@[1-9]\d*$/;

function isInsideRoot(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function resolveReferencedFile(repoRoot: string, yamlDir: string, refPath: unknown, label: string): string {
  if (typeof refPath !== 'string' || !refPath.trim() || isAbsolute(refPath)) {
    throw new Error(`${label} must be a non-empty relative path`);
  }
  const candidate = resolve(yamlDir, refPath);
  if (!isInsideRoot(repoRoot, candidate) || !existsSync(candidate)) {
    throw new Error(`${label} missing or escaped repo root: ${refPath}`);
  }
  const actual = realpathSync(candidate);
  if (!isInsideRoot(repoRoot, actual) || !statSync(actual).isFile()) {
    throw new Error(`${label} must resolve to a file inside repo root: ${refPath}`);
  }
  return relative(repoRoot, actual);
}

function stringList(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || !item.trim())) {
    throw new Error(`${label} must be a list of non-empty strings`);
  }
  return value.map((item) => item.trim());
}

/** Parse and validate one `graphs/loops/*.loop.yaml` (or `rla/loop.yaml`) manifest. */
export function parseSupervisorLoopYaml(filePath: string, repoRoot: string): SupervisorLoopManifest {
  const physicalRoot = realpathSync(resolve(repoRoot));
  const physicalFile = realpathSync(resolve(filePath));
  if (!isInsideRoot(physicalRoot, physicalFile)) {
    throw new Error(`supervisor loop YAML escaped repo root: ${filePath}`);
  }
  const raw = parseYaml(readFileSync(physicalFile, 'utf8'));
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`supervisor loop YAML must be an object: ${filePath}`);
  }
  const doc = raw as Record<string, unknown>;
  if (doc.apiVersion !== 'elanous.dev/loop/v1') {
    throw new Error(`unsupported apiVersion in ${filePath}: ${String(doc.apiVersion)}`);
  }
  const id = typeof doc.id === 'string' ? doc.id.trim() : '';
  const idMatch = LOOP_ID_PATTERN.exec(id);
  if (!idMatch) throw new Error(`invalid supervisor loop id in ${filePath}: ${id}`);
  const name = idMatch[1]!;

  const card = doc.card as Record<string, unknown> | undefined;
  if (!card || typeof card !== 'object' || typeof card.title !== 'string' || !card.title.trim() || typeof card.role !== 'string') {
    throw new Error(`invalid card block in ${filePath}`);
  }
  const supervises = stringList(card.supervises, 'card.supervises');
  if (supervises.length === 0) throw new Error(`card.supervises must be non-empty in ${filePath}`);

  const triggerRaw = (doc.trigger ?? doc.triggers) as Record<string, unknown> | undefined;
  if (!triggerRaw || typeof triggerRaw !== 'object') {
    throw new Error(`trigger block required in ${filePath}`);
  }
  const events = stringList(triggerRaw.events, 'trigger.events');
  if (events.length === 0) throw new Error(`trigger.events must be non-empty in ${filePath}`);
  const cron = typeof triggerRaw.cron === 'string' && triggerRaw.cron.trim() ? triggerRaw.cron.trim() : undefined;

  const authority = stringList(doc.authority, 'authority');
  if (authority.length === 0) throw new Error(`authority must be non-empty in ${filePath}`);

  const policyRaw = doc.policy as Record<string, unknown> | undefined;
  if (!policyRaw || typeof policyRaw !== 'object' || typeof policyRaw.scope !== 'string') {
    throw new Error(`policy block required in ${filePath}`);
  }
  const d1 = policyRaw.d1 !== undefined ? stringList(policyRaw.d1, 'policy.d1') : authority.filter((a) => a !== 'hitl');
  const d2 = policyRaw.d2 !== undefined ? stringList(policyRaw.d2, 'policy.d2') : [];
  const d3 = policyRaw.d3 !== undefined ? stringList(policyRaw.d3, 'policy.d3') : authority.filter((a) => a === 'hitl');

  const yamlDir = dirname(physicalFile);
  const rawPacks = stringList(doc.knowledgePacks, 'knowledgePacks');
  if (rawPacks.length === 0) throw new Error(`knowledgePacks must be non-empty in ${filePath}`);
  const knowledgePacks = rawPacks.map((pack) => resolveReferencedFile(physicalRoot, yamlDir, pack, 'knowledgePacks'));

  const graphRef = doc.supervisionGraph ?? doc.graph;
  const supervisionGraph = resolveReferencedFile(physicalRoot, yamlDir, graphRef, 'supervisionGraph');

  return {
    apiVersion: 'elanous.dev/loop/v1',
    id,
    name,
    path: relative(physicalRoot, physicalFile),
    title: card.title.trim(),
    role: card.role,
    supervises,
    trigger: { ...(cron ? { cron } : {}), events },
    authority,
    policy: {
      scope: policyRaw.scope,
      d1,
      d2,
      d3,
      proposal: typeof policyRaw.proposal === 'string' ? policyRaw.proposal : 'validate-before-apply',
      verificationFailure: typeof policyRaw.verificationFailure === 'string' ? policyRaw.verificationFailure : 'rollback',
    },
    knowledgePacks,
    supervisionGraph,
  };
}

/** Discover and validate all supervisor loop YAMLs under `graphs/loops/*.loop.yaml` (plus `graphs/release/rla/loop.yaml`). */
export function loadSupervisorLoopYamls(repoRoot = process.cwd()): SupervisorLoopManifest[] {
  const root = resolve(repoRoot);
  const files: string[] = [];
  const loopsDir = join(root, 'graphs', 'loops');
  if (existsSync(loopsDir)) {
    for (const entry of readdirSync(loopsDir).sort()) {
      if (entry.endsWith('.loop.yaml')) files.push(join(loopsDir, entry));
    }
  }
  const rlaLoop = join(root, 'graphs', 'release', 'rla', 'loop.yaml');
  if (existsSync(rlaLoop)) files.push(rlaLoop);

  const manifests = files.map((file) => parseSupervisorLoopYaml(file, root));
  const ids = new Set<string>();
  for (const manifest of manifests) {
    if (ids.has(manifest.id)) throw new Error(`duplicate supervisor loop id: ${manifest.id}`);
    ids.add(manifest.id);
  }
  return manifests;
}

/** Look up a materialized supervisor loop manifest by full ref (`loop:run-supervisor@1`) or short name (`run-supervisor`). */
export function findSupervisorLoopByRef(ref: string, repoRoot = process.cwd()): SupervisorLoopManifest | null {
  const normalized = ref.trim();
  if (!normalized) return null;
  const all = loadSupervisorLoopYamls(repoRoot);
  return all.find((item) => item.id === normalized || item.name === normalized) ?? null;
}

/** Execute one deterministic simulated supervision tick against a materialized supervisor loop YAML. */
export function simulateSupervisorLoopTick(input: SupervisorLoopTickInput): SupervisorLoopTickResult {
  const manifest = findSupervisorLoopByRef(input.ref, input.root);
  if (!manifest) throw new Error(`unknown supervisor loop ref: ${input.ref}`);
  const at = input.now ?? new Date().toISOString();
  const matchedTrigger = manifest.trigger.events.includes(input.event);
  if (!matchedTrigger) {
    return {
      ref: manifest.id,
      event: input.event,
      action: input.action,
      matchedTrigger: false,
      decisionTier: 'refused',
      outcome: 'ignored',
      knowledgePacks: manifest.knowledgePacks,
      supervisionGraph: manifest.supervisionGraph,
      at,
    };
  }
  if (!manifest.authority.includes(input.action)) {
    return {
      ref: manifest.id,
      event: input.event,
      action: input.action,
      matchedTrigger: true,
      decisionTier: 'refused',
      outcome: 'refused',
      knowledgePacks: manifest.knowledgePacks,
      supervisionGraph: manifest.supervisionGraph,
      at,
    };
  }
  if (manifest.policy.d3.includes(input.action)) {
    return {
      ref: manifest.id,
      event: input.event,
      action: input.action,
      matchedTrigger: true,
      decisionTier: 'D3',
      outcome: 'escalate-human',
      knowledgePacks: manifest.knowledgePacks,
      supervisionGraph: manifest.supervisionGraph,
      at,
    };
  }
  if (manifest.policy.d2.includes(input.action)) {
    return {
      ref: manifest.id,
      event: input.event,
      action: input.action,
      matchedTrigger: true,
      decisionTier: 'D2',
      outcome: 'escalate-coordinator',
      knowledgePacks: manifest.knowledgePacks,
      supervisionGraph: manifest.supervisionGraph,
      at,
    };
  }
  if (manifest.policy.d1.includes(input.action)) {
    return {
      ref: manifest.id,
      event: input.event,
      action: input.action,
      matchedTrigger: true,
      decisionTier: 'D1',
      outcome: 'auto-execute',
      knowledgePacks: manifest.knowledgePacks,
      supervisionGraph: manifest.supervisionGraph,
      at,
    };
  }
  return {
    ref: manifest.id,
    event: input.event,
    action: input.action,
    matchedTrigger: true,
    decisionTier: 'refused',
    outcome: 'refused',
    knowledgePacks: manifest.knowledgePacks,
    supervisionGraph: manifest.supervisionGraph,
    at,
  };
}
