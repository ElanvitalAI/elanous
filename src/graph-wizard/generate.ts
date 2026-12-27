import { isRecord } from '../primitives/guards.js';
/**
 * GRAPH-WIZARD — 말 한 줄(또는 대화 한 턴)에서 그래프 YAML 을 짓는다.
 *
 * 목표: «플러그인 마법사처럼 그래프도 말로 말하면 컨셉으로 생겨나게 · 채팅으로 쭉 치면 노드와 간선이 쭉 만들어진다».
 *
 * 흐름: ① 가장 가까운 기존 템플릿(graphs/**)을 고른다(키워드 점수 — LLM 이 목록에서 다시 고를 수 있다)
 *       ② LLM 이 «알려진 노드 종류·스키마»만으로 YAML 을 쓴다(편집이면 currentYaml 을 고쳐 «전체»를 돌려준다)
 *       ③ API 와 «같은» 검증기(validateGraphYaml)로 재고, 실패면 문제를 되먹여 최대 3회.
 * ⛔ 저장하지 않는다 — 저장은 편집기의 기존 POST /v1/graphs 몫이다.
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { isWeave, oldFormText } from '../graph-v2/graph-document.js';
import { debug } from '../debug/log.js';
import { listNodeKinds, type GraphKind } from '../graph-kinds/registry.js';
import { nodeKindBrief } from '../graph-kinds/catalog.js';
import { validateGraphYaml } from '../nexus/api/graph-kinds.js';
import { defaultGraphsDir } from '../self-implement/graph-templates.js';
import { createGraphVariant, type GraphVariantPlan, type GraphVariantResult } from '../self-implement/graph-variant.js';
import type { GraphTemplateSpec } from '../self-implement/graph-yaml.js';
import { WORKFLOW_SYNTH_SYSTEM_PROMPT } from '../workflow-synth/system-prompt.js';
import { WIZARD_ARCHETYPES } from './archetypes.js';
import { lintGraphShape, loadGraphShapePolicy } from './graph-shape.js';
import { listInstalledPacks, queryInstalledPack } from '../knowledge/query.js';
import { parsePackIdString } from '../knowledge/kgs/pack.js';
import { WIZARD_MAX_RETRIES, WIZARD_STEPS, WIZARD_STEP_IDS, recipesSiblingOf, recipesYamlFor, type WizardNodeStep } from './steps.js';

export interface GraphWizardTurn { role: 'user' | 'assistant'; text: string }

export interface GraphWizardRequest {
  prompt: string;
  /** Use the existing generator transport for a graph v2 draft; validation belongs to the author. */
  format?: 'graph-v2';
  kind?: GraphKind;
  /** 있으면 prompt 는 «이 그래프를 고치라»는 지시다 — 결과는 고친 «전체» YAML. */
  currentYaml?: string;
  history?: GraphWizardTurn[];
  /** Installed pack selected for a knowledge (RAG) node. */
  packId?: string;
  /** Task hand composition: only existing verb units and terminal gates, never free-form commands. */
  missionBase?: { id: string; text: string };
}

export interface GraphWizardResult {
  ok: boolean;
  id: string;
  yaml: string;
  base?: string;
  /** 왜 그 기반을 골랐나 — 키워드 · LLM 재선택. */
  baseReason?: string;
  issues: string[];
  attempts: number;
  summary: string;
  /** 노드 id → 한국어 이름 (YAML 노드 줄 주석에서 읽는다). */
  labels?: Record<string, string>;
  /** 노드 id → 서재 단계(·인자). 하니스만. */
  steps?: Record<string, WizardNodeStep>;
  /** 이 그래프 옆에 둘 recipes.yaml — `elanous graph run` 이 cmd/approval 을 여기서 찾는다. 하니스만. */
  recipes?: string;
  /** 실행 가능성 증명: 그 recipes 로 `graph run --dry-run` 을 걸어 본 결과. 하니스만. */
  dryRun?: { status: string; path: string[] };
  /** 검증을 통과했지만 곁들인 경고(생성 실패 아님) — 예: «smell: linear-chain» 과 칸 내리기·유닛 끼우기 제안. */
  warnings?: string[];
}

export interface GraphWizardDeps {
  /** LLM 한 번 부르기. 기본 = 역할 `graph-grow` 해석 ⊕ 설정 폴백 체인(streamLLM). */
  callLLM?: (prompt: string) => Promise<string>;
  /** 템플릿 뿌리(기본 graphs/). */
  graphsDir?: string;
  /** 이미 쓰인 graph_id(핵심 ⊕ 내 그래프). 기본 = graphs/** ⊕ <state>/graphs. */
  existingIds?: () => ReadonlySet<string>;
  maxAttempts?: number;
  /** Installed pack inventory and retrieval seams for isolated generation. */
  packs?: typeof listInstalledPacks;
  searchPack?: typeof queryInstalledPack;
}

export const GRAPH_WIZARD_MAX_ATTEMPTS = 3;

export interface KnownGraphUnit {
  readonly id: string;
  readonly call: string;
  readonly inputs: readonly string[];
  readonly outputs: readonly string[];
  readonly exits: readonly string[];
}

/** Use the same validated template inventory as the wizard; only templates declaring a unit are candidates. */
export function listKnownGraphUnits(dir = defaultGraphsDir()): KnownGraphUnit[] {
  return collectWizardTemplates(dir).flatMap((template) => {
    let raw: { version?: unknown; unit?: { inputs?: unknown; outputs?: unknown; exits?: unknown } };
    try { raw = parseYaml(template.text) as typeof raw; } catch { return []; }
    if (!raw?.unit || !Number.isSafeInteger(raw.version)) return [];
    const { inputs, outputs, exits } = raw.unit;
    if (![inputs, outputs, exits].every((value) => Array.isArray(value) && value.every((item) => typeof item === 'string'))) return [];
    return [{ id: template.id, call: `${template.id}@${raw.version}`, inputs: inputs as string[], outputs: outputs as string[], exits: exits as string[] }];
  }).sort((a, b) => a.call.localeCompare(b.call));
}

/** 호출 경계로 올리는 조작 growth 요약 — 어느 from 노드에서 무엇을 끼우려 했나. */
export interface GraphVariantGrowthTrace {
  readonly from: string;
  readonly outcome: string;
  readonly nodeId: string;
  readonly returnTo?: string;
}

/**
 * 설계자 한 턴의 결말 — mode·reason 은 호출 경계가 관측으로 기록하는 필드다(composed 는 'composed',
 * fallback-standard 는 그 사유 문자열 그대로). growth 는 설계자가 조작한 from 노드를 그대로 올린다.
 */
export type GraphVariantDesignResult =
  | { readonly mode: 'variant'; readonly status: 'composed'; readonly reason: 'composed'; readonly plan: GraphVariantPlan; readonly variant: Extract<GraphVariantResult, { ok: true }>; readonly growth?: GraphVariantGrowthTrace }
  | { readonly mode: 'variant'; readonly status: 'fallback-standard'; readonly template: GraphTemplateSpec; readonly reason: string; readonly growth?: GraphVariantGrowthTrace };

/** 설계자 출력에서 조작 growth 의 좌표만 읽는다 — 모양이 틀려도 «어느 from 이었나»는 남긴다. */
function growthTraceOf(record: Record<string, unknown> | null): GraphVariantGrowthTrace | undefined {
  const growth = record?.growth;
  if (!isRecord(growth) || typeof growth.from !== 'string' || typeof growth.outcome !== 'string') return undefined;
  const node = isRecord(growth.node) ? growth.node : undefined;
  if (typeof node?.nodeId !== 'string') return undefined;
  return { from: growth.from, outcome: growth.outcome, nodeId: node.nodeId,
    ...(typeof growth.returnTo === 'string' ? { returnTo: growth.returnTo } : {}) };
}

