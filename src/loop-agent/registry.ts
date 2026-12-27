// LOOP-AGENT v2 generic shell — body registry: card id → lazily loaded L1 body. A card without a registered body is listed
// («몸 없음») and refuses tick/voice — the card alone never acts.
import { loopDirectoryId } from './organ-id.js';
import type { AgentCard } from './card.js';
import type { AgentBody } from './runtime.js';

export interface BodyEnv { readonly stateRoot: string; readonly card: AgentCard }
export type BodyFactory = (env: BodyEnv) => AgentBody | Promise<AgentBody>;

interface Registration { readonly load: () => Promise<BodyFactory>; readonly actions: readonly string[] }
const BODIES = new Map<string, Registration>();
/** LOOP-AGENTS-AS-PLUGINS (대표 11-28 08:4x «신규 감독 = 플러그인»): a shared executor kind that IS a whole body — any agent.yaml
 *  whose body entry node is that kind runs it (no per-agent TS · no id here). src/loop-agent/v3/node-kinds.ts declares the kind. */
const KIND_BODIES = new Map<string, Registration>();

// Synchronous contract lint cannot instantiate a lazy body (its factory opens live ports).
// Native bodies exposing contract organs check their actual handler tables against these keys.
export const DSP_HANDLERS = [
  'assign', 'claim-for', 'unclaim', 'unassign', 'release-unhealthy-lease',
  'requeue-stalled-hand', 'recover-stalled-hand', 'recover-stopped-hand', 'spawn-hand', 'seat-goals',
] as const;
export const REVIEW_HANDLERS = ['review', 'settle', 'over-cap-note', 'landed-repair', 'slot-reclaim', 'waiver-card', 'review-direction', 'fleet-scale'] as const;
export type HandlerTable<T extends readonly string[]> = Record<T[number], AgentBody['actions'][string]>;

export function registeredBodyActions(id: string, entryKind: string): readonly string[] {
  return (BODIES.get(loopDirectoryId(id)) ?? KIND_BODIES.get(entryKind))?.actions ?? [];
}

/** Register a body loader (lazy: the import runs only when this agent wakes). */
export function registerBody(id: string, load: () => Promise<BodyFactory>, actions: readonly string[] = []): void {
  BODIES.set(id, { load, actions });
}
/** Register the body of a shared executor kind (lazy). */
export function registerKindBody(kind: string, load: () => Promise<BodyFactory>, actions: readonly string[] = []): void {
  KIND_BODIES.set(kind, { load, actions });
}

/** The kind of the body entry node of graphs/loop-agents/<id>/agent.yaml when that kind carries a whole body (null otherwise · unreadable). */
export function kindBodyOf(id: string): string | null {
  id = loopDirectoryId(id);
  try {
    const { readFileSync } = require('node:fs') as typeof import('node:fs');
    const { join } = require('node:path') as typeof import('node:path');
    const { cardsRoot } = require('./card.js') as typeof import('./card.js');
    const doc = (require('yaml') as typeof import('yaml')).parse(readFileSync(join(cardsRoot(), id, 'agent.yaml'), 'utf8')) as { body?: { entry_node?: string; nodes?: Array<{ node_id?: string; kind?: string }> } } | null;
    const entry = doc?.body?.nodes?.find(n => n.node_id === doc.body?.entry_node)?.kind;
    return typeof entry === 'string' && KIND_BODIES.has(entry) ? entry : null;
  } catch { return null; }
}
export const hasBody = (id: string): boolean => BODIES.has(loopDirectoryId(id)) || kindBodyOf(id) !== null;
export const bodyIds = (): string[] => [...BODIES.keys()].sort();

export async function loadBodyFactory(id: string): Promise<BodyFactory> {
  id = loopDirectoryId(id);
  const kind = BODIES.has(id) ? null : kindBodyOf(id);
  const load = (BODIES.get(id) ?? (kind ? KIND_BODIES.get(kind) : undefined))?.load;
  if (!load) throw new Error(`loop agent ${id}: card exists but no body is registered (src/loop-agent/registry.ts)`);
  return load();
}

export async function loadBody(id: string, env: BodyEnv): Promise<AgentBody> {
  return (await loadBodyFactory(id))(env);
}

