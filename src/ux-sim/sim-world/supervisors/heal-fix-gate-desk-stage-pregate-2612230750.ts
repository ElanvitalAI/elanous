// HEAL-FIX-GATE-DESK-STAGE-PREGATE-2612230750 — GATE-DESK stage-pregate holds only itself and expires while the rest of the line continues
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readRx } from '../../../kit/elan-ledger/index.js';
import { prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { conductPipeline } from '../../../kit/elan-organ/pipeline-conductor.js';
import { gateRoomRequestLever } from '../../../kit/elan-organ/rx-levers-bodies.js';
import { subRxTick } from '../../../kit/elan-organ/rx-sub-hook.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const T0 = Date.parse('2026-12-23T07:50:00.000Z');
const at = (min: number) => new Date(T0 + min * 60_000);

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HEAL-FIX-GATE-DESK-STAGE-PREGATE-2612230750',
    title: 'GATE-DESK stage-pregate holds only itself and expires while the rest of the line continues',
    async run(ctx) {
      const root = ctx.universeRoot;
      const file = prescriptionsPath(root, 'tc');
      const capDir = join(root, 'stage-capacity');
      mkdirSync(capDir, { recursive: true });

      const pregateStage = {
        id: 'pregate', owner: 'GATE-DESK', action: 'Check test-run capacity and retry unmeasured checks',
        why: 'Test-run capacity: 1/1 train checks unmeasured · 까닭 85/131 검사를 받을 서버가 없음(overloaded 4 · room-0 3 · not-ready 2) → GUARDIAN',
        value: 0, target: 6, red: true, queue: 10,
      };
      const landStage = {
        id: 'land', owner: 'TRAIN-MANAGER', action: 'land repair',
        why: 'land throughput below target', value: 2, target: 10, red: true, queue: 5,
      };

      const writeTable = (min: number, stages: readonly object[]) => {
        writeFileSync(join(capDir, 'latest.json'), JSON.stringify({
          schema: 'stage-capacity-desired@1',
          at: at(min).toISOString(),
          verdict: { state: 'front', front: 'pregate' },
          stages,
          aux: { pregate_room: 0 },
        }));
      };
      const conduct = (min: number) => conductPipeline(
        root, file, at(min), false,
        { unread: () => [], ack() {}, reply() {} },
        { card: () => true },
      );

      // 1. Record and replay the stage-pregate order from TC.
      writeTable(0, [pregateStage, landStage]);
      const firstOrder = conduct(0);
      if (firstOrder.stage !== 'pregate' || firstOrder.door !== 'gate-room-request' || firstOrder.result !== 'ordered') {
        return simWorldFailure('TC did not order stage-pregate', JSON.stringify(firstOrder));
      }

      // 2. gate-room-request fails 3 times in a row due to unavailable test servers; fallback closed-hosts-recheck also sees unavailable servers.
      const tried: string[] = [];
      let serversAvailable = false;
      const deskLevers = {
        'gate-room-request': gateRoomRequestLever({
          scaleTick: () => {
            tried.push('gate-room-request');
            return serversAvailable ? { requested: [{ lane: 'pregate', slots: 2 }], pending: 0 } : { requested: [], pending: 1 };
          },
        }),
        'closed-hosts-recheck': () => {
          tried.push('closed-hosts-recheck');
          return { ok: false, why: 'overloaded 4 · room-0 3 · not-ready 2' };
        },
      };
      const repairs: string[] = [];
      const repair = (cause: string, evidence: string) => {
        repairs.push(`${cause}:${evidence}`);
        return 'HEAL-FIX-GATE-DESK-STAGE-PREGATE-2612230750';
      };

      subRxTick({ stateRoot: root, actor: 'GATE-DESK', now: at(1), levers: deskLevers, organIds: ['tc'], repair });
      subRxTick({ stateRoot: root, actor: 'GATE-DESK', now: at(2), levers: deskLevers, organIds: ['tc'], repair });
      subRxTick({ stateRoot: root, actor: 'GATE-DESK', now: at(3), levers: deskLevers, organIds: ['tc'], repair });
      subRxTick({ stateRoot: root, actor: 'GATE-DESK', now: at(4), levers: deskLevers, organIds: ['tc'], repair });
      subRxTick({ stateRoot: root, actor: 'GATE-DESK', now: at(5), levers: deskLevers, organIds: ['tc'], repair });
      const sixth = subRxTick({ stateRoot: root, actor: 'GATE-DESK', now: at(6), levers: deskLevers, organIds: ['tc'], repair });
      const carded = subRxTick({ stateRoot: root, actor: 'GATE-DESK', now: at(46), levers: deskLevers, organIds: ['tc'], repair });

      // Check: closed-hosts-recheck was tried instead of failing with "no other lever is named", and the failure signal is preserved (carded).
      if (!tried.includes('closed-hosts-recheck') || sixth.held.length !== 1 || carded.carded?.length !== 1 || !repairs[0]?.includes('closed-hosts-recheck cannot take over')) {
        return simWorldFailure('Fallback lever or failure signal missing', JSON.stringify({ tried, sixth, carded, repairs }));
      }

      // 3. The rest of the release line continues while only stage-pregate is held.
      writeTable(47, [pregateStage, landStage]);
      const nextLine = conduct(47);
      if (nextLine.stage !== 'land' || nextLine.owner !== 'TRAIN-MANAGER' || nextLine.result !== 'ordered' || !nextLine.blocked.pregate) {
        return simWorldFailure('stage-pregate hold blocked the rest of the release line', JSON.stringify(nextLine));
      }
      const trainPull = subRxTick({
        stateRoot: root, actor: 'TRAIN-MANAGER', now: at(48), organIds: ['tc'],
        levers: { 'land-repair-lane': () => ({ ok: true, why: 'landed unrelated PRs' }) },
      });
      if (trainPull.pulled.length !== 1 || trainPull.pulled[0]?.lever !== 'land-repair-lane') {
        return simWorldFailure('Unrelated release-line work did not execute', JSON.stringify(trainPull));
      }

      // 4. After the hold limit expires (rest_min = 60 min from carded at min 46 -> min 106), pregate is released automatically without manual intervention.
      writeTable(106, [pregateStage, { ...landStage, red: false, value: 10 }]);
      const afterExpiry = conduct(106);
      if (afterExpiry.stage !== 'pregate' || afterExpiry.result !== 'ordered' || afterExpiry.blocked.pregate) {
        return simWorldFailure('stage-pregate hold did not expire automatically', JSON.stringify(afterExpiry));
      }
      serversAvailable = true;
      const recovered = subRxTick({ stateRoot: root, actor: 'GATE-DESK', now: at(107), levers: deskLevers, organIds: ['tc'], repair });
      if (recovered.pulled.length !== 1 || recovered.pulled[0]?.lever !== 'gate-room-request') {
        return simWorldFailure('stage-pregate did not resume after automatic expiry', JSON.stringify(recovered));
      }

      const orders = readRx(file).filter(r => r.id.startsWith('tc:conductor:'));
      ctx.recorder.event('stage-pregate-replay', {
        tried,
        repairs: repairs.length,
        nextStage: nextLine.stage,
        blockedDuringHold: nextLine.blocked.pregate,
        afterExpiryStage: afterExpiry.stage,
        orders: orders.map(o => ({ id: o.id, status: o.status })),
      });
      ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0 });
      return { ok: true };
    },
  },
];