/** One L2 designer proposal. The model returns only a plan; the existing variant authority decides whether it may run. */
export async function designGraphVariantPlan(input: {
  readonly goal: string;
  readonly prompt: string;
  readonly template: GraphTemplateSpec;
  readonly knownUnits?: readonly KnownGraphUnit[];
}, deps: Pick<GraphWizardDeps, 'callLLM' | 'graphsDir'> = {}): Promise<GraphVariantDesignResult> {
  const units = input.knownUnits ?? listKnownGraphUnits(deps.graphsDir);
  const unitCalls = new Set(units.map((unit) => unit.call));
  const lines = [
    '알려진 그래프 유닛(새 노드를 짓기 전에 먼저 찾는다):',
    ...units.map((unit) => `- ${unit.call} · inputs=${unit.inputs.join(',')} · outputs=${unit.outputs.join(',')} · exits=${unit.exits.join(',')}`),
    '', '너는 발사 시점 L2 그래프 설계자다. 전체 YAML 대신 GraphVariantPlan JSON 객체 하나만 출력하라. 설명·코드 펜스·추가 키 금지.',
    '허용 키: maxVisits(기존 nodeId→양의 정수), routes([{from,outcome,to}] 기존 조건 간선), growth({node,from,outcome,returnTo}) 한 개.',
    '유닛 추가가 필요하면 growth.node는 kind=subgraph, call=<위 목록의 id@version>, recipe=none, maxVisits=1로 제안하라.',
    'growth.node.contract는 선택한 유닛의 inputs와 outputs를 위 목록에서 순서까지 그대로 복사하고 tools="read-only"로 쓴다. 빈 배열로 바꾸거나 이름을 지어내지 마라.',
    'growth는 기존 from 노드의 비어 있는 outcome에서만 가능하며 returnTo는 기존 노드여야 한다. 삭제·무조건 간선 변경·전체 그래프 생성은 불가하다.',
    `골: ${input.goal}`, `요청: ${input.prompt}`, `기반: ${input.template.graphId}@${input.template.version}`,
    `기존 노드: ${input.template.nodes.map((node) => `${node.nodeId}(${node.kind},maxVisits=${node.maxVisits})`).join(', ')}`,
    `기존 간선: ${input.template.edges.map((edge) => `${edge.from}:${edge.on ?? 'direct'}→${edge.to ?? JSON.stringify(edge.map ?? {})}`).join(', ')}`,
  ];
  let raw: unknown;
  try { raw = JSON.parse((await (deps.callLLM ?? defaultCallLLM)(lines.join('\n'))).trim()); }
  catch (error) {
    const reason = `designer-output: ${error instanceof Error ? error.message : String(error)}`;
    debug.log('graph.compose', 'fallback-standard', { goal: input.goal, reason });
    return { mode: 'variant', status: 'fallback-standard', template: input.template, reason };
  }
  const record = isRecord(raw) ? raw : null;
  const growthTrace = growthTraceOf(record);
  const allowed = new Set(['maxVisits', 'routes', 'growth']);
  const maxVisits = record?.maxVisits;
  const routes = record?.routes;
  const growth = record?.growth;
  const growthRecord = isRecord(growth) ? growth : null;
  const growthNode = isRecord(growthRecord?.node) ? growthRecord.node : null;
  const growthContract = isRecord(growthNode?.contract) ? growthNode.contract : null;
  const selectedUnit = typeof growthNode?.call === 'string' ? units.find((unit) => unit.call === growthNode.call) : undefined;
  const valid = record !== null && Object.keys(record).every((key) => allowed.has(key)) &&
    (maxVisits === undefined || (maxVisits !== null && typeof maxVisits === 'object' && !Array.isArray(maxVisits) &&
      Object.values(maxVisits).every((value) => Number.isSafeInteger(value) && (value as number) > 0))) &&
    (routes === undefined || (Array.isArray(routes) && routes.every((route) => route !== null && typeof route === 'object' &&
      !Array.isArray(route) && Object.keys(route).sort().join(',') === 'from,outcome,to' &&
      [route.from, route.outcome, route.to].every((value) => typeof value === 'string')))) &&
    (growth === undefined || (growthRecord !== null &&
      Object.keys(growthRecord).sort().join(',') === 'from,node,outcome,returnTo' &&
      typeof growthRecord.from === 'string' && typeof growthRecord.outcome === 'string' && typeof growthRecord.returnTo === 'string' &&
      growthNode !== null && Object.keys(growthNode).sort().join(',') === 'call,contract,kind,maxVisits,nodeId,recipe' &&
      typeof growthNode.nodeId === 'string' && growthNode.kind === 'subgraph' && growthNode.recipe === 'none' &&
      growthNode.maxVisits === 1 && typeof growthNode.call === 'string' && unitCalls.has(growthNode.call) && selectedUnit !== undefined &&
      growthContract !== null && growthContract.tools === 'read-only' &&
      Array.isArray(growthContract.inputs) && growthContract.inputs.every((value) => typeof value === 'string') &&
      Array.isArray(growthContract.outputs) && growthContract.outputs.every((value) => typeof value === 'string') &&
      JSON.stringify(growthContract.inputs) === JSON.stringify(selectedUnit.inputs) &&
      JSON.stringify(growthContract.outputs) === JSON.stringify(selectedUnit.outputs)));
  if (!valid) {
    const reason = 'designer-output: invalid GraphVariantPlan or unknown unit';
    debug.log('graph.compose', 'fallback-standard', { goal: input.goal, reason });
    return { mode: 'variant', status: 'fallback-standard', template: input.template, reason, ...(growthTrace ? { growth: growthTrace } : {}) };
  }
  const plan = record as GraphVariantPlan;
  const variant = createGraphVariant({ template: input.template, goal: input.goal, plan });
  if (!variant.ok) {
    const reason = `variant-rejected: ${JSON.stringify(variant.rejections)}`;
    debug.log('graph.compose', 'fallback-standard', { goal: input.goal, reason });
    return { mode: 'variant', status: 'fallback-standard', template: input.template, reason, ...(growthTrace ? { growth: growthTrace } : {}) };
  }
  debug.log('graph.compose', 'composed', { goal: input.goal, overlayId: variant.overlay.overlayId, patches: variant.patches.length });
  return { mode: 'variant', status: 'composed', reason: 'composed', plan, variant, ...(growthTrace ? { growth: growthTrace } : {}) };
}

/** Inventory used by the editor's pack picker and the wizard's validation. */
export function wizardInstalledPacks(deps: GraphWizardDeps = {}): Array<{ id: string; title: string }> {
  return (deps.packs ?? listInstalledPacks)();
}

/** 요청 자체가 틀렸다(400) — LLM 실패(502)와 가른다. */
export class GraphWizardInputError extends Error { override name = 'GraphWizardInputError'; }
const GRAPH_ID = /^[a-z0-9-]+$/;

interface TemplateEntry { id: string; description: string; text: string; runnable: boolean; keywords?: string[]; recipes?: string }

function walkYaml(dir: string, depth = 0): string[] {
  if (depth > 3 || !existsSync(dir)) return [];
  let names: string[];
  try { names = readdirSync(dir).sort(); } catch { return []; }
  return names.flatMap((name) => {
    if (name.startsWith('.') || name === 'overlays' || name === 'catalog') return [];
    const path = join(dir, name);
    let dirLike = false;
    try { dirLike = statSync(path).isDirectory(); } catch { return []; }
    if (dirLike) return walkYaml(path, depth + 1);
    return /\.ya?ml$/.test(name) && !/^recipes\.ya?ml$/.test(name) ? [path] : [];
  });
}

function graphIdOf(text: string): string | undefined {
  try {
    const raw = parseYaml(text) as { graph_id?: unknown; name?: unknown } | null;
    if (raw && typeof raw === 'object') {
      if (typeof raw.graph_id === 'string') return raw.graph_id;
      if (typeof raw.name === 'string') return raw.name;
    }
  } catch { /* not a graph */ }
  return undefined;
}

/** 검증을 통과하는 하니스 템플릿만 «기반» 후보가 된다 — 깨진 표본을 보여주면 깨진 것을 배운다. */
export function listWizardTemplates(dir = defaultGraphsDir()): TemplateEntry[] {
  return collectMainWizardTemplates(dir, false);
}

