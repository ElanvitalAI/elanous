// CANVAS-NODE-BODY-BRAIN (0.4.12 · 내부 문서 `WORKFLOW-CANVAS` §6 «노드 몸/두뇌 폼») — the node inspector's
// «몸·두뇌» fold as a pure model (no DOM).
//
// S: a weave node runs on some body (a host role) with some brain (a model ⊕ effort), but the inspector showed neither —
//    the person could not tell whether a node pinned its own brain, took its Elan's, or left it to the pace router.
// C: the value has one home (the node's `with:` in graph.yaml v2 — YAML is canon), the same three words the hire wizard writes
//    (agent.yaml v3 `ports.body.role` · `ports.brain.{model,effort}` — src/loop-agent/v3/agent-ports.ts), and Auto means
//    «key omitted». The canvas must never guess a model or name a host.
// Q: one function that says, per field, the value in force, which layer it came from (node → Elan → policy), and — for an
//    Auto brain — what the pace router (the brain door, src/kit/brain-door) picked and its one-line «why»?
// A: `resolveNodeBodyBrain(...)` reads; `setNodeBodyBrain(...)` writes the person's pick into `with:` (Auto = key removed,
//    an empty `with:` is dropped). The router answer is passed in — absent (no door reachable) = «Auto (정책 기본)» with no
//    model named (E1). This file holds no model id and no host name: every model shown comes from the node, the Elan or the
//    router's answer.
//
// 세 얼굴: 관측 = every field carries `from` (node · elan · policy) and the Auto brain carries the router's `why` /
//          판단 근거 = the node's `with:` ⊕ the Elan's agent.yaml ports ⊕ the policy default ⊕ the brain door answer /
//          수복과 인계 = a malformed `with:` value is ignored (inherited) and reported in `issues`, never written back.

export const NODE_EFFORTS = ['low', 'medium', 'high'] as const;
export type NodeEffort = (typeof NODE_EFFORTS)[number];
export type BodyBrainLayer = 'node' | 'elan' | 'policy';

/** The node's own pick, as `with:` carries it (agent.yaml v3 ports shape). Absent key = Auto. */
export interface NodeBodyBrainWith {
  readonly body?: { readonly role: string };
  readonly brain?: { readonly model?: string; readonly effort?: NodeEffort };
}

/** The Elan the node belongs to — its agent.yaml v3 `ports` (only body · brain matter here). */
export interface ElanPortsLike {
  readonly id?: string;
  readonly body?: { readonly role: string };
  readonly brain?: { readonly model?: string; readonly effort?: NodeEffort };
}

/** The policy default (graphs/policies — a role name and an effort word only, never a model or a host). */
export interface BodyBrainPolicy {
  readonly body?: { readonly role: string };
  readonly effort?: NodeEffort;
}

/** The pace router's answer for this node's role (the brain door `BrainChoice` shape, narrowed to what the fold shows). */
export type RoutedBrain =
  | { readonly ok: true; readonly id: string; readonly why: string }
  | { readonly ok: false; readonly refused: string };

export interface BodyBrainField<V> {
  /** The value in force; null = Auto (nothing pinned anywhere). */
  readonly value: V | null;
  readonly from: BodyBrainLayer;
  /** The inspector line: «역할 build» · «Auto (정책 기본)» · «Auto → <routed id>». */
  readonly label: string;
  /** «노드» · «엘란에서 받음» · «정책 기본». */
  readonly inherited: string;
}

export interface NodeBodyBrainView {
  readonly body: BodyBrainField<string>;
  readonly brain: BodyBrainField<string> & {
    /** Auto brain only: the pace router's pick (its own id), or null when the router gave none. */
    readonly routed: string | null;
    /** One line: the router's «why», its refusal, or the plain reason no router answered. */
    readonly why: string | null;
  };
  readonly effort: BodyBrainField<NodeEffort>;
  /** Values found in `with:` that were not usable (they are ignored, never rewritten). */
  readonly issues: readonly string[];
}

const LAYER_LABEL: Record<BodyBrainLayer, string> = { node: '노드', elan: '엘란에서 받음', policy: '정책 기본' };
export const AUTO_POLICY_LABEL = 'Auto (정책 기본)';
export const ROUTER_ABSENT_WHY = '페이스 라우터 응답 없음 — 정책 기본으로 고른다';