/** LOOP-AGENT-DEMOTE: the body of a demoted graph (src/loop-agent/v3/graph-body.ts) by its kind — a shared body kind
 *  (fleet-audit.observe …) or `<id>.observe` of a registered supervisor body. Unknown kind → throws (loud). */
export async function loadBodyForKind(kind: string, env: BodyEnv): Promise<AgentBody> {
  const shared = KIND_BODIES.get(kind);
  const own = kind.endsWith('.observe') ? BODIES.get(kind.slice(0, -'.observe'.length)) : undefined;
  const load = (shared ?? own)?.load;
  if (!load) throw new Error(`graph body kind ${kind}: no body is registered (src/loop-agent/registry.ts)`);
  return (await load())(env);
}

/** Bespoke v2 agents with their own doors (they share the memory home and the knowhow/lesson/memory subcommands). */
// TRAIN-MANAGER-ABSORBS-LAND-STEWARD (12-01): land-steward is no longer an agent — its body is the train manager's land card
// (graphs/loop-agents/train-manager/land-graph · door `eln land steward status|tick|voice` stays as the land body's alias).
export const BESPOKE_AGENTS: Readonly<Record<string, string>> = { 'judge-butler': 'eln loop butler status|tick|voice' };

/** ELS-LOOP-AGENT-CHAT: loop agents whose voice is their own door (argv after the eln program). `eln loop agent <id> voice`
 *  handles the chat intents (기억해 · 정책 · 팩 · 승인 · 왜 실패) itself and hands every other line to this door. */
export const VOICE_DOORS: Readonly<Record<string, readonly string[]>> = {
  'judge-butler': ['loop', 'butler', 'voice'],
  guardian: ['loop', 'guardian', 'voice'],
};

// SUPERVISOR-REVIVE-1127 — the supervisors' bodies (src/loop-agent/bodies/<id>.ts · each exports createBody(env)).
export const SUPERVISOR_BODIES = ['run-supervisor', 'run-doctor', 'autopsy', 'macrophage', 'watchers-check', 'silence-watch', 'train-manager', 'release-rocket', 'dsp', 'fed-analyst'] as const;
// DSP-RENAME: the DSP body keeps its file name (bodies/hand-steward.ts) — PLUGIN-FIRST ratchet baseline · FU PLUGIN-FIRST-RENAME.
const BODY_FILE: Readonly<Record<string, string>> = { dsp: 'hand-steward' };
for (const id of SUPERVISOR_BODIES) registerBody(id, async () => ((await import(`./bodies/${BODY_FILE[id] ?? id}.js`)) as { createBody: BodyFactory }).createBody, id === 'dsp' ? DSP_HANDLERS : []);