// Cache only successful parsing/validation for exact file contents. Files are still read on every
// inventory request, so edits and removals are immediately visible and read failures are not cached.
const wizardTemplateCache = new Map<string, { source: string; text: string; raw: Record<string, unknown> & { graph_id: string }; valid?: boolean }>();

function collectMainWizardTemplates(dir: string, unitsOnly: boolean): TemplateEntry[] {
  // Keep the same first-valid-ID precedence even when an earlier graph is not a unit.
  const out: TemplateEntry[] = WIZARD_ARCHETYPES.map((a) => ({ id: a.id, description: a.description, text: a.text, runnable: true, keywords: a.keywords }));
  const seen = new Set<string>(out.map((t) => t.id));
  const candidates: Array<{ file: string; entry: NonNullable<ReturnType<typeof wizardTemplateCache.get>> }> = [];
  for (const file of walkYaml(dir)) {
    let source: string;
    try { source = readFileSync(file, 'utf8'); } catch { wizardTemplateCache.delete(file); continue; }
    let entry = wizardTemplateCache.get(file);
    if (!entry || entry.source !== source) {
      wizardTemplateCache.delete(file);
      let text: string;
      let raw: Record<string, unknown> | null;
      try { text = oldFormText(source, file); raw = parseYaml(text) as Record<string, unknown> | null; } catch { continue; }
      if (!raw || typeof raw.graph_id !== 'string') continue;
      entry = { source, text, raw: raw as Record<string, unknown> & { graph_id: string } };
      if (wizardTemplateCache.size >= 2048) wizardTemplateCache.clear();
      wizardTemplateCache.set(file, entry);
    }
    candidates.push({ file, entry });
  }
  const unitIds = unitsOnly ? new Set(candidates.filter(({ entry }) => entry.raw.unit).map(({ entry }) => entry.raw.graph_id)) : undefined;
  for (const { file, entry } of candidates) {
    const { text, raw } = entry;
    if (seen.has(raw.graph_id) || (unitIds && !unitIds.has(raw.graph_id))) continue;
    entry.valid ??= validateGraphYaml('harness', text).ok;
    if (!entry.valid) continue;
    const loop = (raw.loop ?? {}) as { title?: unknown; description?: unknown };
    const description = [loop.title, loop.description].filter((v): v is string => typeof v === 'string').join(' — ') || raw.graph_id;
    const terminals = Array.isArray(raw.terminal_nodes) ? raw.terminal_nodes : [];
    seen.add(raw.graph_id);
    const recipes = recipesSiblingOf(file);
    out.push({ id: raw.graph_id, description: description.slice(0, 160), text, runnable: terminals.every((t) => t === 'done' || t === 'failed'), ...(recipes ? { recipes } : {}) });
  }
  return out;
}

// Only parsing is cached: each scan rereads the file, and lowering is always redone
// with its current path. Bound retained input to avoid unbounded process growth.
const parsedWizardFiles = new Map<string, { source: string; raw: Record<string, unknown>; weight: number }>();
const parsedWizardBudget = (() => {
  try {
    const policy = parseYaml(readFileSync(join(defaultGraphsDir(), 'policies', 'graph-wizard-cache.yaml'), 'utf8'));
    const bytes: unknown = policy?.parsed_cache_max_bytes;
    return typeof bytes === 'number' && Number.isSafeInteger(bytes) && bytes > 0 ? bytes : 0;
  } catch { return 0; }
})();
let parsedWizardBytes = 0;

function collectWizardTemplates(dir: string): TemplateEntry[] {
  // 원형이 맨 앞 — 사람이 말로 시키는 일의 뼈대(운영 템플릿은 개발·출시 루프라 말과 낱말이 안 겹친다).
  const out: TemplateEntry[] = WIZARD_ARCHETYPES.map((a) => ({ id: a.id, description: a.description, text: a.text, runnable: true, keywords: a.keywords }));
  const seen = new Set<string>(out.map((t) => t.id));
  const entries: Array<{ file: string; source: string; raw: Record<string, unknown>; id: string }> = [];
  for (const file of walkYaml(dir)) {
    let source: string;
    const cached = parsedWizardFiles.get(file);
    try { source = readFileSync(file, 'utf8'); } catch {
      if (cached) { parsedWizardFiles.delete(file); parsedWizardBytes -= cached.weight; }
      continue;
    }
    let raw: unknown;
    if (cached?.source === source) raw = cached.raw;
    else {
      if (cached) { parsedWizardFiles.delete(file); parsedWizardBytes -= cached.weight; }
      try { raw = parseYaml(source); } catch { continue; }
      if (!isRecord(raw)) continue;
      const weight = source.length * 4 + file.length * 2 + 256;
      if (weight <= parsedWizardBudget) {
        while (parsedWizardBytes + weight > parsedWizardBudget) {
          const oldest = parsedWizardFiles.keys().next().value!;
          parsedWizardBytes -= parsedWizardFiles.get(oldest)!.weight;
          parsedWizardFiles.delete(oldest);
        }
        parsedWizardFiles.set(file, { source, raw, weight });
        parsedWizardBytes += weight;
      }
    }
    if (!isRecord(raw)) continue;
    const id = isWeave(raw) && isRecord(raw.graph) ? raw.graph.id : raw.graph_id;
    if (typeof id === 'string') entries.push({ file, source, raw, id });
  }
  // A non-unit with the same ID can still win the original inventory ordering.
  const unitIds = new Set(entries.filter(({ raw }) => raw.unit).map(({ id }) => id));
  for (const entry of entries) {
    const { file, source, id } = entry;
    if (seen.has(id) || !unitIds.has(id)) continue;
    let text = source;
    let raw = entry.raw;
    if (isWeave(raw)) {
      try { text = oldFormText(source, file); raw = parseYaml(text) as Record<string, unknown>; } catch { continue; }
    }
    if (!raw || typeof raw.graph_id !== 'string' || !validateGraphYaml('harness', text).ok) continue;
    const loop = (raw.loop ?? {}) as { title?: unknown; description?: unknown };
    const description = [loop.title, loop.description].filter((v): v is string => typeof v === 'string').join(' — ') || id;
    const terminals = Array.isArray(raw.terminal_nodes) ? raw.terminal_nodes : [];
    seen.add(id);
    const recipes = recipesSiblingOf(file);
    out.push({ id, description: description.slice(0, 160), text, runnable: terminals.every((t) => t === 'done' || t === 'failed'), ...(recipes ? { recipes } : {}) });
  }
  return out;
}

function grams(text: string): Set<string> {
  const lower = text.toLowerCase();
  const out = new Set<string>();
  for (const word of lower.split(/[^\p{L}\p{N}]+/u).filter(Boolean)) {
    if (/^[a-z0-9]+$/.test(word)) { if (word.length > 2) out.add(word); continue; }
    for (let i = 0; i + 1 < word.length; i += 1) out.add(word.slice(i, i + 2));
  }
  return out;
}

export interface BasePick { template: TemplateEntry; reason: string }

/**
 * 원형 키워드(낱말이 말 안에 있으면 3점) ⊕ 설명 한글 2-gram 겹침(1점)으로 가장 가까운 «실행 가능한» 템플릿.
 * 동점이면 원형이 앞선다(목록 순서). 0점이면 «모아서 요약해 보내기» 원형. 이유를 함께 낸다.
 */
export function pickBaseTemplate(prompt: string, templates: readonly TemplateEntry[]): BasePick | undefined {
  const lower = prompt.toLowerCase();
  const wanted = grams(prompt);
  let best: BasePick | undefined;
  let bestScore = 0;
  for (const template of templates) {
    if (!template.runnable) continue;
    const hits = (template.keywords ?? []).filter((k) => lower.includes(k));
    const have = grams(`${template.id} ${template.description}`);
    let overlap = 0;
    for (const g of wanted) if (have.has(g)) overlap += 1;
    const score = hits.length * 3 + overlap;
    if (score > bestScore) {
      bestScore = score;
      best = { template, reason: hits.length ? `키워드 ${hits.slice(0, 5).join('·')}` : `설명 낱말 겹침 ${overlap}` };
    }
  }
  if (best) return best;
  const fallback = templates.find((t) => t.id === WIZARD_ARCHETYPES[0]!.id) ?? templates.find((t) => t.runnable);
  return fallback ? { template: fallback, reason: '겹치는 낱말이 없어 기본 원형' } : undefined;
}

