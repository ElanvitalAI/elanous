// kit/goal-contract/sim-edge-lint (was index.ts · moved when GOAL-SCHEMA-CORE-EDGE-PROOF took index.ts) — the goal-contract@1 parser and its mandatory-block lint (GOAL-CONTRACT §3a · CONTRACT-SIM-EDGE-UNIVERSE).
//
// S: A goal proves done with scenes, but the goal forms had no place to require them — the sim device, an edge scene and a
//    universe ⊕ synthetic-event scene were discovered by reviewers round after round (12-07 r5+: #43204 · #43182 · #43675 · #43652).
// C: The lint must judge STRUCTURE only (the contract block's fields, never prose), and a refusal must carry a drafted
//    fix — the author hears what to add, not just "no".
// A: parseGoalContract reads the `## CONTRACT` fence YAML of a goal document (or a raw contract block);
//    lintGoalContract refuses a goal missing the `sim` device block (its draft adds core C0 «device build»), an `edges`
//    scene (≥ 1) or a `universe` scene (≥ 1 · each covering a universe ⊕ a synthetic event), judges a fake-actor (#43788)
//    or stub-only (#43785) scene invalid, and lets a docs-only goal pass on one link/map check scene instead of the three blocks.
// 세 얼굴: 관측 = the finding (rule · block · one-line fix ⊕ drafted YAML) · 판단 근거 = the contract's structured fields
//          (the docs-only branch is mechanical: every changed path under docs/) · 수복과 인계 = the draft the author pastes —
//          a missing sim block drafts core C0 «device build» in the same PR.
import { parse } from 'yaml';

export const GOAL_CONTRACT_SCHEMA = 'goal-contract@1';

export type ProofKind = 'sim' | 'synthetic' | 'test';
export type ProofStatus = 'exists' | 'new';
/** Who a proof scene drives. Only `real` proves the goal — a fake-actor (#43788) or stub-only (#43785) scene never does. */
export type SceneDriver = 'real' | 'fake-actor' | 'stub';
export const INVALID_SCENE_DRIVERS: readonly SceneDriver[] = ['fake-actor', 'stub'];

export interface ContractProof {
  readonly kind?: ProofKind;
  readonly ref: string;
  readonly status?: ProofStatus;
  readonly driver?: SceneDriver;
}

export interface SimDeviceBlock { readonly device: string; readonly status?: ProofStatus }
export interface EdgeScene { readonly id: string; readonly case?: string; readonly expect?: 'fixed' | 'pinned'; readonly proof?: ContractProof }
export interface UniverseScene { readonly id: string; readonly universe?: string; readonly event?: string; readonly proof?: ContractProof }
/** The docs-only exception: one link/map check scene stands in for the sim · edges · universe blocks. */
export interface DocsOnlyBlock { readonly scene: string }

export interface GoalContractV1 {
  readonly schema: string;
  readonly sim?: SimDeviceBlock;
  readonly edges: readonly EdgeScene[];
  readonly universe: readonly UniverseScene[];
  readonly edgesNoneReason?: string;
  readonly docsOnly?: DocsOnlyBlock;
}

// ── parse ───────────────────────────────────────────────────────────────────────────────────────────────────────────────

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const stringOf = (value: unknown): string => typeof value === 'string' ? value.trim() : '';

function proofOf(value: unknown): ContractProof | undefined {
  if (!isRecord(value)) return undefined;
  const ref = stringOf(value.ref);
  if (!ref) return undefined;
  const kind = stringOf(value.kind) as ProofKind;
  const status = stringOf(value.status) as ProofStatus;
  const driver = stringOf(value.driver) as SceneDriver;
  return {
    ref,
    ...(kind === 'sim' || kind === 'synthetic' || kind === 'test' ? { kind } : {}),
    ...(status === 'exists' || status === 'new' ? { status } : {}),
    ...(driver === 'real' || INVALID_SCENE_DRIVERS.includes(driver) ? { driver } : {}),
  };
}

function edgeOf(value: unknown): EdgeScene | undefined {
  if (!isRecord(value)) return undefined;
  const id = stringOf(value.id);
  if (!id) return undefined;
  const expect = stringOf(value.expect);
  return {
    id,
    ...(stringOf(value.case) ? { case: stringOf(value.case) } : {}),
    ...(expect === 'fixed' || expect === 'pinned' ? { expect } : {}),
    ...(value.proof !== undefined ? { proof: proofOf(value.proof) } : {}),
  };
}

function universeOf(value: unknown): UniverseScene | undefined {
  if (!isRecord(value)) return undefined;
  const id = stringOf(value.id);
  if (!id) return undefined;
  return {
    id,
    ...(stringOf(value.universe) ? { universe: stringOf(value.universe) } : {}),
    ...(stringOf(value.event) ? { event: stringOf(value.event) } : {}),
    ...(value.proof !== undefined ? { proof: proofOf(value.proof) } : {}),
  };
}

