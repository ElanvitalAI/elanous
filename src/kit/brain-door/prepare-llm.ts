// PREPARE-BY-BRAIN-DOOR — the text brain of a harness run's preparation (goal elaboration · rework classification).
// S/C: these calls borrowed the reviewer, whose default is codex: 12-22 three runs asked for grok and claude, and codex prepared all three.
// Q: who answers, and does a run that was given a brain keep it?
// A: ① the launcher pinned this process to HQ's relay (`hq:<backend>`) → that brain, nothing else · ② else the brain door, role `prepare`
//    (brain-door.yaml), next brain on a failure · none left → an error with every reason, never a default vendor.
// 세 얼굴: 관측 = debug `brain-door.prepare` (who answered) ⊕ the door's own observations · 판단 근거 = the door's choice · 수복과 인계 = a failed brain is
//          reported to the door and the next one asked · all out → the caller goes on without the card and says so.
import { debug } from '../../debug/log.js';
import { parseHqRelayRef } from '../../llm/brain-relay/policy.js';
import type { BrainChoice } from './door.js';
import type { BrainDoor } from './live.js';

export interface PrepareDeps {
  readonly door: () => Pick<BrainDoor, 'ask' | 'report'>;
  readonly relayRef: () => string | undefined;
  readonly relay: (prompt: string, ref: string) => Promise<string>;
  readonly run: (prompt: string, choice: Extract<BrainChoice, { ok: true }>) => Promise<{ text: string; model: string }>;
}

const live: PrepareDeps = {
  door: () => (require('./live.js') as typeof import('./live.js')).liveBrainDoor(),
  relayRef: () => process.env.ELANOUS_LLM_MODEL?.trim(),
  relay: async (prompt, ref) => (await import('../../llm.js')).streamLLM([{ role: 'user', content: prompt }], () => {}, { model: ref }),
  run: async (prompt, choice) => {
    const { catalogRoute } = await import('../resource-facts/llm-catalog.js');
    const { liveRoleLlmDeps } = await import('../../loop-agent/role-llm.js');
    const deps = liveRoleLlmDeps(), route = catalogRoute(choice.id);
    const provider = deps.provider(route.provider, route.modelId);
    if (!provider) throw new Error(`${choice.id}: not signed in or not installed here`);
    const text = await deps.stream([{ role: 'user', content: prompt }], { provider, model: route.modelId, usageSite: 'self-implement:prepare' });
    return { text, model: `${route.provider}/${route.modelId}` };
  },
};

/** One preparation call → its text. */
export function prepareLlm(deps: Partial<PrepareDeps> = {}): (prompt: string) => Promise<string> {
  const d = { ...live, ...deps };
  return async prompt => {
    const ref = d.relayRef();
    if (ref && parseHqRelayRef(ref)) {
      debug.log('brain-door.prepare', 'relay', { ref }, { level: 'info' });
      return d.relay(prompt, ref);
    }
    const { doorTextTurn } = await import('./text-turn.js');
    const r = await doorTextTurn(d.door(), { role: 'prepare' }, 'self-implement:prepare', c => d.run(prompt, c));
    debug.log('brain-door.prepare', 'answered', { model: r.model, tried: r.tried }, { level: 'info' });
    return r.text;
  };
}
