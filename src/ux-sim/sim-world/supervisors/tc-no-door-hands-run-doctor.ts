import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadElanLedgerPolicy, readRx, rxPath } from '../../../kit/elan-ledger/index.js';
import { observeCoordinatorOrgan, prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { liveSubRxTickFor } from '../../../kit/elan-organ/rx-levers-live.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const fail = (reason: string, data: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: JSON.stringify(data) });
  const root = join(ctx.universeRoot, 'tc-hands-run-doctor');
  const stageHome = join(root, 'stage-capacity');
  mkdirSync(stageHome, { recursive: true });

  const at = (min: number) => new Date(Date.UTC(2026, 11, 30, 0, min));
  const cards: string[] = [];
  const goals: string[] = [];
  const file = prescriptionsPath(root, 'tc');
  const orders = () => readRx(file).filter(r => r.id.startsWith('tc:conductor:'));
  const guardianRxFile = rxPath(root, 'guardian', {}, loadElanLedgerPolicy());

  async function tcTick(min: number, value: number, red = true, handsLive = 4) {
    const hands = {
      id: 'hands',
      owner: 'RUN-DOCTOR',
      action: '노는 손에 준비 칸을 대신 잡아 준다(claim-for) — 손이 모자라면 수호자에게 용량 요청 행',
      why: 'working hands below target (hands-stalled)',
      value,
      target: 8,
      red,
    };
    writeFileSync(join(stageHome, 'latest.json'), JSON.stringify({
      schema: 'stage-capacity-desired@1',
      at: at(min).toISOString(),
      verdict: { state: red ? 'front' : 'clear', front: red ? 'hands' : null },
      stages: [hands],
      requests: [{ to: 'GUARDIAN', stage: 'hands', kind: 'resource', why: 'hands below target' }],
      aux: { hands_live: handsLive, idle_with_work_seats: [] },
    }));
    const o = await observeCoordinatorOrgan({
      stateRoot: root,
      agentId: 'tc-super-agent',
      now: at(min),
      stageFacts: () => ({ facts: { stage_throughput_hands: value }, ageMin: 0 }),
      subTicks: () => ({}),
      actPort: { run: () => false },
      mail: {
        unread: () => [],
        ack() {},
        reply() {},
        fileGoal: (cell, _, owner) => { goals.push(`${owner}:${cell}`); return cell; },
      },
      proxyCard: { card: (to, _, body) => { cards.push(`${to}:${body}`); return true; } },
    });
    if (!o.conductor) return fail('no-conductor-tick', o);
    return o.conductor;
  }

  // 1. TC orders RUN-DOCTOR on stage hands through the guarded door
  const first = await tcTick(1, 2);
  if ('ok' in first) return first;
  if (first.result !== 'ordered' || first.owner !== 'RUN-DOCTOR' || first.door !== 'run-doctor-hands-supply' || first.binding !== 'stage_throughput:hands') {
    return fail('tc-order-run-doctor', { first, goals, cards });
  }
  if (goals.length || cards.length) return fail('unexpected-no-door-filing', { goals, cards });
  const row1 = orders().at(-1);
  if (!row1 || row1.actor !== 'RUN-DOCTOR' || row1.door !== 'run-doctor-hands-supply' || row1.verify !== 'stage_throughput:hands > 2') {
    return fail('rx-row-shape', row1);
  }

  // 2. RUN-DOCTOR pulls its lever via the real shared sub-rx hook and writes a capacity-request entry to GUARDIAN
  const pull1 = liveSubRxTickFor(root, 'run-doctor', at(2));
  if (pull1.why || pull1.result?.pulled.length !== 1 || pull1.result.pulled[0]?.lever !== 'run-doctor-hands-supply') {
    return fail('run-doctor-pull', pull1);
  }
  const capRows = readRx(guardianRxFile).filter(r => r.id.startsWith('tc:stage-capacity:request:resource:hands@'));
  if (capRows.length !== 1 || capRows[0]?.actor !== 'GUARDIAN' || capRows[0]?.kpi !== 'stage_throughput:hands') {
    return fail('guardian-capacity-request-missing', capRows);
  }
  if (orders().at(-1)?.status !== 'done') return fail('rx-not-done', orders().at(-1));

  // 3. Re-running TC before improvement stays pending without duplicating the order
  const pending = await tcTick(3, 2);
  if ('ok' in pending) return pending;
  if (pending.result !== 'pending' || orders().filter(r => r.id === row1.id).length < 1) {
    return fail('pending-before-improvement', { pending, orders: orders() });
  }

  // 4. Once stage_throughput:hands improves, TC verifies and closes the order
  const closed = await tcTick(4, 5, false, 8);
  if ('ok' in closed) return closed;
  if (closed.result !== 'closed' || !closed.closed.includes(row1.id) || orders().at(-1)?.status !== 'verified') {
    return fail('tc-verify-improved', { closed, last: orders().at(-1) });
  }

  // 5. Failure never reads as success: missing stage-capacity table holds the order open with RUN-DOCTOR
  const second = await tcTick(5, 5, true, 4);
  if ('ok' in second) return second;
  if (second.result !== 'ordered' || !second.order) return fail('second-order', second);
  rmSync(join(stageHome, 'latest.json'));
  const refused = liveSubRxTickFor(root, 'run-doctor', at(6));
  if (refused.why || refused.result?.handedUp.length !== 0 || refused.result.pulled.length !== 0 ||
      refused.result.held.length !== 1 || refused.result.held[0]?.rx !== second.order ||
      !refused.result.held[0]?.why.includes('stage-capacity table missing')) {
    return fail('refused-must-not-succeed', refused);
  }
  if (orders().at(-1)?.status !== 'open' || orders().at(-1)?.actor !== 'RUN-DOCTOR') {
    return fail('refused-row-not-held-by-owner', orders().at(-1));
  }

  // 6. Expiry without improvement escalates the order
  const expired = await tcTick(66, 5, true, 4);
  if ('ok' in expired) return expired;
  if (expired.result !== 'escalated' || !expired.escalated.includes(second.order)) {
    return fail('expiry-escalates', { expired, last: orders().at(-1) });
  }

  ctx.recorder.event('tc-no-door-hands-run-doctor', {
    firstOrder: row1.id,
    door: first.door,
    capacityRequestId: capRows[0]!.id,
    verifiedStatus: 'verified',
    refusedStatus: 'open',
    expiredStatus: 'escalated',
  });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  { id: 'TC-NO-DOOR-HANDS-RUN-DOCTOR', title: 'TC orders RUN-DOCTOR on stage hands and verifies throughput improves', run },
];
