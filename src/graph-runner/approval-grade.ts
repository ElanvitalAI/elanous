import type { GraphNodeSpec, GraphEdgeSpec } from '../self-implement/graph-yaml.js';

export interface GradePolicy {
  readonly words: Readonly<Record<string, readonly string[]>>;
  /** Graph file inside this repository → the steps whose work has been read and can be undone. */
  readonly knownSteps: Readonly<Record<string, readonly string[]>>;
}
export type GradeRefusal = { nodeId: string; kind: string };

/** Match English words whole («sendMail», «send_mail» and «sending» match «send», «display» does not match «pay»); Korean terms match with any ending. */
export function dangerKind(policy: GradePolicy | null, ...texts: Array<string | undefined>): string | undefined {
  if (!policy) return 'policy-unavailable';
  const plain = texts.map(text => text?.replace(/([a-z0-9])([A-Z])/g, '$1 $2'));
  for (const [kind, words] of Object.entries(policy.words)) for (const word of words) {
    const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = /[가-힣]/.test(word) ? escaped : `(?<![a-z0-9])${escaped}(?:s|es|d|ed|ing)?(?![a-z0-9])`;
    if (plain.some(text => text && new RegExp(pattern, 'i').test(text))) return kind;
  }
  return undefined;
}

/** Is this yes one that cannot be taken back? Not said = it is. Words of money, secrets, sending or deleting in the question make it so whatever was declared. */
export const finalYes = (policy: GradePolicy | null, graphId: string, asked: { readonly nodeId: string; readonly message: string; readonly irreversible?: false }): boolean =>
  asked.irreversible !== false || !!dangerKind(policy, graphId, asked.nodeId, asked.message);

/** Follow every declared exit, stopping at the next approval. A step that runs anything is unknown work unless the policy names it for `graphFile`. */
export function gradeReachable(
  policy: GradePolicy | null, start: string, nodes: readonly GraphNodeSpec[], edges: readonly GraphEdgeSpec[],
  graphFile: string | undefined, resolve: (node: GraphNodeSpec) => { approval?: { approval?: string }; command?: { command: string }; prompt?: { prompt: string } },
  /** False for a step that was added or changed while running: it borrows a known name for other work. */
  authored: (node: GraphNodeSpec) => boolean = () => true,
): GradeRefusal | undefined {
  const known = new Set(graphFile === undefined ? [] : policy?.knownSteps[graphFile] ?? []);
  const todo = [start], seen = new Set<string>();
  while (todo.length) {
    const id = todo.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const node = nodes.find(candidate => candidate.nodeId === id);
    if (!node) return { nodeId: id, kind: 'unresolved' };
    let recipe: ReturnType<typeof resolve>;
    try { recipe = resolve(node); } catch { return { nodeId: id, kind: 'unresolved' }; }
    if (id !== start && recipe.approval) continue;
    const kind = dangerKind(policy, node.nodeId, node.recipe, node.requires, node.call, recipe.command?.command, recipe.prompt?.prompt,
      recipe.approval?.approval, node.input === undefined ? undefined : JSON.stringify(node.input))
      ?? (node.secrets && Object.keys(node.secrets).length ? 'secrets' : undefined);
    if (kind) return { nodeId: id, kind };
    const runs = node.call || node.requires || node.decision || recipe.command || recipe.prompt
      || !['gate', 'hitl'].includes(node.kind) || (node.recipe !== 'none' && !recipe.approval);
    if (runs && !(known.has(id) && authored(node))) return { nodeId: id, kind: 'unknown-step' };
    // An event this node may publish starts its subscribers without an edge.
    if (node.emits?.length) todo.push(...nodes.filter(item => item.subscribes?.length).map(item => item.nodeId));
    for (const edge of edges.filter(item => item.from === id)) {
      if (edge.to) todo.push(edge.to);
      todo.push(...Object.values(edge.map ?? {}), ...Object.values(edge.branches ?? {}).flat());
      if (edge.join) todo.push(edge.join);
      todo.push(...(edge.fallback ?? []).map(item => item.node));
    }
  }
  return undefined;
}