const rowsOf = (value: unknown): readonly unknown[] => Array.isArray(value) ? value : [];

/** Parse a contract block (YAML). Malformed rows are dropped, never guessed — a null block means "no contract". */
export function parseGoalContractBlock(raw: unknown): GoalContractV1 | null {
  if (!isRecord(raw)) return null;
  const sim = isRecord(raw.sim) ? { device: stringOf(raw.sim.device), ...(stringOf(raw.sim.status) ? { status: stringOf(raw.sim.status) as ProofStatus } : {}) } : undefined;
  const docsOnly = isRecord(raw.docs_only) ? { scene: stringOf(raw.docs_only.scene) } : undefined;
  return {
    schema: stringOf(raw.contract),
    ...(sim && sim.device ? { sim } : {}),
    edges: rowsOf(raw.edges).map(edgeOf).filter((row): row is EdgeScene => row !== undefined),
    universe: rowsOf(raw.universe).map(universeOf).filter((row): row is UniverseScene => row !== undefined),
    ...(stringOf(raw.edges_none_reason) ? { edgesNoneReason: stringOf(raw.edges_none_reason) } : {}),
    ...(docsOnly && docsOnly.scene ? { docsOnly } : {}),
  };
}

/** Parse contract YAML text (`` `contract: ${GOAL_CONTRACT_SCHEMA}` `` and its blocks). Unparsable text = no contract. */
export function parseGoalContract(text: string): GoalContractV1 | null {
  if (text.trim() === '') return null;
  try { return parseGoalContractBlock(parse(text)); } catch { return null; }
}

/** The `## CONTRACT` fence YAML of a goal document — the one place a goal document carries the contract. Null when absent. */
export function extractContractYaml(document: string): string | null {
  const lines = document.split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim() === '## CONTRACT');
  if (start < 0) return null;
  const body: string[] = [];
  let inFence = false;
  for (let index = start + 1; index < lines.length; index += 1) {
    const trimmed = lines[index]!.trim();
    if (trimmed.startsWith('```')) {
      if (inFence) return body.join('\n');
      inFence = true;
      continue;
    }
    if (inFence) body.push(lines[index]!);
    else if (/^#{1,6}\s/u.test(trimmed)) return null;
  }
  return null;
}

// ── lint — mandatory blocks (GOAL-CONTRACT §3a) ────────────────────────────────────────────────────────────────────────

export type GoalContractBlock = 'sim' | 'edges' | 'universe' | 'docs-only';
export type GoalContractRule = 'schema' | 'mandatory-blocks' | 'invalid-scene';

export interface GoalContractFinding {
  readonly rule: GoalContractRule;
  readonly level: 'refuse';
  readonly block?: GoalContractBlock;
  /** For invalid-scene: the proof ref that was judged invalid. */
  readonly scene?: string;
  readonly message: string;
  /** one line: how to fix it */
  readonly fix: string;
  /** Drafted YAML the author can paste — every refusal drafts its fix. */
  readonly draft: string;
}

export const goalContractFindingLine = (f: GoalContractFinding): string =>
  `goal-contract ${f.rule} @${f.block ?? f.scene ?? '?'}: ${f.message} → ${f.fix}`;

/** Docs-only branch (mechanical, GOAL-CONTRACT §3a): every changed path under docs/. */
export function isDocsOnlyGoal(changedPaths: readonly string[]): boolean {
  return changedPaths.length > 0 && changedPaths.every((path) => path === 'docs' || path.startsWith('docs/'));
}

/** The auto-added core row a missing sim device block drafts (GOAL-CONTRACT §3a: 장치 신설 = core C0). */
export const CORE_C0_ID = 'C0';

const SIM_DRAFT = [
  'sim:',
  '  device: <simkit-world>          # a SimKit world id (src/ux-sim/worlds/packs/<world>/)',
  '  status: new',
  'core:',
  `  - id: ${CORE_C0_ID}`,
  "    claim: build the sim device '<simkit-world>' and register it",
].join('\n');

const EDGES_DRAFT = [
  'edges:',
  '  - id: E1',
  '    case: <the rare condition this goal must pin>',
  '    expect: pinned',
  '    proof: { kind: sim, ref: <world>/<EDGE-SCENE>, status: new }',
].join('\n');

const UNIVERSE_DRAFT = [
  'universe:',
  '  - id: U1',
  '    universe: test',
  '    event: <the synthetic event to inject>',
  '    proof: { kind: synthetic, ref: <world>/<UNIVERSE-SCENE>, status: new }',
].join('\n');

const DOCS_ONLY_DRAFT = [
  'docs_only:',
  '  scene: <world>/LINK-MAP-CHECK   # the one link/map check scene standing in for sim · edges · universe',
].join('\n');

