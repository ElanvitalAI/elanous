import { doorsFor } from '../../msg/order-doors.js';
import { loadRxLeverPolicy, type RxLeverPolicy } from '../elan-organ/rx-sub-hook.js';
import type { DoctorPolicy } from './index.js';
import type { Episode, Ports } from './cycle.js';

type Ladder = NonNullable<DoctorPolicy['escalation']>;

export function stageLever(ladder: Ladder, row: Pick<Episode, 'stage' | 'cause_key'>) {
  const stage = ladder.tc_levers?.[row.stage];
  const pick = stage?.causes?.[row.cause_key] ?? stage;
  return pick && { actor: pick.actor, cause: pick.cause };
}

export function rxOrder(row: Pick<Episode, 'stage' | 'cause_key'>, ladder: Ladder,
  levers: RxLeverPolicy['levers'], doors: typeof doorsFor): { noDoor: string } | { to: string; ref: string; action: string } {
  const pick = stageLever(ladder, row);
  if (!pick) return { noDoor: `No stage lever for ${row.stage}` };
  const { actor, cause } = pick;
  const rule = levers[actor]?.[cause];
  if (!rule) return { noDoor: `No lever for ${actor}.${cause}` };
  if (rule.none !== undefined) return { noDoor: rule.none };
  if (!doors(actor)?.has(rule.authority)) return { noDoor: `${actor} does not own ${rule.authority}` };
  return { to: actor, ref: `act:${rule.authority}`, action: `Run ${rule.lever} (${rule.authority})` };
}

export function sendRx(row: Episode, ladder: Ladder, ports: Pick<Ports, 'notice' | 'receiver'>,
  key: string, deadlineAt: string, exhausted?: string) {
  const post = ports.notice;
  const order = rxOrder(row, ladder, loadRxLeverPolicy().levers, doorsFor);
  const redirect = exhausted !== undefined || row.owner === ladder.tc_owner;
  function structural(reason: string, detail = `${row.cause_key}@${row.stage} — ${reason}`) {
    if (row.no_act_door) return;
    post(`doctor:no-act-door:${row.id}`, ladder.no_door_owner,
      `no-act-door: ${detail}`,
      { intent: 'alert', refs: [`cause:${row.cause_key}`] });
    row.no_act_door = reason;
  }
  if (redirect && 'noDoor' in order) return structural(order.noDoor);

  const { to: owner, action } = redirect && 'to' in order ? order : { to: row.owner, action: row.action };
  const ref = 'to' in order && order.to === owner ? order.ref : undefined;
  const { to, detour } = ports.receiver?.(owner) ?? { to: owner, detour: null };
  const head = detour ? `[detour · ${detour} · stand-in for ${owner}]\n` : '';
  const body = `${head}${exhausted ?? ''}${action}\nDue ${deadlineAt}\nVerify ${row.verify}\nCause ${row.cause_key}${row.cause_reason ? ` · ${row.cause_reason}` : ''}`;
  // A retry can see a different receiver tick. The stored request owns the delivery.
  const delivered = post(key, to, body, { intent: 'request', priority: row.mail_priority,
    ...(ref && !detour ? { needsAck: true, refs: [ref], deadlineAt, doneWhen: row.verify } : {}) }) ?? to;
  if (!ref) {
    const reason = `${owner} has no door for ${row.cause_key}@${row.stage}`;
    structural(reason, reason);
  }
  if (delivered !== owner) {
    post(`doctor:detour:${row.id}`, 'COS', `Detour · ${row.cause_key} prescription for ${owner} went to ${delivered} — ${detour ?? 'prior detour'}`, { intent: 'info' });
    if (ref) structural(`door owner ${owner} stalled — ${row.cause_key}`);
  }
  return delivered;
}
