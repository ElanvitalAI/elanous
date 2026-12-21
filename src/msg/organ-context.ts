/** GUARDIAN-INFO-MAIL-REFUSED: mail context uses the same membership and bus as the next organ tick. */
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { cardsRoot } from '../loop-agent/card.js';
import { findAgent, readAgents } from '../kit/supervisor-index/owners.js';
import { ownInboxAgent } from '../loop-agent/own-inbox-pass.js';
import { isConversationalSeat, loadOrgMap } from '../org/org-map.js';
import { busPost } from '../op-context-bus/bus.js';
import type { MessageEnvelope } from './msg-store.js';

export interface OrganContextReceipt { id: string; space: string }

export function organMailMember(to: string) {
  if (isConversationalSeat(loadOrgMap().org, to.trim().toUpperCase())) return null;
  const agents = readAgents(resolve(cardsRoot(), '../..'));
  const agent = findAgent(agents, to);
  if (!agent) return null;
  return ownInboxAgent(agent.id, { address: agent.address, l0: 'OP' });
}

export function postOrganContext(stateRoot: string, env: MessageEnvelope, refused: boolean): OrganContextReceipt | null {
  const member = organMailMember(env.to);
  if (!member) return null;
  const refs = [...(env.refs ?? []), `seat:${member.address}`, ...(refused ? ['mail:no-act-door'] : ['mail:context'])];
  const doneWhen = env.doneWhen?.trim() || 'Owner reports a matching act door or a blocked reason with evidence.';
  const item = { type: refused ? 'commitment' as const : 'handoff' as const, from: env.from, body: env.body,
    owner: member.address, refs, source: 'msg.post', ...(refused ? { doneWhen, ...(env.deadlineAt ? { due: env.deadlineAt } : {}) } : {}) };
  // Retrying the same envelope must not create another obligation; preserve the sender's refs in the key.
  const key = createHash('sha256').update(JSON.stringify([env.from, member.address, refused, item])).digest('hex');
  const result = busPost(stateRoot, { ...item, ...(refused ? { key: `organ-mail:${key}` } : {}) }, { space: member.space });
  return { id: result.kind === 'posted' ? result.entry.id : result.id, space: member.space };
}