// SUPERVISOR-AUDITOR-LOOP — shared executor kinds that carry a whole body (agent.yaml instances only · src/loop-agent/v3/<kind>.ts).
registerKindBody('fleet-audit.observe', async () => ((await import('./v3/fleet-audit-kind.js')) as { createFleetAuditBody: BodyFactory }).createFleetAuditBody);
// RAIL-CANARY-AUTO-ROLLBACK — measure a build swap · roll back once per sha (agent.yaml ⊕ graphs/policies/<pack>.yaml · src/loop-agent/v3/canary-kind.ts).
registerKindBody('canary.check', async () => ((await import('./v3/canary-kind.js')) as { createCanaryBody: BodyFactory }).createCanaryBody);
// HAND-TAB-NORMALIZE / TA-LAND-NORMALIZE (대표 11-30 05:2x «책임소재 … 액션이 없지 않도록») — graph bodies on shared kinds:
// hand tab health (kit/tab-health · owner loop:dsp) · TA run → landed rate (kit/ta-land · owner loop:run-doctor).
registerKindBody('tab-health.observe', async () => ((await import('./v3/tab-health-kind.js')) as { createTabHealthBody: BodyFactory }).createTabHealthBody);
registerKindBody('ta-land.observe', async () => ((await import('./v3/ta-land-kind.js')) as { createTaLandBody: BodyFactory }).createTaLandBody);
// ORG-CHANGE-ALWAYS-TO-OP (대표 11-30 11:0x «보직 변경 등은 OP 가 무조건 알게») — 보직·배치 변경 → OP card ⊕ bus ⊕ pinned memory card
// (graphs/triggers/org-change-notify.yaml · owner AUD · src/loop-agent/v3/org-change-kind.ts ⊕ kit/org-change).
registerKindBody('org-change.observe', async () => ((await import('./v3/org-change-kind.js')) as { createOrgChangeBody: BodyFactory }).createOrgChangeBody);
// OP-CHIEF-OF-STAFF — a recipient seat's queue (unacked mail ⊕ open ✋) kept to what only it decides (graphs/loop-agents/steward-mail ·
// graphs/policies/steward-mail-queue.yaml · src/loop-agent/v3/mail-queue-kind.ts).
registerKindBody('mail-queue.observe', async () => ((await import('./v3/mail-queue-kind.js')) as { createMailQueueBody: BodyFactory }).createMailQueueBody);
// ADMIN-STEWARD-LOOP — a deadline ledger read on a calendar (graphs/loop-agents/admin · graphs/policies/admin-obligations.yaml ·
// src/loop-agent/v3/obligation-kind.ts).
registerKindBody('obligation-ledger.observe', async () => ((await import('./v3/obligation-kind.js')) as { createObligationBody: BodyFactory }).createObligationBody);
// JUD-LOOP-REVIEW (대표 11-30 18:4x) — the review loop: review-required PRs inside the slot cap · review-mix reviewer · triage (보안 4종만 구속)
// (graphs/loop-agents/review-loop · src/loop-agent/v3/review-loop-kind.ts ⊕ kit/review-loop).
registerKindBody('review-loop.observe', async () => ((await import('./v3/review-loop-kind.js')) as { createReviewLoopBody: BodyFactory }).createReviewLoopBody, REVIEW_HANDLERS);
// QA-LEDGER-3H-RETRO (대표 11-30 09:3x «질문은 체계 전체의 신호 · 4시간마다 Bloom 4·5 회고») — the question ledger's retro as ONE shared kind
// (graphs/triggers/qa-retro.yaml · owner loop:steward-mail = COS · graphs/policies/qa-retro.yaml · src/loop-agent/v3/qa-retro-kind.ts).
registerKindBody('qa-retro.observe', async () => ((await import('./v3/qa-retro-kind.js')) as { createQaRetroBody: BodyFactory }).createQaRetroBody);
// MEMORY-STEWARD-LOOP (0.4.2 P0) — out-of-turn sleep-time memory consolidation & canary recall verification
// (graphs/loop-agents/memory-steward · graphs/policies/memory-steward.yaml · src/loop-agent/v3/memory-steward-kind.ts).
registerKindBody('memory-steward.observe', async () => ((await import('./v3/memory-steward-kind.js')) as { createMemoryStewardBody: BodyFactory }).createMemoryStewardBody);
// BRD-LOOP-AGENT (대표 12-01 11:3x «BRD 도 루프 에이전트 · 실행에 제약이 없도록») — a coordinator seat as a loop: one situation KPI ⊕ a
// declared rights table (deny list = L0 card) that the KPI turn and the voice pick from (graphs/loop-agents/brd · graphs/policies/brd.yaml ·
// src/loop-agent/v3/rights-turn-kind.ts ⊕ kit/agent-rights).
// COORD-PROBE-30M — the diagnosis elan fed-auditor: seven vital signs ⊕ infra hygiene → grades · prescriptions for GUARDIAN · verify next cycle
// (graphs/loop-agents/fed-auditor · graphs/policies/coord-homeostasis.yaml · src/loop-agent/v3/coord-homeostasis-kind.ts ⊕ src/kit/coord-homeostasis).
registerKindBody('coord-homeostasis.observe', async () => ((await import('./v3/coord-homeostasis-kind.js')) as { createCoordHomeostasisBody: BodyFactory }).createCoordHomeostasisBody);
// TRIGGER-STEWARD-MULTILANE: the trigger steward elan (graphs/loop-agents/trigger-steward · kit/trigger-steward · graphs/policies/trigger-steward.yaml).
registerKindBody('trigger-steward.observe', async () => ((await import('./v3/trigger-steward-kind.js')) as { createTriggerStewardBody: BodyFactory }).createTriggerStewardBody);
registerKindBody('rights-turn.observe', async () => ((await import('./v3/rights-turn-kind.js')) as { createRightsTurnBody: BodyFactory }).createRightsTurnBody);
