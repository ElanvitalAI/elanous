// CANVAS-NODE-BODY-BRAIN feed (0.4.12 · 내부 문서 `WORKFLOW-CANVAS` §6) — what the node inspector's «몸·두뇌» fold may
// offer and what Auto picks now, read-only.
//
// S: the fold (apps/pwa/src/components/workflows/NodeBodyBrainFold.tsx · #45426) shows body · brain · effort with inheritance
//    and an Auto «why», but its choices came only from its caller — no caller had them, so a person could not pick a new role
//    or brain and Auto never named the router's pick.
// C: every word already has one home — body roles = the world ledger's host-registry role axis (graphs/policies/
//    host-registry.yaml · hostRoleValues — never a host name) · brains = the LLM catalog's active route names (graphs/policies/
//    llm/catalog.yaml) · Auto = the brain door (src/kit/brain-door) answer «for this role, which brain now, and why». The door's
//    all-out card is a side effect; a GET must not raise it.
// Q: one GET that hands those three over without inventing any of them?
// A: GET /v1/brain/choices[?role=<brain-door role>] → { roles, models, brainRoles, role, routed }.
//    `role` absent or not a brain-door role → `routed: null` with `routedWhy` saying so (the fold shows «Auto (정책 기본)»).
//    The door is asked through a door whose card hook is off (no card from a read).
//
// 세 얼굴: 관측 = `elanous logs --category nexus.brain-choices` (served · role unknown · door refused) / 판단 근거 = host-registry.yaml
//          ⊕ catalog.yaml ⊕ brain-door.yaml ⊕ the door's facts / 수복과 인계 = an unreadable registry or catalog = an empty list
//          and a `problems` line (the fold then offers Auto only), never a guessed word.
import { hostRoleValues } from '../../loop-agent/v3/agent-ports.js';
import { loadLlmCatalog } from '../../kit/resource-facts/llm-catalog.js';
import { BrainDoor, liveDoorIo, loadBrainDoorPolicy, type BrainChoice } from '../../kit/brain-door/index.js';
import { debug } from '../../debug/log.js';
import { jsonResponse } from './json-response.js';

export const BRAIN_CHOICES_PATH = '/v1/brain/choices';

export type RoutedWire = { ok: true; id: string; why: string } | { ok: false; refused: string };

export interface BrainChoicesWire {
  readonly roles: readonly string[];
  readonly models: readonly string[];
  /** The brain-door roles a node may ask Auto for (brain-door.yaml `roles`). */
  readonly brainRoles: readonly string[];
  readonly role: string | null;
  readonly routed: RoutedWire | null;
  /** Why there is no routed answer (role absent · not a brain-door role · door policy unreadable). */
  readonly routedWhy: string | null;
  readonly problems: readonly string[];
}

export interface BrainChoicesDeps {
  readonly roles?: () => readonly string[] | null;
  readonly models?: () => readonly string[];
  readonly brainRoles?: () => readonly string[];
  readonly ask?: (role: string) => BrainChoice;
}

let readDoor: BrainDoor | null = null;
/** The live door with its card hook off: a read never raises the all-out card. */
function quietDoor(): BrainDoor {
  if (!readDoor) readDoor = new BrainDoor({ ...liveDoorIo(), card: undefined });
  return readDoor;
}

const liveDeps: Required<BrainChoicesDeps> = {
  roles: () => hostRoleValues(),
  models: () => loadLlmCatalog().models.filter((m) => m.status === 'active').flatMap((m) => m.routes.map((r) => r.name)),
  brainRoles: () => Object.keys(loadBrainDoorPolicy().policy?.roles ?? {}),
  ask: (role) => quietDoor().ask({ role }),
};

/** Pure over its deps: the choices payload. */
export function brainChoices(role: string | null, deps: BrainChoicesDeps = {}): BrainChoicesWire {
  const d = { ...liveDeps, ...deps };
  const problems: string[] = [];
  let roles: readonly string[] = [];
  try { roles = d.roles() ?? []; if (!roles.length) problems.push('host-registry role axis unreadable — body offers Auto only'); }
  catch (error) { problems.push(`host-registry: ${String(error).slice(0, 200)}`); }
  let models: readonly string[] = [];
  try { models = [...new Set(d.models())].sort(); } catch (error) { problems.push(`llm catalog: ${String(error).slice(0, 200)}`); }
  let brainRoles: readonly string[] = [];
  try { brainRoles = d.brainRoles(); } catch (error) { problems.push(`brain-door policy: ${String(error).slice(0, 200)}`); }
  let routed: RoutedWire | null = null;
  let routedWhy: string | null = null;
  if (!role) routedWhy = '두뇌 문 역할이 정해지지 않았다 — 정책 기본';
  else if (!brainRoles.includes(role)) routedWhy = `«${role}» 는 두뇌 문 역할이 아니다 — 정책 기본`;
  else {
    try {
      const c = d.ask(role);
      routed = c.ok ? { ok: true, id: c.id, why: c.why } : { ok: false, refused: c.refused };
    } catch (error) { routedWhy = `두뇌 문 응답 없음 — ${String(error).slice(0, 160)}`; }
  }
  return { roles, models, brainRoles, role, routed, routedWhy, problems };
}

/** GET /v1/brain/choices — the caller applies auth first. */
export function handleBrainChoices(req: Request, deps: BrainChoicesDeps = {}): Response {
  if (req.method !== 'GET') return jsonResponse({ error: 'method-not-allowed' }, 405);
  const role = new URL(req.url).searchParams.get('role')?.trim() || null;
  if (role !== null && !/^[a-z][a-z0-9_-]{0,63}$/u.test(role)) return jsonResponse({ error: 'bad-role' }, 400);
  const out = brainChoices(role, deps);
  debug.log('nexus.brain-choices', 'served', { role, roles: out.roles.length, models: out.models.length, routed: out.routed ? out.routed.ok : null, problems: out.problems.length });
  return jsonResponse(out);
}
