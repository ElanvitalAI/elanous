// RUNNER-SPLIT-HANDLER-CALL (0.4.12 P1 · G5 mechanical split from src/graph-runner/runner.ts):
// Capability contract validation, recipe parsing (`recipesFor`), node recipe resolution
// (`roleCommand`, `resolveNodeRecipe`), and approval message rendering extracted with zero behavior change.
import { dirname, join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { GraphNodeSpec } from '../../self-implement/graph-yaml.js';
import { capabilityNameFromRecipe, isCapabilityRecipe } from '../capabilities.js';
import type { GraphManifestDeclaration } from '../graph-manifest-loader.js';
import { parseMainThreadRecipe } from '../main-thread.js';
import { parsePromptOutputSpec, type PromptOutputSpec } from '../prompt-output.js';

/** MAIN-THREAD-BUDGET: `main_thread` = the node's main-thread budget — past budget_ms the command becomes a sub-thread (main-thread.ts). */
export type CommandRecipe = { command: string; dry_run_command?: string; timeout_ms?: number; main_thread?: { budget_ms: number; sub_timeout_ms: number; start_next?: boolean } };
/** GRAPH-LLM-JSON-OUTPUT — `output` declares the reply JSON (prompt-output.ts); without it the reply is stored as text. */
export type PromptRecipe = { prompt: string; output?: PromptOutputSpec; llmRoute?: string };
/** In-process recipe. Nodes call it as `handler:<name>`; it must not be rejected while parsing sibling command recipes. */
export type HandlerRecipe = { handler: string; timeout_ms?: number };
export type Recipe = CommandRecipe | PromptRecipe | HandlerRecipe | ({ approval: string; irreversible?: boolean } & Partial<CommandRecipe>);

export function requiredContractForNode(node: GraphNodeSpec): string | undefined {
  if (node.requires !== undefined) {
    if (node.kind !== 'capability') throw new Error(`requires is only valid on capability nodes: ${node.nodeId}`);
    if (node.recipe !== 'none') throw new Error(`contract capability node must not name a provider recipe: ${node.nodeId}`);
    if (!/^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*@[1-9]\d*$/.test(node.requires))
      throw new Error(`invalid capability contract id for ${node.nodeId}: ${node.requires}`);
    return node.requires;
  }
  if (node.kind === 'capability') {
    if (!isCapabilityRecipe(node.recipe)) throw new Error(`capability node requires a contract id or legacy cap:<name> recipe: ${node.nodeId}`);
    if (!capabilityNameFromRecipe(node.recipe)) throw new Error(`unknown graph capability for ${node.nodeId}: ${node.recipe.slice(4)}`);
  } else if (isCapabilityRecipe(node.recipe)) {
    throw new Error(`cap:<name> recipe requires kind capability: ${node.nodeId}`);
  }
  return undefined;
}

/** 접두 없는 recipe 가 카탈로그 역할이고, 그래프 옆 recipes.yaml 에 같은 키의 `{ command }` 가 있을 때만 cmd 처럼 실행한다. */
export function roleCommand(recipe: string, recipes: Record<string, Recipe>, catalogRoles: ReadonlySet<string>): CommandRecipe | undefined {
  if (!recipe || recipe === 'none' || recipe.includes(':') || !catalogRoles.has(recipe)) return undefined;
  const entry = recipes[recipe];
  // An entry that carries an approval only runs through `approval:` — never as a bare command.
  return entry && 'command' in entry && !('approval' in entry) && typeof entry.command === 'string' ? { command: entry.command,
    ...(entry.dry_run_command ? { dry_run_command: entry.dry_run_command } : {}),
    ...(entry.timeout_ms !== undefined ? { timeout_ms: entry.timeout_ms } : {}),
    ...('main_thread' in entry && entry.main_thread ? { main_thread: entry.main_thread } : {}) } : undefined;
}

export function resolveNodeRecipe(
  node: GraphNodeSpec,
  recipes: Record<string, Recipe>,
  catalogRoles: ReadonlySet<string>,
  manifest?: GraphManifestDeclaration | null,
): { command?: CommandRecipe; prompt?: PromptRecipe; approval?: { approval: string; irreversible?: boolean } } {
  if (node.recipe.startsWith('hitl:')) {
    if (node.kind !== 'hitl' || !manifest?.hitl.includes(node.nodeId) || !/^hitl:[a-z][a-z0-9-]*$/.test(node.recipe)) return {};
    const input = node.input && typeof node.input === 'object' && !Array.isArray(node.input)
      ? node.input as Record<string, unknown> : undefined;
    if (input?.approval !== undefined && (typeof input.approval !== 'string' || !input.approval.trim()))
      throw new Error(`invalid HITL approval prompt: ${node.nodeId}`);
    const prompt = typeof input?.approval === 'string'
      ? input.approval : `Approve graph action ${node.recipe.slice('hitl:'.length)}?`;
    const choices = node.hitl && node.hitl.options.length >= 2
      ? ` Choose one graph option: ${node.hitl.options.map(option => `${option.key} → ${option.exit}${option.default ? ' (default)' : ''}`).join(', ')}` : '';
    return { approval: { approval: prompt + choices } };
  }
  if (node.kind === 'hitl' && node.hitl && node.hitl.options.length >= 2) {
    const choices = node.hitl.options.map(option => `${option.key} → ${option.exit}${option.default ? ' (default)' : ''}`).join(', ');
    const input = node.input && typeof node.input === 'object' && !Array.isArray(node.input)
      ? node.input as Record<string, unknown> : undefined;
    // Preserve a declared approval recipe's question and command for every option count.
    const entry = node.recipe.startsWith('approval:') ? recipes[node.recipe.slice(9)] : undefined;
    const approvalEntry = entry && 'approval' in entry ? entry : undefined;
    const prompt = typeof input?.approval === 'string' && input.approval.trim() ? input.approval
      : approvalEntry?.approval.trim() ? approvalEntry.approval : 'Choose one graph option:';
    return { approval: { approval: `${prompt} ${choices}` },
      ...(approvalEntry && typeof approvalEntry.command === 'string' ? { command: { command: approvalEntry.command,
        ...(approvalEntry.dry_run_command ? { dry_run_command: approvalEntry.dry_run_command } : {}),
        ...(approvalEntry.timeout_ms !== undefined ? { timeout_ms: approvalEntry.timeout_ms } : {}) } } : {}) };
  }
  if (node.recipe === 'none') return {};
  if (node.recipe === 'cmd:gate-repair' && /^gate-repair-[a-f0-9]{12}$/.test(node.nodeId))
    return { command: { command: 'bun scripts/release-loop/gate-repair-node.ts', timeout_ms: 30 * 60 * 1_000 } }; // 출처: src/graph-runner/runner.ts mechanical split
  if (node.recipe === 'cmd:gate-image-repair' && /^gate-image-repair-[a-f0-9]{12}$/.test(node.nodeId))
    return { command: { command: 'bun scripts/release-loop/gate-image-repair-node.ts', timeout_ms: 30 * 60 * 1_000 } }; // 출처: src/graph-runner/runner.ts mechanical split
  if (node.kind === 'prompt' && node.recipe.startsWith('prompt:')) {
    const entry = recipes[node.recipe.slice('prompt:'.length)];
    return entry && 'prompt' in entry ? { prompt: entry } : {};
  }
  if (node.recipe.startsWith('cmd:')) {
    const id = node.recipe.slice(4);
    const entry = recipes[id];
    return entry && 'command' in entry && !('approval' in entry) && typeof entry.command === 'string' ? { command: { command: entry.command,
      ...(entry.dry_run_command ? { dry_run_command: entry.dry_run_command } : {}),
      ...(entry.timeout_ms !== undefined ? { timeout_ms: entry.timeout_ms } : {}),
      ...(entry.main_thread ? { main_thread: entry.main_thread } : {}) } } : {};
  }
  if (node.recipe.startsWith('approval:')) {
    const id = node.recipe.slice(9);
    const entry = recipes[id];
    return entry && 'approval' in entry ? { approval: entry,
      ...('command' in entry && typeof entry.command === 'string' ? { command: { command: entry.command,
        ...(entry.dry_run_command ? { dry_run_command: entry.dry_run_command } : {}),
        ...(entry.timeout_ms !== undefined ? { timeout_ms: entry.timeout_ms } : {}) } } : {}) } : {};
  }
  const command = roleCommand(node.recipe, recipes, catalogRoles);
  return command ? { command } : {};
}

export function approvalMessage(template: string, input: unknown, releaseGraph: boolean): string {
  return template.replace(/\{\{input\.([A-Za-z][A-Za-z0-9_.-]*)\}\}/g, (_match, path: string) => {
    let value: unknown = input;
    for (const key of path.split('.')) {
      if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, key))
        throw new Error(`approval input.${path} is missing`);
      value = (value as Record<string, unknown>)[key];
    }
    if (releaseGraph && path === 'version' && (typeof value !== 'string' || !/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(value)))
      throw new Error('approval input.version must be a release version');
    const rendered = typeof value === 'string' ? value : JSON.stringify(value);
    if (!rendered || rendered.length > 8_192) throw new Error(`approval input.${path} is empty or too large`); // 출처: src/graph-runner/runner.ts mechanical split
    return rendered;
  });
}

