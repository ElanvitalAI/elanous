// kit/owner-body/act-body — does an address have a body that ACTS on an assignment? (COS-BODY-RX-LIFECYCLE ⊕ COS-NOREPLY-ECHO-TO-SENDER
// · OP 12-18 22:2x 실측 · moved here from kit/elan-ledger/act-body (#48048) by OWNER-BODY-RESOLVE — one canonical copy; #48048 imports it).
//
// S: 12-18 the COS council's Rx climbed to OP (a seat · no loop body) and stayed for days · «미회신» rows for asks to TC (tc-super-agent ·
//    body = elan-organ.observe — it observes, it never acts on a mail) came back to the sender every hour. Liveness (it ticks) passed.
// A: one pure verdict: 'act' (a loop whose card body acts) · 'observe-only' (a loop whose body entry kind is in owner-body.yaml
//    observe_only_bodies) · 'not-a-loop' (a seat — OP · DIRECTOR · a person). kit/owner-body adds the tick and the walk.
// 세 얼굴: 관측 = the card (graphs/loop-agents/<id>/agent.yaml body.entry_node kind) ⊕ the body registry / 판단 근거 = the policy list /
//   수복과 인계 = kit/owner-body resolveOwnerBody walks on to a deputy / up that acts.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

export type ActBodyVerdict = 'act' | 'observe-only' | 'not-a-loop';

export interface ActBodyFacts {
  /** address → loop agent id (null = not a loop) */
  agentOf(address: string): string | null;
  /** the card's body entry node kind (null = no v3 body declared) */
  entryKind(id: string): string | null;
  /** a registered v2/kind body (src/loop-agent/registry.ts hasBody) */
  registered(id: string): boolean;
}

export function actBodyOf(address: string, facts: ActBodyFacts, observeOnly: readonly string[]): ActBodyVerdict {
  const id = facts.agentOf(address);
  if (!id) return 'not-a-loop';
  const kind = facts.entryKind(id);
  if (kind && observeOnly.includes(kind)) return 'observe-only';
  return kind || facts.registered(id) ? 'act' : 'observe-only';
}

/** Live facts: the msg-wake address map ⊕ the card ⊕ the body registry (lazy requires — this module stays cheap to import). */
export function liveActBodyFacts(): ActBodyFacts {
  const { loopAgentIdOf } = require('../../loops/msg-wake.js') as typeof import('../../loops/msg-wake.js');
  const { hasBody } = require('../../loop-agent/registry.js') as typeof import('../../loop-agent/registry.js');
  const { cardsRoot } = require('../../loop-agent/card.js') as typeof import('../../loop-agent/card.js');
  return {
    agentOf: loopAgentIdOf,
    entryKind: id => {
      try {
        const doc = parse(readFileSync(join(cardsRoot(), id, 'agent.yaml'), 'utf8')) as { body?: { entry_node?: string; nodes?: Array<{ node_id?: string; kind?: string }> } } | null;
        const kind = doc?.body?.nodes?.find(n => n.node_id === doc.body?.entry_node)?.kind;
        return typeof kind === 'string' && kind ? kind : null;
      } catch { return null; }
    },
    registered: id => { try { return hasBody(id); } catch { return false; } },
  };
}
