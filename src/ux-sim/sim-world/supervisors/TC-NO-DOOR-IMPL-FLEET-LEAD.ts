import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { readRx } from '../../../kit/elan-ledger/index.js';
import { observeCoordinatorOrgan, prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { liveSubRxTickFor } from '../../../kit/elan-organ/rx-levers-live.js';
import { listFires, openTriggerRegistry, readTriggerDecl, registerTrigger, retireTrigger } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const fail = (reason: string, data: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: JSON.stringify(data) });
  const root = join(ctx.universeRoot, 'tc-impl-fleet-lead');
  const stageHome = join(root, 'stage-capacity');
  mkdirSync(stageHome, { recursive: true });

  const at = (min: number) => new Date(Date.UTC(2026, 11, 23, 0, min));
  const cards: string[] = [];
  const goals: string[] = [];
  const file = prescriptionsPath(root, 'tc');
  const orders = () => readRx(file).filter(r => r.id.startsWith('tc:conductor:'));

  const db = openTriggerRegistry(root);
  try {
    registerTrigger(db, readTriggerDecl(join(REPO, 'graphs/triggers/fleet-conductor.yaml'), REPO), { now: at(0) });
  } finally {
    db.close();
  }

  async function tcTick(min: number, value: number, red = true) {
    const impl = {
      id: 'impl',
      owner: 'FLEET-LEAD',
      action: 'Check PR creation across workers and reassign stalled work',
      why: 'PRs created/h below target',
      value,
      target: 8,
      red,
    };
    writeFileSync(join(stageHome, 'latest.json'), JSON.stringify({
      schema: 'stage-capacity-desired@1',
      at: at(min).toISOString(),
      verdict: { state: red ? 'front' : 'clear', front: red ? 'impl' : null },
      stages: [impl],
      aux: {},
    }));
    const o = await observeCoordinatorOrgan({
      stateRoot: root,
      agentId: 'tc-super-agent',
      now: at(min),
      stageFacts: () => ({ facts: { stage_throughput_impl: value }, ageMin: 0 }),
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

  // 1. TC orders FLEET-LEAD on stage impl
  const first = await tcTick(1, 2);
  if ('ok' in first) return first;
  if (first.result !== 'ordered' || first.owner !== 'FLEET-LEAD' || first.door !== 'fleet-impl-reassign' || first.binding !== 'stage_throughput:impl') {
    return fail('tc-order-fleet-lead', { first, goals, cards });
  }
  if (goals.length || cards.length) return fail('unexpected-no-door-filing', { goals, cards });
  const row1 = orders().at(-1);
  if (!row1 || row1.actor !== 'FLEET-LEAD' || row1.door !== 'fleet-impl-reassign' || row1.verify !== 'stage_throughput:impl > 2') {
    return fail('rx-row-shape', row1);
  }

  // 2. FLEET-LEAD pulls its lever via the real shared sub-rx hook
  const pull1 = liveSubRxTickFor(root, 'fleet-lead', at(2));
  if (pull1.why || pull1.result?.pulled.length !== 1 || pull1.result.pulled[0]?.lever !== 'fleet-impl-reassign') {
    return fail('fleet-lead-pull', pull1);
  }
  const dbCheck = openTriggerRegistry(root);
  try {
    const fires = listFires(dbCheck, 'fleet-conductor');
    if (fires.length !== 1 || fires[0]?.status !== 'retry-wait') return fail('fleet-conductor-not-fired', fires);
  } finally {
    dbCheck.close();
  }
  if (orders().at(-1)?.status !== 'done') return fail('rx-not-done', orders().at(-1));

  // 3. Re-running TC before improvement stays pending without duplicating the order
  const pending = await tcTick(3, 2);
  if ('ok' in pending) return pending;
  if (pending.result !== 'pending' || orders().filter(r => r.id === row1.id).length < 1) {
    return fail('pending-before-improvement', { pending, orders: orders() });
  }

  // 4. Once stage_throughput:impl improves, TC verifies and closes the order
  const closed = await tcTick(4, 5);
  if ('ok' in closed) return closed;
  if (closed.result !== 'closed' || !closed.closed.includes(row1.id) || orders().at(-1)?.status !== 'verified') {
    return fail('tc-verify-improved', { closed, last: orders().at(-1) });
  }

  // 5. Failure never reads as success: retirement refuses re-fire. LEVER-STOPS-AFTER-THREE
  // (03ae2148d6; graphs/policies/rx-levers.yaml:20-22) holds a first failure with its owner until the next tick.
  const second = await tcTick(5, 5);
  if ('ok' in second) return second;
  if (second.result !== 'ordered' || !second.order) return fail('second-order', second);
  const dbRetire = openTriggerRegistry(root);
  try {
    retireTrigger(dbRetire, 'fleet-conductor', at(6));
  } finally {
    dbRetire.close();
  }
  const refused = liveSubRxTickFor(root, 'fleet-lead', at(6));
  if (refused.why || refused.result?.handedUp.length !== 0 || refused.result.pulled.length !== 0 ||
      refused.result.held.length !== 1 || refused.result.held[0]?.rx !== second.order ||
      !refused.result.held[0]?.why.includes('fleet-conductor re-fire refused: retired')) {
    return fail('refused-must-not-succeed', refused);
  }
  if (orders().at(-1)?.status !== 'open' || orders().at(-1)?.actor !== 'FLEET-LEAD') return fail('refused-row-not-held-by-owner', orders().at(-1));
  const dbRefused = openTriggerRegistry(root);
  try {
    if (listFires(dbRefused, 'fleet-conductor').length !== 1) return fail('retired-trigger-fired', listFires(dbRefused, 'fleet-conductor'));
  } finally {
    dbRefused.close();
  }

  // 6. Expiry without improvement escalates the order
  const expired = await tcTick(66, 5);
  if ('ok' in expired) return expired;
  if (expired.result !== 'escalated' || !expired.escalated.includes(second.order)) {
    return fail('expiry-escalates', { expired, last: orders().at(-1) });
  }

  ctx.recorder.event('tc-no-door-impl-fleet-lead', {
    firstOrder: row1.id,
    door: first.door,
    verifiedStatus: 'verified',
    refusedStatus: 'open',
    expiredStatus: 'escalated',
  });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  { id: 'TC-NO-DOOR-IMPL-FLEET-LEAD', title: 'TC orders FLEET-LEAD on stage impl and verifies throughput improves', run },
];