export function existingGraphIds(dirs: readonly string[]): Set<string> {
  const ids = new Set<string>();
  for (const dir of dirs) {
    for (const file of walkYaml(dir)) {
      try { const id = graphIdOf(readFileSync(file, 'utf8')); if (id) ids.add(id); } catch { /* unreadable */ }
    }
  }
  return ids;
}

/** 슬러그 ⊕ 짧은 해시. 기존 id 와 겹치면 접미로 비켜 간다 — 덮어쓰지 않는다. */
export function wizardGraphId(prompt: string, hint: string | undefined, taken: ReadonlySet<string>): string {
  const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').split('-').filter(Boolean).slice(0, 5).join('-').slice(0, 40).replace(/-+$/, '');
  const stem = slugify(hint ?? '') || slugify(prompt) || 'graph';
  const hash = createHash('sha256').update(prompt).digest('hex').slice(0, 6);
  let id = `${stem}-${hash}`;
  for (let n = 2; taken.has(id); n += 1) id = `${stem}-${hash}-${n}`;
  return id;
}

export const HARNESS_EXAMPLE = `graph_id: example-digest
loop:
  title: 예시 — 뉴스를 모아 요약하고 승인 뒤 보낸다
  description: 뉴스를 검색해 요약하고 품질을 본 뒤 사람 승인을 받아 텔레그램으로 보낸다
  trigger:
    cron: "0 8 * * *"
version: 1
entry_node: collect
terminal_nodes: [done, failed]
nodes:
  - { node_id: collect, kind: agent, recipe: 'cmd:collect', max_visits: 1 }  # 뉴스 수집 | web-search | 오늘 AI 뉴스
  - { node_id: summarize, kind: agent, recipe: 'cmd:summarize', max_visits: 2 }  # 요약 | summarize | 핵심 5줄 한국어 요약
  - { node_id: check, kind: judge, recipe: 'cmd:check', max_visits: 2 }  # 요약 품질 판정 | check | 사실에 맞고 5줄 이내
  - { node_id: approve, kind: hitl, recipe: 'approval:approve', max_visits: 1 }  # 발송 승인 | approval
  - { node_id: send, kind: agent, recipe: 'cmd:send', max_visits: 1 }  # 텔레그램 발송 | telegram-send
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }  # 완료
  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }  # 실패
edges:
  - { from: collect, on: outcome, map: { ok: summarize, fail: failed } }
  - { from: summarize, on: outcome, map: { ok: check, fail: failed } }
  - { from: check, on: outcome, map: { ok: approve, rework: summarize, fail: failed } }
  - { from: approve, on: outcome, map: { ok: send, fail: failed } }
  - { from: send, on: outcome, map: { ok: done, fail: failed } }
`;

export const WORKFLOW_EXAMPLE = `name: example-digest
description: 자료를 모아 요약하고 승인 뒤 보낸다
nodes:
  - id: collect
    bash: "echo collect"
  - id: summarize
    prompt: "다음을 다섯 줄로 요약하라: $collect.output"
    depends_on: [collect]
  - id: approve
    approval:
      message: "요약을 보낼까요?"
    depends_on: [summarize]
  - id: send
    bash: "echo send"
    depends_on: [approve]
`;

function harnessRules(kinds: string): string {
  return [
    '스키마(하니스 실행 그래프 · YAML):',
    '- 최상위: graph_id, loop{title, description, trigger{cron|events}}, version: 1, entry_node, terminal_nodes: [done, failed], nodes, edges.',
    `- nodes[]: { node_id(kebab-case 영문), kind, recipe, max_visits(1 이상 정수) }. kind 는 이것만: ${kinds}.`,
    "- recipe 는 셋 중 하나뿐: 'none'(done·failed 같은 끝 노드), 'cmd:<kebab-id>'(실행 단계), 'approval:<kebab-id>'(사람 승인 — kind: hitl).",
    '- 끝 노드는 정확히 done 과 failed 두 개(kind: gate, recipe: none). 다른 끝 노드를 만들지 마라.',
    '- edges[]: { from, on: outcome, map: { ok: <다음>, fail: failed, <다른 결과>: <노드> } } — 모든 노드가 entry 에서 닿아야 하고, done·failed 외 노드는 나가는 간선이 있어야 한다.',
    '- 되돌아가는 고리(재작업)는 map 의 다른 결과로 앞 노드를 가리키고, 그 노드의 max_visits 를 2~3 으로.',
    '- 노드 종류를 섞어라: prompt/agent LLM 은 판단 없는 생성에만, decision/classify 는 선택에 쓴다.',
    '- 결정적 단계는 cmd 코드로, 검사는 gate/judge 로 표현한다. 기존 recipe 제약은 그대로 지킨다.',
    '- 다른 키(contract, progress 등)는 쓰지 마라.',
    '',
    '노드 줄 형식(필수): 노드는 한 줄 흐름식 `- { node_id: …, kind: …, recipe: …, max_visits: … }` 으로 쓰고, 줄 끝 주석에 `# <한국어 이름> | <단계> | <인자>` 를 단다.',
    '- 한국어 이름은 사용자가 화면에서 보는 노드 이름이다(예: 뉴스 수집). 끝 노드는 `# 완료` · `# 실패`. 승인 노드는 `# <이름> | approval`.',
    "- cmd: 노드의 <단계> 는 아래 서재 중 하나다. 맞는 것이 없을 때만 custom(외부 연동 · 실행 시 «미구현»으로 실패). 인자에 `|`·`#` 을 쓰지 마라.",
    ...WIZARD_STEPS.map((step) => `  · ${step.id} — ${step.use} (결과: ${step.outcomes.join('/')})`),
    '- 간선 map 키는 그 단계가 내는 결과를 쓴다(예: check → ok/rework, retry-gate → retry/give-up, gh-pr-review → ok/must-fix).',
    '- «실패하면 다시 시도하고 N번 넘으면 알려줘» 패턴(간선을 늘리지 않는다): 재시도는 «단계 안»에서 한다 — 각 cmd 노드 주석 끝에 `| retry=N` 을 붙인다(인자가 없으면 `# 이름 | 단계 | | retry=N`). 재시도 노드·되돌이 간선을 만들지 마라. 알림 노드(notify-me) «하나»만 더하고, 실행 노드들의 `fail: failed` 를 `fail: <알림 노드>` 로 바꾸고, 알림 노드는 `{ ok: failed, fail: failed }`.',
  ].join('\n');
}

/** 워크플로 어휘는 `elanous wf synth` 의 시스템 프롬프트를 «그대로» 재사용한다(노드 변형·본문 모양·예시). 출력 형식만 이 마법사 것을 쓴다. */
function workflowRules(kinds: string): string {
  return [
    '--- wf synth 어휘(재사용 · 그 안의 «# Output» 절은 무시하고 아래 출력 형식을 따른다) ---',
    WORKFLOW_SYNTH_SYSTEM_PROMPT.trim(),
    '--- 끝 ---',
    '스키마(워크플로 · YAML):',
    '- 최상위: name(kebab-case), description, nodes.',
    `- nodes[]: { id, <종류 키 하나>, depends_on?: [id…] }. 종류: ${kinds}. 흔한 것 = prompt: "<지시>", bash: "<명령>", approval: { message }.`,
    '- 순환 금지 · depends_on 은 선언된 id 만.',
  ].join('\n');
}