const ROLE_RE = /^[a-z][a-z0-9_-]{0,63}$/u;
const MODEL_RE = /^[a-z0-9][a-z0-9:_./-]{0,127}$/iu;
const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const isEffort = (v: unknown): v is NodeEffort => typeof v === 'string' && (NODE_EFFORTS as readonly string[]).includes(v);

/** Pure: read `with:` body/brain off a node record (v1 workflow node or v2 graph node) — unusable values go to `issues`. */
export function readNodeWith(node: Record<string, unknown> | null | undefined): { with: NodeBodyBrainWith; issues: string[] } {
  const issues: string[] = [];
  const w = node?.with;
  if (w === undefined || w === null) return { with: {}, issues };
  if (!isObj(w)) return { with: {}, issues: ['with: 맵이 아니다 — 무시하고 상속'] };
  const out: { body?: NodeBodyBrainWith['body']; brain?: { model?: string; effort?: NodeEffort } } = {};
  if (w.body !== undefined) {
    const role = isObj(w.body) ? w.body.role : undefined;
    if (typeof role === 'string' && ROLE_RE.test(role)) out.body = { role };
    else issues.push('with.body.role 이 역할 이름이 아니다 — 무시하고 상속');
  }
  if (w.brain !== undefined) {
    if (!isObj(w.brain)) issues.push('with.brain 이 맵이 아니다 — 무시하고 상속');
    else {
      const brain: { model?: string; effort?: NodeEffort } = {};
      if (w.brain.model !== undefined) {
        if (typeof w.brain.model === 'string' && MODEL_RE.test(w.brain.model)) brain.model = w.brain.model;
        else issues.push('with.brain.model 이 카탈로그 id 꼴이 아니다 — 무시하고 상속');
      }
      if (w.brain.effort !== undefined) {
        if (isEffort(w.brain.effort)) brain.effort = w.brain.effort;
        else issues.push(`with.brain.effort 는 ${NODE_EFFORTS.join('|')} — 무시하고 상속`);
      }
      if (brain.model || brain.effort) out.brain = brain;
    }
  }
  return { with: out, issues };
}

function field<V>(value: V | null, from: BodyBrainLayer, label: string): BodyBrainField<V> {
  return { value, from, label, inherited: LAYER_LABEL[from] };
}

/** Pure: the inspector fold — per field the value in force and its layer (node → Elan → policy); an Auto brain shows the
 *  router's pick and «why». `routed` undefined/null = no router answer → «Auto (정책 기본)» and no model (E1). */
export function resolveNodeBodyBrain(input: {
  readonly node: Record<string, unknown> | null | undefined;
  readonly elan?: ElanPortsLike | null;
  readonly policy?: BodyBrainPolicy | null;
  readonly routed?: RoutedBrain | null;
  /** Why no router answer came (the feed's `routedWhy`) — replaces the generic «no answer» line. */
  readonly routerAbsentWhy?: string | null;
}): NodeBodyBrainView {
  const { with: w, issues } = readNodeWith(input.node);
  const elan = input.elan ?? null;
  const policy = input.policy ?? null;

  const body = w.body ? field(w.body.role, 'node', `역할 ${w.body.role}`)
    : elan?.body ? field(elan.body.role, 'elan', `역할 ${elan.body.role}`)
      : policy?.body ? field(policy.body.role, 'policy', `역할 ${policy.body.role}`)
        : field<string>(null, 'policy', AUTO_POLICY_LABEL);

  const effort = w.brain?.effort ? field<NodeEffort>(w.brain.effort, 'node', w.brain.effort)
    : elan?.brain?.effort ? field<NodeEffort>(elan.brain.effort, 'elan', elan.brain.effort)
      : policy?.effort ? field<NodeEffort>(policy.effort, 'policy', policy.effort)
        : field<NodeEffort>(null, 'policy', AUTO_POLICY_LABEL);

  const pinned = w.brain?.model ? { model: w.brain.model, from: 'node' as const }
    : elan?.brain?.model ? { model: elan.brain.model, from: 'elan' as const } : null;
  let brain: NodeBodyBrainView['brain'];
  if (pinned) brain = { ...field(pinned.model, pinned.from, pinned.model), routed: null, why: null };
  else {
    const r = input.routed ?? null;
    if (r && r.ok) brain = { ...field<string>(null, 'policy', `Auto → ${r.id}`), routed: r.id, why: oneLine(r.why) };
    else brain = { ...field<string>(null, 'policy', AUTO_POLICY_LABEL), routed: null, why: r ? oneLine(r.refused) : oneLine(input.routerAbsentWhy ?? ROUTER_ABSENT_WHY) };
  }
  return { body, brain, effort, issues };
}