export function recipesFor(path: string, recipeSource: string): Record<string, Recipe> {
  const file = join(dirname(path), 'recipes.yaml');
  const parsed: unknown = parseYaml(recipeSource);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`invalid recipes: ${file}`);
  const recipes: Record<string, Recipe> = Object.create(null);
  for (const [id, raw] of Object.entries(parsed)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`invalid recipe: ${id}`);
    const item = raw as Record<string, unknown>;
    if (Object.hasOwn(item, 'prompt')) {
      if (typeof item.prompt !== 'string' || !item.prompt.trim() || (item.llm_route !== undefined && (typeof item.llm_route !== 'string' || !/^[^:\s]+:[^:\s]+$/.test(item.llm_route))) ||
        Object.keys(item).some(key => !['prompt', 'output', 'llm_route'].includes(key))) throw new Error(`invalid recipe: ${id}`);
      const output = item.output === undefined ? undefined : parsePromptOutputSpec(item.output);
      if (typeof output === 'string') throw new Error(`invalid recipe: ${id}: ${output}`);
      recipes[id] = { prompt: item.prompt, ...(output ? { output } : {}), ...(typeof item.llm_route === 'string' ? { llmRoute: item.llm_route } : {}) };
    } else if (Object.hasOwn(item, 'approval')) {
      if (typeof item.approval !== 'string' || !item.approval.trim() ||
        (item.command !== undefined && (typeof item.command !== 'string' || !item.command.trim())) ||
        (item.timeout_ms !== undefined && (!Number.isSafeInteger(item.timeout_ms) || (item.timeout_ms as number) < 0)) ||
        (item.dry_run_command !== undefined && (typeof item.dry_run_command !== 'string' || !item.dry_run_command.trim())) ||
        (item.command === undefined && (item.timeout_ms !== undefined || item.dry_run_command !== undefined)) ||
        (item.irreversible !== undefined && typeof item.irreversible !== 'boolean') ||
        Object.keys(item).some(key => !['approval', 'command', 'dry_run_command', 'timeout_ms', 'irreversible'].includes(key))) throw new Error(`invalid recipe: ${id}`);
      recipes[id] = { approval: item.approval,
        ...(item.irreversible === undefined ? {} : { irreversible: item.irreversible as boolean }),
        ...(item.command === undefined ? {} : { command: item.command as string }),
        ...(item.dry_run_command === undefined ? {} : { dry_run_command: item.dry_run_command as string }),
        ...(item.timeout_ms === undefined ? {} : { timeout_ms: item.timeout_ms as number }) };
    } else if (Object.hasOwn(item, 'handler')) {
      if (typeof item.handler !== 'string' || !item.handler.trim() ||
        (item.timeout_ms !== undefined && (!Number.isSafeInteger(item.timeout_ms) || (item.timeout_ms as number) < 0)) ||
        Object.keys(item).some(key => !['handler', 'timeout_ms'].includes(key))) throw new Error(`invalid recipe: ${id}`);
      recipes[id] = { handler: item.handler,
        ...(item.timeout_ms === undefined ? {} : { timeout_ms: item.timeout_ms as number }) };
    } else {
      if (typeof item.command !== 'string' || !item.command.trim() ||
        (item.timeout_ms !== undefined && (!Number.isSafeInteger(item.timeout_ms) || (item.timeout_ms as number) < 0)) ||
        (item.dry_run_command !== undefined && (typeof item.dry_run_command !== 'string' || !item.dry_run_command.trim()))) {
        throw new Error(`invalid recipe: ${id}`);
      }
      const mainThread = parseMainThreadRecipe(item.main_thread, id);
      recipes[id] = { command: item.command,
        ...(item.dry_run_command === undefined ? {} : { dry_run_command: item.dry_run_command as string }),
        ...(item.timeout_ms === undefined ? {} : { timeout_ms: item.timeout_ms as number }),
        ...(mainThread ? { main_thread: mainThread } : {}) };
    }
  }
  return recipes;
}