function extractYaml(text: string): string {
  const fence = /```(?:ya?ml)?\s*\n([\s\S]*?)```/i.exec(text);
  const body = fence ? fence[1]! : text.split('\n').filter((line) => !/^\s*(BASE|SLUG|SUMMARY)\s*:/.test(line)).join('\n');
  return body.trim() + '\n';
}

function lineValue(text: string, key: string): string | undefined {
  const match = new RegExp(`^\\s*${key}\\s*:\\s*(.+)$`, 'mi').exec(text.split('```')[0] ?? '');
  return match?.[1]?.trim().replace(/^['"`]|['"`]$/g, '') || undefined;
}

/** 선언된 id 줄만 바꾼다 — 나머지 바이트(주석 포함)는 그대로. */
function forceId(yaml: string, kind: GraphKind, id: string): string {
  const key = kind === 'harness' ? 'graph_id' : 'name';
  const re = new RegExp(`^([ \\t]*${key}:[ \\t]*)([^\\n#]*?)([ \\t]*(?:#.*)?)$`, 'm');
  return re.test(yaml) ? yaml.replace(re, `$1${id}$3`) : `${key}: ${id}\n${yaml}`;
}

function fmtIssue(issue: unknown): string {
  if (typeof issue === 'string') return issue;
  if (issue && typeof issue === 'object') {
    const { path, message } = issue as { path?: unknown; message?: unknown };
    if (typeof message === 'string') return typeof path === 'string' && path ? `${path}: ${message}` : message;
  }
  return JSON.stringify(issue);
}

/** API 검증기 ⊕ (하니스) `elanous graph run` 이 실제로 받는 모양 — 통과해도 못 도는 그래프를 «ok» 라 하지 않는다. */
export function validateWizardYaml(kind: GraphKind, yaml: string): string[] {
  const checked = validateGraphYaml(kind, yaml);
  const issues = checked.errors.map(fmtIssue);
  if (kind !== 'harness' || issues.length > 0) return issues;
  const raw = parseYaml(yaml) as { terminal_nodes?: unknown; nodes?: Array<{ node_id?: unknown; kind?: unknown; recipe?: unknown }> };
  const terminals = Array.isArray(raw.terminal_nodes) ? raw.terminal_nodes : [];
  for (const t of terminals) if (t !== 'done' && t !== 'failed') issues.push(`terminal_nodes: '${String(t)}' — 끝 노드는 done·failed 만 쓴다`);
  for (const node of raw.nodes ?? []) {
    const recipe = typeof node.recipe === 'string' ? node.recipe : '';
    if (recipe !== 'none' && !/^(cmd|approval):[a-z0-9][a-z0-9-]*$/.test(recipe)) {
      issues.push(`nodes/${String(node.node_id)}/recipe: '${recipe}' — none · cmd:<id> · approval:<id> 중 하나여야 한다`);
    }
  }
  return issues;
}

/** 그래프 값어치 신호(RFC SW-GRAPH-SMELL · G1~G7) — 기계로 셀 수 있는 넷만 센다. */
export interface GraphSignals {
  /** G1 검증 노드 = kind judge|gate 비종단 노드의 결과 map 이 둘 이상으로 갈림 · G2 되돌림 루프 = 뒤로 가는 간선(이미 지난 노드로) ⊕ 그 노드 max_visits ≥ 2 · G3 승인 지점 = kind hitl 노드 · G4 갈래 = 비종단 노드의 결과 map 이 종단 아닌 서로 다른 둘 이상으로 갈림 */
  counted: { G1: number; G2: number; G3: number; G4: number };
  /** 못 셈 표시 — G5(재개)·G6(병렬)·G7(해상도). 0 으로 지어내지 않는다. */
  notCounted: readonly ['G5', 'G6', 'G7'];
  /** counted 넷의 합 — 둘 이상이면 그래프 값어치가 있다. */
  total: number;
}

const GRAPH_SIGNALS_NOT_COUNTED = ['G5', 'G6', 'G7'] as const;

/** 순수 함수 — YAML 텍스트만 받아 센다(LLM·파일·실행 0). 못 세는 신호는 0 으로 지어내지 않고 «못 셈»으로 둔다. */
export function graphSignals(yaml: string): GraphSignals {
  const counted = { G1: 0, G2: 0, G3: 0, G4: 0 };
  const none = (): GraphSignals => ({ counted, notCounted: GRAPH_SIGNALS_NOT_COUNTED, total: 0 });
  let doc: {
    entry_node?: unknown; terminal_nodes?: unknown;
    nodes?: Array<{ node_id?: unknown; kind?: unknown; max_visits?: unknown }>;
    edges?: Array<{ from?: unknown; to?: unknown; map?: unknown }>;
  } | null;
  try { doc = parseYaml(yaml) as typeof doc; } catch { return none(); }
  if (!doc) return none();
  const nodes = (Array.isArray(doc.nodes) ? doc.nodes : []).filter((n) => n != null && typeof n.node_id === 'string');
  const ids = new Set(nodes.map((n) => n.node_id as string));
  const kindOf = new Map(nodes.map((n) => [n.node_id as string, typeof n.kind === 'string' ? n.kind : '']));
  const visitsOf = new Map(nodes.map((n) => [n.node_id as string, Number(n.max_visits) || 0]));
  const terminals = new Set((Array.isArray(doc.terminal_nodes) ? doc.terminal_nodes : []).map((t) => String(t)));
  const targetsOf = new Map<string, Set<string>>();
  for (const edge of Array.isArray(doc.edges) ? doc.edges : []) {
    if (edge == null || typeof edge.from !== 'string' || !ids.has(edge.from)) continue;
    const tos = typeof edge.to === 'string' ? [edge.to]
      : edge.map && typeof edge.map === 'object'
        ? Object.values(edge.map as Record<string, unknown>).filter((to): to is string => typeof to === 'string') : [];
    const targets = targetsOf.get(edge.from) ?? new Set<string>();
    for (const to of tos) if (ids.has(to)) targets.add(to);
    if (targets.size > 0) targetsOf.set(edge.from, targets);
  }
  const entry = typeof doc.entry_node === 'string' && ids.has(doc.entry_node) ? doc.entry_node : undefined;
  /** entry 에서 avoid 노드를 거치지 않고 닿는 노드들 = «이미 지난 노드»(avoid = 되돌림 간선의 출발 노드). entry 자신도 지난 노드로 센다. */
  const passedBefore = (avoid?: string): ReadonlySet<string> => {
    if (!entry) return new Set<string>();
    const visited = new Set<string>([entry]);
    const queue = [entry];
    while (queue.length > 0) {
      const current = queue.shift()!;
      if (current === avoid) continue;
      for (const to of targetsOf.get(current) ?? []) if (!visited.has(to)) { visited.add(to); queue.push(to); }
    }
    return visited;
  };
  for (const node of nodes) {
    const id = node.node_id as string;
    const targets = targetsOf.get(id) ?? new Set<string>();
    if (kindOf.get(id) === 'hitl') counted.G3 += 1;
    if (terminals.has(id)) continue;
    if ((kindOf.get(id) === 'judge' || kindOf.get(id) === 'gate') && targets.size >= 2) counted.G1 += 1;
    if ([...targets].filter((to) => !terminals.has(to)).length >= 2) counted.G4 += 1;
  }
  for (const [from, targets] of targetsOf) {
    for (const to of targets) {
      if (terminals.has(to) || (visitsOf.get(to) ?? 0) < 2) continue;
      if (to === from ? passedBefore().has(from) : passedBefore(from).has(to)) counted.G2 += 1;
    }
  }
  return { counted, notCounted: GRAPH_SIGNALS_NOT_COUNTED, total: counted.G1 + counted.G2 + counted.G3 + counted.G4 };
}

/** 노드 줄 끝 주석 `# 이름 | 단계 | 인자` 를 읽는다. 흐름식 노드 줄에서만. */
export function parseNodeAnnotations(yaml: string): Record<string, WizardNodeStep> {
  const out: Record<string, WizardNodeStep> = {};
  for (const line of yaml.split('\n')) {
    const match = /node_id:\s*['"]?([a-z0-9][a-z0-9-]*)['"]?[^#]*\}\s*#\s*(.+)$/.exec(line);
    if (!match) continue;
    const parts = match[2]!.split('|').map((part) => part.trim());
    let retries: number | undefined;
    const retryAt = parts.findIndex((part, index) => index >= 2 && /^retry\s*=\s*\d+$/i.test(part));
    if (retryAt >= 0) retries = Number.parseInt(parts.splice(retryAt, 1)[0]!.split('=')[1]!, 10);
    const [label, step, ...rest] = parts;
    const arg = rest.join('|').trim();
    out[match[1]!] = { ...(label ? { label } : {}), ...(step ? { step } : {}), ...(arg ? { arg } : {}), ...(retries ? { retries } : {}) };
  }
  return out;
}

/** cmd 노드마다 서재 단계가 있는지 — 없으면 «이름만 있는» 노드라 실제로 못 돈다. */
export function stepIssues(yaml: string, steps: Record<string, WizardNodeStep>): string[] {
  const raw = parseYaml(yaml) as {
    nodes?: Array<{ node_id?: unknown; kind?: unknown; recipe?: unknown }>;
    edges?: Array<{ from?: unknown; to?: unknown; map?: Record<string, unknown> }>;
  };
  const issues: string[] = [];
  const recipeOwner = new Map<string, string>();
  const kindOf = new Map((raw.nodes ?? []).map((n) => [String(n.node_id), String(n.kind)]));
  for (const node of raw.nodes ?? []) {
    const id = String(node.node_id);
    const recipe = typeof node.recipe === 'string' ? node.recipe : '';
    const meta = steps[id];
    // recipes.yaml 은 recipe 이름으로 한 줄 — 두 노드가 같은 이름을 쓰면 둘째 노드의 단계·인자가 사라진다.
    if (recipe !== 'none' && recipeOwner.has(recipe)) issues.push(`nodes/${id}: recipe '${recipe}' 를 ${recipeOwner.get(recipe)} 도 쓴다 — 노드마다 고유한 recipe 이름(보통 cmd:<node_id>)`);
    else recipeOwner.set(recipe, id);
    if ((meta?.retries ?? 0) > WIZARD_MAX_RETRIES) issues.push(`nodes/${id}: retry=${meta!.retries} — 최대 ${WIZARD_MAX_RETRIES}`);
    // 머지는 사람 승인 «뒤»에만 — 들어오는 간선이 전부 hitl 노드에서 와야 한다.
    if (meta?.step === 'gh-pr-merge') {
      const sources = (raw.edges ?? []).filter((e) => e.to === id || Object.values(e.map ?? {}).includes(id)).map((e) => String(e.from));
      if (sources.length === 0 || sources.some((from) => kindOf.get(from) !== 'hitl')) issues.push(`nodes/${id}: PR 머지 앞에는 사람 승인(kind: hitl) 노드만 올 수 있다`);
    }
    if (!meta?.label) issues.push(`nodes/${id}: 줄 끝 주석 \`# <한국어 이름> | …\` 이 없다`);
    if (recipe.startsWith('cmd:') && !(meta?.step && WIZARD_STEP_IDS.has(meta.step))) {
      issues.push(`nodes/${id}: cmd 노드의 단계가 서재(${[...WIZARD_STEP_IDS].join(', ')})에 없다 — 주석 \`# 이름 | <단계> | <인자>\``);
    }
  }
  return issues;
}

/** 실제 recipes 로 `graph run --dry-run` 을 걸어 «도는가»를 잰다(명령 실행 0). */
export async function dryRunWizardGraph(yaml: string, recipes: string): Promise<{ status: string; path: string[]; error?: string }> {
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { runGraph } = await import('../graph-runner/runner.js');
  const dir = mkdtempSync(join(tmpdir(), 'elanous-graph-wizard-'));
  try {
    writeFileSync(join(dir, 'graph.yaml'), yaml);
    writeFileSync(join(dir, 'recipes.yaml'), recipes);
    // Only the shape is walked here and no step is started. Whether this draft may call what it calls is said when it is saved and when it runs.
    const state = await runGraph(join(dir, 'graph.yaml'), { dryRun: true, madeByUs: true, deps: { root: join(dir, 'state'), log: () => {} } });
    return { status: state.status, path: state.path };
  } catch (error) {
    return { status: 'error', path: [], error: error instanceof Error ? error.message : String(error) };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

interface Shape { nodes: string[]; labels: Record<string, string>; retries: Record<string, number>; edges: Map<string, string> }
function shapeOf(kind: GraphKind, yaml: string | undefined): Shape {
  const empty: Shape = { nodes: [], labels: {}, retries: {}, edges: new Map() };
  if (!yaml) return empty;
  try {
    const raw = parseYaml(yaml) as Record<string, unknown>;
    const nodes = Array.isArray(raw.nodes) ? raw.nodes as Array<Record<string, unknown>> : [];
    if (kind === 'workflow') {
      const edges = new Map<string, string>();
      for (const n of nodes) for (const d of Array.isArray(n.depends_on) ? n.depends_on : []) edges.set(`${String(d)}>${String(n.id)}`, String(n.id));
      return { ...empty, nodes: nodes.map((n) => String(n.id)), edges };
    }
    // 간선 = (from, 결과) → to. 같은 칸의 목적지만 바뀌면 «재연결»이지 새 간선이 아니다.
    const edges = new Map<string, string>();
    for (const e of Array.isArray(raw.edges) ? raw.edges as Array<Record<string, unknown>> : []) {
      if (typeof e.to === 'string') { edges.set(`${String(e.from)}:*`, e.to); continue; }
      const map = e.map && typeof e.map === 'object' ? e.map as Record<string, unknown> : {};
      for (const [outcome, to] of Object.entries(map)) edges.set(`${String(e.from)}:${outcome}`, String(to));
    }
    const notes = parseNodeAnnotations(yaml);
    return {
      nodes: nodes.map((n) => String(n.node_id)), edges,
      labels: Object.fromEntries(Object.entries(notes).filter(([, v]) => v.label).map(([k, v]) => [k, v.label!])),
      retries: Object.fromEntries(Object.entries(notes).filter(([, v]) => v.retries).map(([k, v]) => [k, v.retries!])),
    };
  } catch { return empty; }
}

/** 결정적 변경 요약 — LLM 의 한 줄 요약이 없거나 틀려도 «무엇이 바뀌었나»는 센 값으로 남는다. 노드 이름은 한국어 라벨. */
export function summarizeChange(kind: GraphKind, before: string | undefined, after: string): string {
  const a = shapeOf(kind, before);
  const b = shapeOf(kind, after);
  const name = (id: string) => b.labels[id] ?? a.labels[id] ?? id;
  if (!before) return `새 그래프: 노드 ${b.nodes.length}개 (${b.nodes.map(name).join(' → ')}) · 간선 ${b.edges.size}개`;
  const added = b.nodes.filter((n) => !a.nodes.includes(n));
  const removed = a.nodes.filter((n) => !b.nodes.includes(n));
  let edgesAdded = 0;
  let rewired = 0;
  for (const [key, to] of b.edges) {
    if (!a.edges.has(key)) edgesAdded += 1;
    else if (a.edges.get(key) !== to) rewired += 1;
  }
  const edgesRemoved = [...a.edges.keys()].filter((key) => !b.edges.has(key)).length;
  const retryChanged = b.nodes.filter((n) => (b.retries[n] ?? 0) !== (a.retries[n] ?? 0));
  const parts: string[] = [];
  if (added.length) parts.push(`노드 ${added.length}개 추가: ${added.map(name).join(' → ')}`);
  if (removed.length) parts.push(`노드 ${removed.length}개 삭제: ${removed.map(name).join(', ')}`);
  if (edgesAdded) parts.push(`간선 ${edgesAdded}개 추가`);
  if (edgesRemoved) parts.push(`간선 ${edgesRemoved}개 삭제`);
  if (rewired) parts.push(`간선 ${rewired}개 재연결`);
  if (retryChanged.length) parts.push(`재시도 설정 ${retryChanged.length}개 노드(${retryChanged.map((n) => `${name(n)} ${b.retries[n] ?? 0}회`).join(', ')})`);
  return parts.length ? parts.join(' · ') : '구조 변경 없음';
}

async function defaultCallLLM(prompt: string): Promise<string> {
  const [{ PROVIDERS, streamLLM }, { getUserConfig }, { graphGrowthLlmOptions }] = await Promise.all([
    import('../llm.js'), import('../user-config.js'), import('../graph-runner/graph-grow-llm.js'),
  ]);
  const selected = graphGrowthLlmOptions(getUserConfig());
  return streamLLM([{ role: 'user', content: prompt }], () => {}, {
    ...(selected.model ? { model: selected.model, provider: PROVIDERS[selected.provider!] } : {}),
    reasoningEffort: 'low',
  });
}

function buildPrompt(input: {
  req: GraphWizardRequest; kind: GraphKind; id: string; base?: TemplateEntry; templates: readonly TemplateEntry[];
  previous?: { yaml: string; issues: string[] };
  evidence?: string;
}): string {
  const { req, kind, id, base, templates, previous, evidence } = input;
  const kinds = listNodeKinds(kind).map((k) => k.kind).join(', ');
  const editing = typeof req.currentYaml === 'string' && req.currentYaml.trim() !== '';
  const lines: string[] = [
    '너는 엘라누스 «그래프 마법사»다. 사용자의 말을 실행 그래프 YAML 로 짓는다.',
    kind === 'harness' ? harnessRules(kinds) : workflowRules(kinds),
    // GRAPH-NODE-KIND-CATALOG: the short catalog (when to use each kind) — the schema above still decides what this wizard emits.
    ...(kind === 'harness' ? [nodeKindBrief()].filter(Boolean).map((brief) => `노드 종류 카탈로그(참고 · 위 스키마가 허용한 것만 쓴다):\n${brief}`) : []),
    `- ${kind === 'harness' ? 'graph_id' : 'name'} 는 정확히 "${id}" 로 쓴다.`,
    '- 노드 id 는 사용자의 업무 단계를 드러내는 짧은 영문 kebab-case(예: collect-news, summarize, send-telegram). 단계 수는 3~10개.',
    '- 사용자가 말한 것만 짓는다. 승인(hitl)·품질 판정(check)·재시도·알림은 사용자가 말했을 때만 넣는다 — 예외는 PR 머지·결제·공개 게시(외부 공개) 앞의 승인뿐이다. 텔레그램 발송·나에게 알림 앞에는 말하지 않은 승인을 넣지 마라.',
    '',
    '예시(사용자가 «품질을 보고, 내가 승인하면 보내»라고 «말했을 때»의 모양 — 말하지 않은 단계는 넣지 않는다):',
    '```yaml', kind === 'harness' ? HARNESS_EXAMPLE.trim() : WORKFLOW_EXAMPLE.trim(), '```',
  ];
  if (kind === 'harness' && !editing) {
    lines.push('', '기존 템플릿 목록(id — 설명):', ...templates.filter((t) => t.runnable).slice(0, 30).map((t) => `- ${t.id} — ${t.description}`));
    if (base) {
      lines.push('', `가장 가까운 템플릿(${base.id}) — 구조를 참고하라:`, '```yaml', base.text.trim(), '```');
      if (base.recipes) lines.push('', `같은 템플릿의 recipes.yaml — 같은 단계의 명령·타임아웃·승인 문구를 그대로 재사용하라:`, '```yaml', base.recipes.trim(), '```');
    }
  }
  if (req.history?.length) {
    lines.push('', '지금까지의 대화:', ...req.history.slice(-10).map((t) => `${t.role === 'user' ? '사용자' : '마법사'}: ${t.text.slice(0, 500)}`));
  }
  if (req.missionBase) {
    lines.push('', '미션 조합: 기존 graphs/work 표준 조합의 동사 단위(subgraph call: verb-…@정수판)와 끝 gate 만 사용한다.',
      'cmd·새 권한·외부 효과를 추가하지 마라. merge 앞에는 gate·freeze-check·review 가 모든 경로에서 먼저 와야 한다.',
      `표준 조합 ${req.missionBase.id}:`, '```yaml', req.missionBase.text.trim(), '```');
  }
  if (editing) {
    lines.push('', '지금 그래프(이것을 고친다 — 바뀌지 않는 노드의 id 는 그대로 둔다):', '```yaml', req.currentYaml!.trim(), '```',
      '', `사용자의 수정 지시: ${req.prompt}`,
      '최소 변경 규칙: 지시가 요구하는 노드·간선만 더하거나 바꾼다. 나머지 노드 줄(id·kind·recipe·주석)과 간선은 글자 그대로 둔다. id 를 바꾸지 마라. loop.title·description 은 바뀐 내용만 반영한다.',
      '고친 «전체» YAML 을 돌려준다.');
  } else {
    lines.push('', `사용자의 말: ${req.prompt}`);
  }
  if (evidence) lines.push('', '선택한 설치 팩의 검색 근거:', evidence,
    `지식(RAG) 노드를 cmd 단계로 넣고 # 지식 검색 | knowledge-rag | ${req.packId} 주석을 붙인다. 다음 산출 단계는 이 노드의 근거를 사용한다. 실행 입력 input.query 가 있으면 질문으로 검색하고 없으면 설치 팩 전체 색인에서 가져온다. 근거에 없는 사실을 만들지 마라.`);
  if (previous) {
    lines.push('', '직전 시도가 검증에 실패했다. 아래 문제를 «전부» 고쳐 전체 YAML 을 다시 써라:', ...previous.issues.map((i) => `- ${i}`),
      '직전 YAML:', '```yaml', previous.yaml.trim(), '```');
  }
  lines.push('', '출력 형식(이 순서 · 다른 설명 금지):',
    ...(editing || kind !== 'harness' ? [] : ['BASE: <참고한 템플릿 id 또는 none>']),
    'SLUG: <이 그래프를 나타내는 영문 kebab-case 2~4 낱말>',
    'SUMMARY: <무엇을 만들었/바꿨는지 한국어 한 줄 — 예: 노드 2개 추가: 요약 → 텔레그램 발송 · 간선 2개>',
    '```yaml', '<전체 YAML>', '```');
  return lines.join('\n');
}

export async function generateGraphFromPrompt(req: GraphWizardRequest, deps: GraphWizardDeps = {}): Promise<GraphWizardResult> {
  const kind: GraphKind = req.kind === 'workflow' ? 'workflow' : 'harness';
  const prompt = typeof req.prompt === 'string' ? req.prompt.trim() : '';
  if (!prompt) throw new GraphWizardInputError('prompt is required');
  if (req.format === 'graph-v2') {
    const schema = readFileSync(join(import.meta.dir, '../../graphs/_schema/graph.v2.schema.yaml'), 'utf8');
    const text = await (deps.callLLM ?? defaultCallLLM)([
      'Return a complete graph YAML v2 document in a yaml code fence, using only the canonical schema below.',
      schema,
      ...(req.currentYaml ? ['Current graph:', req.currentYaml] : []),
      prompt,
    ].join('\n'));
    return { ok: true, id: '', yaml: extractYaml(text), issues: [], attempts: 1, summary: '' };
  }
  if (req.packId !== undefined && kind !== 'harness') throw new GraphWizardInputError('pack selection requires a harness graph');
  let evidence: string | undefined;
  if (req.packId !== undefined) {
    if (!parsePackIdString(req.packId) || !wizardInstalledPacks(deps).some(pack => pack.id === req.packId))
      throw new GraphWizardInputError(`pack not installed: ${req.packId}`);
    const cards = (deps.searchPack ?? queryInstalledPack)(req.packId, prompt);
    if (!cards.length) throw new GraphWizardInputError(`no knowledge found in ${req.packId} for: ${prompt}`);
    evidence = cards.slice(0, 5).map(card => `[${card.ref}] ${card.title}: ${card.body.slice(0, 1200)}`).join('\n');
  }
  const editing = typeof req.currentYaml === 'string' && req.currentYaml.trim() !== '';
  const graphsDir = deps.graphsDir ?? defaultGraphsDir();
  const templates = kind === 'harness' ? listWizardTemplates(graphsDir) : [];
  const pick = kind === 'harness' && !editing ? pickBaseTemplate(prompt, templates) : undefined;
  const keywordBase = pick?.template;
  let baseReason = pick?.reason;
  const taken = deps.existingIds?.() ?? existingGraphIds([graphsDir, join((await import('../autopilot/state-paths.js')).elanousStateRoot(), 'graphs')]);
  // 편집이면 지금 그래프의 id 를 지킨다 — 캔버스와 저장 경로가 그 id 를 쥐고 있다.
  const currentId = editing ? graphIdOf(req.currentYaml!) : undefined;
  // 편집인데 id 를 지킬 수 없으면(없음·형식 밖) 새 id 로 바꿔 «다른 그래프»를 돌려주지 않고 거절한다.
  if (editing && !(currentId && GRAPH_ID.test(currentId))) {
    debug.log('graph.wizard', 'rejected', { reason: 'current-id-invalid', kind });
    throw new GraphWizardInputError(`currentYaml has no valid ${kind === 'harness' ? 'graph_id' : 'name'} ([a-z0-9-])`);
  }
  let id = editing ? currentId! : wizardGraphId(prompt, undefined, taken);
  const callLLM = deps.callLLM ?? defaultCallLLM;
  const maxAttempts = Math.max(1, deps.maxAttempts ?? GRAPH_WIZARD_MAX_ATTEMPTS);
  let base = req.missionBase?.id ?? keywordBase?.id;
  let yaml = '';
  let issues: string[] = [];
  let llmSummary: string | undefined;
  let attempts = 0;
  let steps: Record<string, WizardNodeStep> = {};
  let recipes: string | undefined;
  let dryRun: { status: string; path: string[] } | undefined;
  const startedAt = Date.now();
  debug.log('graph.wizard', 'start', { kind, editing, base, id, prompt: prompt.slice(0, 300), historyTurns: req.history?.length ?? 0 });
  for (attempts = 1; attempts <= maxAttempts; attempts += 1) {
    let text: string;
    try {
      text = await callLLM(buildPrompt({ req: { ...req, prompt }, kind, id, base: keywordBase, templates, evidence,
        ...(attempts > 1 ? { previous: { yaml, issues } } : {}) }));
    } catch (error) {
      debug.log('graph.wizard', 'error', { id, kind, attempt: attempts, base, message: error instanceof Error ? error.message : String(error) });
      throw error;
    }
    if (attempts === 1 && !editing) {
      const picked = lineValue(text, 'BASE');
      if (!req.missionBase && picked && picked !== base && templates.some((t) => t.id === picked)) { base = picked; baseReason = `LLM 재선택 (키워드 후보 ${keywordBase?.id ?? '-'})`; }
      const slug = lineValue(text, 'SLUG');
      if (slug && !currentId) id = wizardGraphId(prompt, slug, taken);
    }
    llmSummary = lineValue(text, 'SUMMARY') ?? llmSummary;
    yaml = forceId(extractYaml(text), kind, id);
    try { issues = validateWizardYaml(kind, yaml); }
    catch (error) { issues = [`검증 실패: ${error instanceof Error ? error.message : String(error)}`]; }
    steps = kind === 'harness' ? parseNodeAnnotations(yaml) : {};
    if (req.packId && issues.length === 0) {
      const raw = parseYaml(yaml) as { nodes?: Array<{ node_id: string; recipe: string }>; edges?: Array<{ from: string; map?: Record<string, string> }> };
      const rag = (raw.nodes ?? []).find(node => node.recipe.startsWith('cmd:') && steps[node.node_id]?.step === 'knowledge-rag' && steps[node.node_id]?.arg === req.packId);
      if (!rag || !(raw.edges ?? []).some(edge => edge.from === rag.node_id &&
        typeof edge.map?.ok === 'string' && !['done', 'failed'].includes(edge.map.ok) &&
        (raw.nodes ?? []).some(node => node.node_id === edge.map!.ok && node.recipe.startsWith('cmd:'))))
        issues.push(`선택한 팩 ${req.packId} 의 knowledge-rag 노드를 산출 단계에 연결하라`);
    }
    recipes = undefined;
    dryRun = undefined;
    if (kind === 'harness' && issues.length === 0) {
      if (!req.missionBase) issues = stepIssues(yaml, steps);
      const nodes = ((parseYaml(yaml) as { nodes?: Array<{ node_id?: unknown; recipe?: unknown }> }).nodes ?? [])
        .map((n) => ({ nodeId: String(n.node_id), recipe: typeof n.recipe === 'string' ? n.recipe : '' }));
      if (!req.missionBase) {
        recipes = recipesYamlFor(nodes, steps);
        const walked = await dryRunWizardGraph(yaml, recipes);
        dryRun = { status: walked.status, path: walked.path };
        if (walked.status !== 'done') issues.push(`graph run --dry-run: ${walked.status}${walked.error ? ` — ${walked.error}` : ''} (경로 ${walked.path.join(' → ')})`);
      }
    }
    debug.log('graph.wizard', 'attempt', { id, attempt: attempts, base, ok: issues.length === 0, issues: issues.slice(0, 10) });
    if (issues.length === 0) break;
  }
  attempts = Math.min(attempts, maxAttempts);
  const ok = issues.length === 0;
  // «선형 사슬» 냄새(SW-GRAPH-SMELL) — 경고만, 생성 실패가 아니다. 값어치 신호가 둘 이하면 칸 내리기·유닛 끼우기를 제안한다.
  const warnings: string[] = [];
  if (kind === 'harness' && ok) {
    const loaded = loadGraphShapePolicy();
    if (loaded.policy) {
      for (const warning of lintGraphShape(yaml, loaded.policy).warnings) warnings.push(`graph-shape: ${warning.code}${warning.nodeId ? ` (${warning.nodeId})` : ''} — ${warning.message}`);
    } else {
      warnings.push(...loaded.errors.map(error => `graph-shape: policy error — ${error}`));
    }
    const signals = graphSignals(yaml);
    if (signals.total <= 1) warnings.push(`smell: linear-chain — G 신호 ${signals.total} · 칸 내리기(스킬 사슬) 또는 유닛 끼우기(unit-verify = G1·G2 · 승인 노드 = G3) 제안`);
  }
  const counted = summarizeChange(kind, editing ? req.currentYaml : undefined, yaml);
  const summary = llmSummary ? `${llmSummary} (${counted})` : counted;
  debug.log('graph.wizard', ok ? 'validated' : 'failed', { id, kind, base, attempts, editing, issues: issues.slice(0, 10), summary, dryRun: dryRun?.status, ms: Date.now() - startedAt });
  const labels = Object.fromEntries(Object.entries(steps).filter(([, v]) => v.label).map(([k, v]) => [k, v.label!]));
  return { ok, id, yaml, ...(base ? { base } : {}), ...(base && baseReason ? { baseReason } : {}), issues, attempts, summary, labels, steps, ...(recipes ? { recipes } : {}), ...(dryRun ? { dryRun } : {}), ...(warnings.length ? { warnings } : {}) };
}

/** v1 이름 유지 — 생성 YAML 의 노드 주석(단계·인자)으로 실제 recipes.yaml 을 낸다(v1 의 «미구현» 자리표시를 대체). */
export function stubRecipesFor(yaml: string): string {
  const raw = parseYaml(yaml) as { nodes?: Array<{ node_id?: unknown; recipe?: unknown }> };
  const nodes = (raw.nodes ?? []).map((n) => ({ nodeId: String(n.node_id), recipe: typeof n.recipe === 'string' ? n.recipe : '' }));
  return recipesYamlFor(nodes, parseNodeAnnotations(yaml));
}