function oneLine(text: string): string {
  const line = text.replace(/\s+/gu, ' ').trim();
  return line.length > 140 ? `${line.slice(0, 139)}…` : line;
}

/** The daemon's answer (GET /v1/brain/choices · src/nexus/api/brain-choices-api.ts). */
export interface BrainChoicesFeed {
  readonly roles: readonly string[];
  readonly models: readonly string[];
  readonly brainRoles: readonly string[];
  readonly role: string | null;
  readonly routed: RoutedBrain | null;
  readonly routedWhy: string | null;
}

/** Pure: what the fold offers — the caller's context wins field by field; the daemon feed fills the rest. Neither present =
 *  Auto only (no list is invented). */
export function mergeBodyBrainChoices(
  context: { roles?: readonly string[]; models?: readonly string[]; routed?: RoutedBrain | null } | undefined,
  feed: BrainChoicesFeed | null,
): { roles: readonly string[]; models: readonly string[]; routed: RoutedBrain | null | undefined; routerAbsentWhy: string | null } {
  return {
    roles: context?.roles ?? feed?.roles ?? [],
    models: context?.models ?? feed?.models ?? [],
    routed: context?.routed !== undefined ? context.routed : feed ? feed.routed : undefined,
    routerAbsentWhy: context?.routed !== undefined ? null : feed?.routedWhy ?? null,
  };
}

/** The person's pick in the fold. 'auto' (or absent) = the key is removed from `with:`. */
export interface BodyBrainChoice {
  readonly body?: 'auto' | { readonly role: string };
  readonly model?: 'auto' | string;
  readonly effort?: 'auto' | NodeEffort;
}

/** Pure: write the choice into the node's `with:` (a new node record — the input is not mutated). Only the keys named in
 *  `choice` change (sibling keys under `with` · `with.body` · `with.brain` stay); Auto removes its key; an emptied
 *  `body`/`brain`/`with` is dropped so an all-Auto node stays byte-quiet. A non-map `with:` is refused (throws). */
export function setNodeBodyBrain<N extends Record<string, unknown>>(node: N, choice: BodyBrainChoice): N {
  // A `with:` (or its body/brain) that is not a map is refused, not replaced — the person's YAML stays as written.
  if (node.with !== undefined && node.with !== null && !isObj(node.with)) throw new Error('with: 가 맵이 아니다 — YAML 에서 먼저 고친다');
  const prev = isObj(node.with) ? { ...node.with } : {};
  const next: Record<string, unknown> = { ...prev };
  if (choice.body !== undefined) {
    if (prev.body !== undefined && !isObj(prev.body)) throw new Error('with.body 가 맵이 아니다 — YAML 에서 먼저 고친다');
    const body: Record<string, unknown> = isObj(prev.body) ? { ...prev.body } : {};
    if (choice.body === 'auto') delete body.role;
    else {
      if (!ROLE_RE.test(choice.body.role)) throw new Error(`몸은 역할 이름만 (${choice.body.role})`);
      body.role = choice.body.role;
    }
    if (Object.keys(body).length) next.body = body; else delete next.body;
  }
  if (choice.model !== undefined || choice.effort !== undefined) {
    if (prev.brain !== undefined && !isObj(prev.brain)) throw new Error('with.brain 이 맵이 아니다 — YAML 에서 먼저 고친다');
    const brain: Record<string, unknown> = isObj(prev.brain) ? { ...prev.brain } : {};
    if (choice.model !== undefined) {
      if (choice.model === 'auto') delete brain.model;
      else {
        if (!MODEL_RE.test(choice.model)) throw new Error(`두뇌는 카탈로그 id 만 (${choice.model})`);
        brain.model = choice.model;
      }
    }
    if (choice.effort !== undefined) {
      if (choice.effort === 'auto') delete brain.effort;
      else if (isEffort(choice.effort)) brain.effort = choice.effort;
      else throw new Error(`effort 는 ${NODE_EFFORTS.join('|')}`);
    }
    if (Object.keys(brain).length) next.brain = brain; else delete next.brain;
  }
  const out: Record<string, unknown> = { ...node };
  if (Object.keys(next).length) out.with = next; else delete out.with;
  return out as N;
}