function invalidSceneFindings(contract: GoalContractV1): GoalContractFinding[] {
  const findings: GoalContractFinding[] = [];
  for (const row of [...contract.edges, ...contract.universe]) {
    const proof = row.proof;
    if (!proof || !INVALID_SCENE_DRIVERS.includes(proof.driver ?? 'real')) continue;
    findings.push({
      rule: 'invalid-scene',
      level: 'refuse',
      scene: proof.ref,
      message: proof.driver === 'fake-actor'
        ? `scene ${proof.ref} drives a fake actor — it cannot prove the real entrypoint (#43788 pattern)`
        : `scene ${proof.ref} only calls stubs — it cannot prove the real entrypoint (#43785 pattern)`,
      fix: `move ${proof.ref} onto the real entrypoint; mock only external boundaries (network · remote hosts · LLM · clock)`,
      draft: `proof: { kind: sim, ref: <world>/<REAL-SCENE>, status: new, driver: real }`,
    });
  }
  return findings;
}

/**
 * The mandatory-block lint (GOAL-CONTRACT §3a). A goal missing the sim device block, an edges scene or a
 * universe+synthetic-event scene is refused with a drafted fix; a missing sim block drafts core C0 «device build».
 * A docs-only goal passes on one link/map check scene instead of the three blocks.
 */
export function lintGoalContract(contract: GoalContractV1 | null, changedPaths: readonly string[]): readonly GoalContractFinding[] {
  const empty: GoalContractV1 = { schema: '', edges: [], universe: [] };
  const c = contract ?? empty;
  if (c.schema && c.schema !== GOAL_CONTRACT_SCHEMA) {
    return [{
      rule: 'schema',
      level: 'refuse',
      message: `unknown contract schema: ${c.schema}`,
      fix: `declare the block as \`contract: ${GOAL_CONTRACT_SCHEMA}\``,
      draft: `contract: ${GOAL_CONTRACT_SCHEMA}`,
    }];
  }
  const findings = [...invalidSceneFindings(c)];
  if (isDocsOnlyGoal(changedPaths)) {
    if (!c.docsOnly?.scene) {
      findings.push({
        rule: 'mandatory-blocks',
        level: 'refuse',
        block: 'docs-only',
        message: 'a docs-only goal still needs its one link/map check scene',
        fix: 'add the docs_only block naming the link/map check scene',
        draft: DOCS_ONLY_DRAFT,
      });
    }
    return findings;
  }
  if (!c.sim?.device) {
    findings.push({
      rule: 'mandatory-blocks',
      level: 'refuse',
      block: 'sim',
      message: 'missing sim device block',
      fix: 'add the sim block — the draft also adds core C0 (device build) for the missing device',
      draft: SIM_DRAFT,
    });
  }
  if (c.edges.length === 0) {
    findings.push({
      rule: 'mandatory-blocks',
      level: 'refuse',
      block: 'edges',
      message: c.edgesNoneReason
        ? 'edges is empty and edges_none_reason is only valid on a docs-only goal'
        : 'missing edges scene (at least 1)',
      fix: 'add an edge row with its proof scene',
      draft: EDGES_DRAFT,
    });
  } else {
    for (const edge of c.edges) {
      if (!edge.proof?.ref) {
        findings.push({
          rule: 'mandatory-blocks',
          level: 'refuse',
          block: 'edges',
          message: `edge ${edge.id} has no proof scene — an edge is a scene, not a note`,
          fix: `give edge ${edge.id} a proof scene (fixed or pinned)`,
          draft: EDGES_DRAFT,
        });
      }
    }
  }
  if (c.universe.length === 0) {
    findings.push({
      rule: 'mandatory-blocks',
      level: 'refuse',
      block: 'universe',
      message: 'missing universe scene (at least 1 · universe ⊕ synthetic event)',
      fix: 'add a universe row covering a universe and the synthetic event it injects',
      draft: UNIVERSE_DRAFT,
    });
  } else {
    for (const row of c.universe) {
      if (!row.universe || !row.event || !row.proof?.ref) {
        findings.push({
          rule: 'mandatory-blocks',
          level: 'refuse',
          block: 'universe',
          message: `universe scene ${row.id} must cover a universe and a synthetic event with a proof scene`,
          fix: `complete universe row ${row.id}: universe · event · proof`,
          draft: UNIVERSE_DRAFT,
        });
      }
    }
  }
  return findings;
}

/** Goal document → extract → parse → lint. The launch-door path over the `## CONTRACT` fence. */
export function lintGoalDocument(document: string, changedPaths: readonly string[]): readonly GoalContractFinding[] {
  return lintGoalContract(parseGoalContract(extractContractYaml(document) ?? ''), changedPaths);
}
